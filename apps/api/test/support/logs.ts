import type { INestApplication } from '@nestjs/common';
import { Logger, PinoLogger } from 'nestjs-pino';
import { symbols } from 'pino';

type PinoStream = { write: (line: string) => boolean };

function streamOf(pino: unknown, name: string): PinoStream {
  const stream = (pino as Record<symbol, PinoStream | undefined> | undefined)?.[
    symbols.streamSym
  ];
  if (typeof stream?.write !== 'function') {
    throw new Error(
      `captureLogs: logger pino ${name} não encontrado; a captura de log ficaria incompleta.`,
    );
  }
  return stream;
}

/**
 * Captura tudo o que a app escreve: destino do pino (log HTTP incluído), console e
 * stdout/stderr. Chamar depois do createTestApp e restaurar no afterAll.
 */
export function captureLogs(app: INestApplication): {
  text(): string;
  restore(): void;
} {
  app.useLogger(app.get(Logger));
  // São dois loggers pino, e os dois precisam ser capturados: o `root` (log HTTP e o que roda
  // dentro de uma request) e o de fora de request (jobs, boot). Sem um deles, a asserção de
  // "nenhum dado pessoal no log" passaria sem enxergar parte do que a app escreve.
  // `Logger.logger` é protected no nestjs-pino, daí o cast estrutural.
  const nestLogger: unknown = app.get(Logger);
  const { logger } = nestLogger as { logger?: { logger?: unknown } };
  // Resolve os dois antes de espionar: se a lib mudar por dentro, falha sem deixar spy preso.
  const streams = [
    streamOf(PinoLogger.root, 'root'),
    streamOf(logger?.logger, 'de fora de request'),
  ];
  const written: string[] = [];
  const spies: jest.SpyInstance[] = [];
  for (const stream of new Set(streams)) {
    spies.push(
      jest.spyOn(stream, 'write').mockImplementation((line: string) => {
        written.push(line);
        return true;
      }),
    );
  }
  for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    spies.push(
      jest.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        written.push(args.map(String).join(' '));
      }),
    );
  }
  for (const stream of [process.stdout, process.stderr]) {
    spies.push(
      jest.spyOn(stream, 'write').mockImplementation((chunk: unknown) => {
        written.push(String(chunk));
        return true;
      }),
    );
  }
  return {
    text: () => written.join('\n'),
    restore: () => spies.forEach((s) => s.mockRestore()),
  };
}
