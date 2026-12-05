import type { INestApplication } from '@nestjs/common';
import { Logger, PinoLogger } from 'nestjs-pino';
import { symbols } from 'pino';

/**
 * Captura tudo o que a app escreve: destino do pino (log HTTP incluído), console e
 * stdout/stderr. Chamar depois do createTestApp e restaurar no afterAll.
 */
export function captureLogs(app: INestApplication): {
  text(): string;
  restore(): void;
} {
  app.useLogger(app.get(Logger));
  const written: string[] = [];
  const spies: jest.SpyInstance[] = [];
  const root = PinoLogger.root as unknown as Record<
    symbol,
    { write: (line: string) => boolean }
  >;
  spies.push(
    jest
      .spyOn(root[symbols.streamSym], 'write')
      .mockImplementation((line: string) => {
        written.push(line);
        return true;
      }),
  );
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
