import { Injectable } from '@nestjs/common';
import { Cron, SchedulerRegistry } from '@nestjs/schedule';
import { Test, type TestingModule } from '@nestjs/testing';
import { schedulerImports } from './scheduler-imports';

@Injectable()
class ProbeJob {
  @Cron('0 0 1 1 *', { name: 'probe' })
  run(): void {}
}

describe('schedulerImports (arquitetura 2.9)', () => {
  let moduleRef: TestingModule;

  async function boot(value: string | undefined): Promise<TestingModule> {
    moduleRef = await Test.createTestingModule({
      imports: schedulerImports(value),
      providers: [ProbeJob],
    }).compile();
    await moduleRef.init();
    return moduleRef;
  }

  // Fecha o módulo para o cron registrado não segurar o processo do Jest.
  afterEach(async () => {
    await moduleRef.close();
  });

  it('com SCHEDULER_ENABLED=false nenhum cron é registrado', async () => {
    const app = await boot('false');
    expect(() => app.get(SchedulerRegistry)).toThrow();
  });

  it.each([undefined, 'true', ''])(
    'com SCHEDULER_ENABLED=%p os crons são registrados',
    async (value) => {
      const app = await boot(value);
      expect([...app.get(SchedulerRegistry).getCronJobs().keys()]).toEqual([
        'probe',
      ]);
    },
  );
});
