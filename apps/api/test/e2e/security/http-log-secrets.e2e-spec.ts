import type { Socket } from 'node:net';
import { PinoLogger } from 'nestjs-pino';
import { symbols } from 'pino';
import request from 'supertest';
import { createTestApp, type TestApp } from '../../support/app';
import { truncateAll } from '../../support/db';
import {
  DENTIST_EMAIL,
  DENTIST_PASSWORD,
  seedProfessional,
} from '../../support/factories';

interface HttpLogLine {
  req?: { url?: string };
  res?: { statusCode?: number; headers?: Record<string, unknown> };
}

// Lê o que o logger HTTP de produção (LoggerModule do AppModule, sem override) escreve no
// destino do pino. As asserções comparam rótulos, nunca valores: uma falha não pode
// imprimir token na saída do teste.
describe('Segredos fora do log HTTP (e2e)', () => {
  let ctx: TestApp;
  let written: string[] = [];
  let restore: () => void;

  beforeAll(async () => {
    ctx = await createTestApp();
    await truncateAll(ctx.prisma);
    await seedProfessional(ctx.prisma);
    const root = PinoLogger.root as unknown as Record<
      symbol,
      { write: (line: string) => boolean }
    >;
    // Engole a escrita: os tokens também não vão para o stdout do jest.
    const spy = jest
      .spyOn(root[symbols.streamSym], 'write')
      .mockImplementation((line: string) => {
        written.push(line);
        return true;
      });
    restore = () => spy.mockRestore();
  });

  beforeEach(() => {
    written = [];
  });

  afterAll(async () => {
    restore?.();
    await truncateAll(ctx.prisma);
    await ctx.app.close();
  });

  const parsed = (): HttpLogLine[] =>
    written.map((line) => JSON.parse(line) as HttpLogLine);

  /** A linha da resposta sai no 'finish', que pode vir depois do supertest resolver. */
  const waitForResponseLog = async (url: string): Promise<HttpLogLine> => {
    for (let i = 0; i < 100; i++) {
      const found = parsed().find((l) => l.req?.url === url && l.res);
      if (found) return found;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error(`sem linha de log HTTP para ${url}`);
  };

  const tokenValues = (setCookies: string[]) =>
    setCookies.map((c) => {
      const [name, value] = c.split(';')[0].split('=');
      return { name, value, header: c };
    });

  /** Rótulos do que apareceu no log (vazio = nada vazou). */
  const leaksIn = (log: string, step: string, setCookies: string[]) =>
    tokenValues(setCookies).flatMap(({ name, value, header }) => [
      ...(log.includes(value) ? [`${step}: valor de ${name}`] : []),
      ...(log.includes(header) ? [`${step}: set-cookie de ${name}`] : []),
    ]);

  describe('[guia §6] tokens de sessão', () => {
    it('login e refresh: nenhum access/refresh token nem valor de set-cookie no log HTTP', async () => {
      const server = ctx.app.getHttpServer();
      // Quando
      const login = await request(server)
        .post('/auth/login')
        .send({ email: DENTIST_EMAIL, password: DENTIST_PASSWORD });
      expect(login.status).toBe(201);
      const loginCookies = login.get('Set-Cookie') ?? [];
      await waitForResponseLog('/auth/login');

      const refresh = await request(server)
        .post('/auth/refresh')
        .set('Cookie', loginCookies);
      expect(refresh.status).toBe(201);
      const refreshCookies = refresh.get('Set-Cookie') ?? [];
      const refreshLine = await waitForResponseLog('/auth/refresh');

      // Então: a captura não é vazia e há mesmo dois tokens em cada resposta.
      expect(refreshLine.res?.statusCode).toBe(201);
      for (const cookies of [loginCookies, refreshCookies]) {
        const tokens = tokenValues(cookies);
        expect(tokens.map((t) => t.name)).toEqual([
          'access_token',
          'refresh_token',
        ]);
        expect(tokens.every((t) => t.value.length > 20)).toBe(true);
      }
      const log = written.join('');
      expect([
        ...leaksIn(log, 'login', loginCookies),
        ...leaksIn(log, 'refresh', refreshCookies),
      ]).toEqual([]);
    });
  });

  describe('[guia §6] IP do cliente', () => {
    // Faixas de documentação (RFC 5737 / 3849): não colidem com nada mais do log.
    const SENT_IPS = {
      'x-forwarded-for (cliente)': '203.0.113.77',
      'x-forwarded-for (proxy)': '198.51.100.88',
      'x-real-ip': '192.0.2.123',
      'forwarded (ipv4)': '203.0.113.201',
      'forwarded (ipv6)': '2001:db8::dead:beef',
    };

    /** Folhas do JSON de uma linha, fora o que não vem do cliente e poderia coincidir. */
    const leaves = (value: unknown, path: string): [string, string][] => {
      if (['time', 'pid', 'hostname', 'responseTime'].includes(path)) return [];
      // `host` é o endereço do próprio servidor de teste, que também é loopback.
      if (path === 'req.headers.host') return [];
      if (value !== null && typeof value === 'object') {
        return Object.entries(value).flatMap(([k, v]) =>
          leaves(v, path ? `${path}.${k}` : k),
        );
      }
      return [[path, String(value)]];
    };

    it('nem os IPs de X-Forwarded-For / X-Real-IP / Forwarded nem o endereço/porta do socket vão para o log HTTP', async () => {
      const server = ctx.app.getHttpServer();
      const sockets: { address: string; port: string }[] = [];
      const onConnection = (s: Socket) =>
        sockets.push({
          address: String(s.remoteAddress),
          port: String(s.remotePort),
        });
      server.on('connection', onConnection);
      const proxied = (req: request.Test) =>
        req
          .set(
            'X-Forwarded-For',
            `${SENT_IPS['x-forwarded-for (cliente)']}, ${SENT_IPS['x-forwarded-for (proxy)']}`,
          )
          .set('X-Real-IP', SENT_IPS['x-real-ip'])
          .set(
            'Forwarded',
            `for=${SENT_IPS['forwarded (ipv4)']}, for="[${SENT_IPS['forwarded (ipv6)']}]"`,
          );
      const urls = ['/?ip-log=ok', '/auth/login', '/ip-log-inexistente'];

      // Quando: sucesso, rota com corpo e 404.
      try {
        await proxied(request(server).get(urls[0])).expect(200);
        await proxied(request(server).post(urls[1]))
          .send({ email: DENTIST_EMAIL, password: DENTIST_PASSWORD })
          .expect(201);
        await proxied(request(server).get(urls[2])).expect(404);
        for (const url of urls) await waitForResponseLog(url);
      } finally {
        server.off('connection', onConnection);
      }

      // Então: a captura cobre as três respostas e os sockets foram observados.
      expect(sockets).toHaveLength(urls.length);
      expect(sockets.every((s) => /[.:]/.test(s.address))).toBe(true);
      expect(sockets.every((s) => Number(s.port) > 0)).toBe(true);

      const log = written.join('');
      const values = written.flatMap((line) => leaves(JSON.parse(line), ''));
      const leaks = new Set<string>();
      for (const [label, ip] of Object.entries(SENT_IPS)) {
        if (log.includes(ip)) leaks.add(`IP enviado em ${label}`);
      }
      for (const [path, value] of values) {
        if (sockets.some((s) => value.includes(s.address)))
          leaks.add(`remoteAddress do socket em ${path}`);
        if (sockets.some((s) => value === s.port))
          leaks.add(`remotePort do socket em ${path}`);
      }
      expect([...leaks].sort()).toEqual([]);
    });
  });
});
