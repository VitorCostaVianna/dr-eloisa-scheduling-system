import type { INestApplication } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { captureEvents } from '../../support/events';

describe('captureEvents (helper de teste)', () => {
  const emitter = new EventEmitter2();
  const app = { get: () => emitter } as unknown as INestApplication;
  const received: unknown[] = [];
  emitter.on('x.happened', (p: unknown) => {
    received.push(p);
  });

  beforeEach(() => {
    received.length = 0;
  });

  it('captura repetida no mesmo app não estoura a pilha e cada lista começa vazia', async () => {
    const first = captureEvents(app);
    const second = captureEvents(app);

    await emitter.emitAsync('x.happened', { id: 1 });

    expect(second.list()).toEqual([{ name: 'x.happened', payload: { id: 1 } }]);
    expect(first.list()).toEqual([]);
    expect(received).toEqual([{ id: 1 }]);
    second.restore();
  });

  it('restore() devolve o comportamento original', async () => {
    const cap = captureEvents(app);
    cap.restore();

    await emitter.emitAsync('x.happened', { id: 2 });

    expect(cap.list()).toEqual([]);
    expect(received).toEqual([{ id: 2 }]);
    // eslint-disable-next-line @typescript-eslint/unbound-method
    expect(jest.isMockFunction(emitter.emitAsync)).toBe(false);
  });
});
