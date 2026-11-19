import { generateCancellationToken } from './cancellation-token';

describe('[RN-38] token de cancelamento (spec 6.4)', () => {
  it('32 bytes 0x00 viram 43 caracteres "A" em base64url', () => {
    const random = (n: number) => Buffer.alloc(n, 0x00);
    expect(generateCancellationToken(random)).toBe('A'.repeat(43));
  });

  it('com o aleatório real: 43 caracteres base64url e valores distintos', () => {
    const a = generateCancellationToken();
    const b = generateCancellationToken();
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(b).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(a).not.toBe(b);
  });
});
