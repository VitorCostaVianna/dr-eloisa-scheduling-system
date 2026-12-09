import { SchedulerRegistry } from '@nestjs/schedule';
import { createTestApp, type TestApp } from '../support/app';

// Nos testes os jobs são chamados direto (`run(now)`); um cron vivo mudaria o banco por fora.
describe('Agendador desligado nos testes (e2e)', () => {
  let ctx: TestApp;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  afterAll(async () => {
    await ctx.app.close();
  });

  it('com SCHEDULER_ENABLED=false o app de teste sobe sem registrar cron', () => {
    expect(process.env.SCHEDULER_ENABLED).toBe('false');
    expect(() => ctx.app.get(SchedulerRegistry)).toThrow();
  });
});
