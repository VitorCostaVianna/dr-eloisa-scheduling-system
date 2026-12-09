import { ValidationError, ValidationPipe } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import { loadEmailConfig } from '../notifications/infra/email-config';
import { DomainError } from './errors/domain-error';
import { AllExceptionsFilter } from './errors/http-exception.filter';
import { jsonOnly } from './http/json-only.middleware';
import { StorableBodyPipe } from './validation/storable-body.pipe';

// Só caminhos de campo (inclusive aninhados), nunca os valores digitados.
function collectFields(errors: ValidationError[], prefix = ''): string[] {
  return errors.flatMap((e) => {
    const path = prefix ? `${prefix}.${e.property}` : e.property;
    const nested = e.children?.length ? collectFields(e.children, path) : [];
    return e.constraints ? [path, ...nested] : nested;
  });
}

function validationExceptionFactory(errors: ValidationError[]): DomainError {
  return new DomainError('VALIDATION_FAILED', {
    fields: collectFields(errors),
  });
}

// Fail-closed: sem a chave todo pedido do site seria recusado, e sem o telefone a recusa
// da RN-18 não diria como falar com a clínica.
const REQUIRED_IN_PRODUCTION = ['TURNSTILE_SECRET_KEY', 'CLINIC_PHONE'];

// Chaves secretas de teste documentadas pela Cloudflare (passa sempre, falha sempre,
// token já gasto). Com a primeira em produção o captcha some sem nenhum aviso.
const TURNSTILE_TEST_SECRETS = [
  '1x0000000000000000000000000000000AA',
  '2x0000000000000000000000000000000AA',
  '3x0000000000000000000000000000000AA',
];

function assertProductionEnv(env: NodeJS.ProcessEnv): void {
  if (env.NODE_ENV !== 'production') return;
  const missing = REQUIRED_IN_PRODUCTION.filter((name) => !env[name]?.trim());
  if (missing.length > 0) {
    throw new Error(`Defina em produção: ${missing.join(', ')}`);
  }
  // A mensagem cita a variável, nunca o valor.
  if (TURNSTILE_TEST_SECRETS.includes(env.TURNSTILE_SECRET_KEY!.trim())) {
    throw new Error(
      'TURNSTILE_SECRET_KEY é uma chave de teste da Cloudflare: use a chave real em produção',
    );
  }
  // Sem os jobs não rodam os prazos de aprovação, o expurgo (RN-70) nem o envio.
  if (env.SCHEDULER_ENABLED === 'false') {
    throw new Error(
      'SCHEDULER_ENABLED=false não é aceito em produção: os jobs precisam rodar',
    );
  }
  // Lança sem `EMAIL_SENDER=provider` e a chave: nenhum e-mail sairia.
  loadEmailConfig(env);
}

// Setup HTTP compartilhado entre o main.ts e os testes (createTestApp): garante que
// e2e exercita exatamente o mesmo pipeline de produção (helmet, CORS, validação).
export function configureApp(app: NestExpressApplication): void {
  // Falha rápido em vez de deixar o CORS do Nest cair pro padrão "*" quando a env var
  // não está setada (comportamento do pacote `cors`: origin undefined == allow-all).
  if (!process.env.CORS_ORIGIN) {
    throw new Error(
      'CORS_ORIGIN precisa estar definida (nunca usar "*" em produção)',
    );
  }

  assertProductionEnv(process.env);

  // `@nestjs/throttler` identifica o cliente por `req.ips[0] ?? req.ip`, que só reflete
  // o IP real por trás de um reverse proxy/load balancer se o Express souber confiar no
  // header `X-Forwarded-For`. Sem isto, toda requisição atrás de qualquer proxy chega
  // com o mesmo IP (o do proxy), transformando o rate limit de login (5/min) num
  // cadeado global em vez de por cliente. `1` assume exatamente UM hop de proxy na
  // frente da API (o topologia típica: um único reverse proxy/LB de PaaS) — precisa ser
  // revisitado se a topologia de deploy mudar (mais de um hop, ex. Cloudflare na frente
  // de um LB de PaaS, ou nenhum hop, API exposta direto pra internet). Confiar num hop
  // que não é de fato um proxy real deixaria um cliente malicioso forjar seu próprio IP
  // via X-Forwarded-For e furar o rate limit por completo — não é um default
  // cosmético, é uma decisão real de topologia de produção (ver ADR 018 em
  // docs/decisions.md).
  app.set('trust proxy', 1);

  app.use(helmet());
  app.use(cookieParser());
  app.use(jsonOnly);
  app.useGlobalFilters(new AllExceptionsFilter());
  app.enableCors({
    origin: process.env.CORS_ORIGIN,
    credentials: true,
  });
  app.useGlobalPipes(
    new StorableBodyPipe(),
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      exceptionFactory: validationExceptionFactory,
    }),
  );
}
