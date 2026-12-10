import { DomainError } from '../errors/domain-error';
import { StorableBodyPipe } from './storable-body.pipe';

/** `depth` contêineres um dentro do outro; o objeto da raiz é o nível 1. */
const nested = (depth: number): unknown => {
  let value: unknown = 'ok';
  for (let level = 1; level < depth; level++) value = [value];
  return { x: value };
};

describe('profundidade máxima do corpo JSON', () => {
  const run = (value: unknown) =>
    new StorableBodyPipe().transform(value, { type: 'body' });

  it('32 níveis passam', () => {
    const body = nested(32);
    expect(run(body)).toBe(body);
  });

  it.each([33, 20_000])('%d níveis → VALIDATION_FAILED', (depth) => {
    let failure: unknown = null;
    try {
      run(nested(depth));
    } catch (err) {
      failure = err;
    }
    expect(failure).toBeInstanceOf(DomainError);
    expect((failure as DomainError).code).toBe('VALIDATION_FAILED');
  });
});
