import { Test } from '@nestjs/testing';
import { ThrottlerStorage } from '@nestjs/throttler';
import { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { configureApp } from '../../src/common/configure-app';
import { CLOCK } from '../../src/common/time/clock';
import { EMAIL_SENDER } from '../../src/notifications/infra/email-sender';
import { FakeEmailSender } from '../../src/notifications/infra/fake.email-sender';
import { PrismaService } from '../../src/prisma/prisma.service';
import {
  CAPTCHA_VERIFIER,
  type CaptchaVerifier,
} from '../../src/scheduling/infra/captcha/captcha-verifier';
import { FakeCaptchaVerifier } from '../../src/scheduling/infra/captcha/fake-captcha-verifier';
import { BASE_NOW, FixedClock } from './clock';

export interface TestApp {
  app: NestExpressApplication;
  prisma: PrismaService;
  clock: FixedClock;
  captcha: CaptchaVerifier;
  /** O `EmailSender` da app: `sent[]` e `failNext(n)`. */
  email: FakeEmailSender;
}

/**
 * App completa (mesmo `configureApp` da produção) com o relógio, o captcha e o envio de
 * e-mail trocados por falsos. `throttlerStorage` troca o contador do rate limit (ver `ClockThrottlerStorage`).
 */
export async function createTestApp(
  opts: {
    clock?: FixedClock;
    captcha?: CaptchaVerifier;
    throttlerStorage?: ThrottlerStorage;
    email?: FakeEmailSender;
  } = {},
): Promise<TestApp> {
  const clock = opts.clock ?? new FixedClock(BASE_NOW);
  const captcha = opts.captcha ?? new FakeCaptchaVerifier();
  const email = opts.email ?? new FakeEmailSender();
  const builder = Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(CLOCK)
    .useValue(clock)
    .overrideProvider(CAPTCHA_VERIFIER)
    .useValue(captcha)
    .overrideProvider(EMAIL_SENDER)
    .useValue(email);
  if (opts.throttlerStorage) {
    builder.overrideProvider(ThrottlerStorage).useValue(opts.throttlerStorage);
  }
  const moduleRef = await builder.compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>();
  configureApp(app);
  await app.init();
  return { app, prisma: app.get(PrismaService), clock, captcha, email };
}

/** Só faz o POST /auth/login; quem cria o usuário é o teste. Devolve os Set-Cookie. */
export async function loginAsDentist(
  app: NestExpressApplication,
  email: string = process.env.SEED_DENTIST_EMAIL ?? 'dentista@example.com',
  password: string = process.env.SEED_DENTIST_PASSWORD ?? 'mude-esta-senha-123',
): Promise<string[]> {
  const res = await request(app.getHttpServer())
    .post('/auth/login')
    .send({ email, password })
    .expect(201);
  return res.get('Set-Cookie') ?? [];
}
