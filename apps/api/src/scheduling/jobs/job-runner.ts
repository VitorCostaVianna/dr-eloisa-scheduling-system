import { Logger } from '@nestjs/common';

/**
 * O que todo job faz em volta do caso de uso (arquitetura §2.9): não sobrepor execuções no
 * mesmo processo e logar o desfecho, sem dado pessoal.
 */
export class JobRunner {
  private readonly logger: Logger;
  private running = false;

  constructor(private readonly job: string) {
    this.logger = new Logger(job);
  }

  /** Não rejeita: a falha vira log e a próxima execução tenta de novo. */
  async run(work: () => Promise<object>): Promise<void> {
    if (this.running) return;
    this.running = true;
    const startedAt = performance.now();
    const durationMs = () => Math.round(performance.now() - startedAt);
    try {
      const counts = await work();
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
