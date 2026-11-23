import type { INestApplication } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';

export interface CapturedEvent {
  name: string;
  payload: unknown;
}

// Guardado no módulo antes de qualquer spy: uma 2ª captura no mesmo app não pode
// tomar o próprio spy como "original" (recursão infinita).
// eslint-disable-next-line @typescript-eslint/unbound-method -- chamado com .call(emitter)
const originalEmitAsync = EventEmitter2.prototype.emitAsync;

/** Espia `EventEmitter2.emitAsync` (chamando o original) e lista o que foi emitido. */
export function captureEvents(app: INestApplication): {
  list(): CapturedEvent[];
  restore(): void;
} {
  const emitter = app.get(EventEmitter2);
  const captured: CapturedEvent[] = [];
  // eslint-disable-next-line @typescript-eslint/unbound-method -- só inspeciona o spy
  const previous = emitter.emitAsync as unknown as jest.SpyInstance;
  if (jest.isMockFunction(previous)) previous.mockRestore();
  const spy = jest
    .spyOn(emitter, 'emitAsync')
    .mockImplementation((event, ...values): Promise<unknown[]> => {
      captured.push({ name: String(event), payload: values[0] });
      // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
      return originalEmitAsync.call(emitter, event, ...values) as Promise<
        unknown[]
      >;
    });
  return { list: () => [...captured], restore: () => spy.mockRestore() };
}
