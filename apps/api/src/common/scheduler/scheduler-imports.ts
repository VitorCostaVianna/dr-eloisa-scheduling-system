import type { DynamicModule } from '@nestjs/common';
import { ScheduleModule } from '@nestjs/schedule';

/**
 * Sem o ScheduleModule nenhum `@Cron` é registrado. Só o valor `false` desliga
 * (`SCHEDULER_ENABLED`, arquitetura 2.9): os testes chamam `run(now)` direto.
 */
export function schedulerImports(value: string | undefined): DynamicModule[] {
  return value === 'false' ? [] : [ScheduleModule.forRoot()];
}
