import { Logger } from '@nestjs/common';
import type { Clock } from '../time/clock';

// Memória do processo (arquitetura §11): zera no restart.
const lastRuns = new Map<string, string>();

/** Último término com sucesso de cada job desde o boot, para o `/ops/status`. */
export function lastJobRuns(): { job: string; finishedAt: string }[] {
  return [...lastRuns].map(([job, finishedAt]) => ({ job, finishedAt }));
}

/**
 * O que todo job faz em volta do caso de uso (arquitetura §2.9): não sobrepor execuções no
 * mesmo processo, logar o desfecho (sem dado pessoal) e registrar o último run.
 */
export class JobRunner {
  private readonly logger: Logger;
  private running = false;

  constructor(private readonly job: string) {
    this.logger = new Logger(job);
  }

  /** Não rejeita: a falha vira log e a próxima execução tenta de novo. */
  async run(clock: Clock, work: (now: Date) => Promise<object>): Promise<void> {
    if (this.running) return;
    this.running = true;
    const startedAt = performance.now();
    const durationMs = () => Math.round(performance.now() - startedAt);
    try {
      const counts = await work(clock.now());
      lastRuns.set(this.job, clock.now().toISOString());
      this.logger.log({
        event: 'job.finished',
        job: this.job,
        durationMs: durationMs(),
        ...counts,
      });
    } catch (err) {
      // Só o nome do erro: a mensagem pode trazer dado pessoal.
      this.logger.error({
        event: 'job.failed',
        job: this.job,
        durationMs: durationMs(),
        error: err instanceof Error ? err.name : 'unknown',
      });
    } finally {
      this.running = false;
    }
  }
}
