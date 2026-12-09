import { clinicInstant } from '../../../test/support/clock';
import { afterFailure } from './retry-policy';

const now = clinicInstant('2026-11-09 08:00');

describe('[RN-60] retentativa do envio (arquitetura §2.10)', () => {
  it.each([
    [1, '2026-11-09 08:01'],
    [2, '2026-11-09 08:05'],
    [3, '2026-11-09 08:15'],
    [4, '2026-11-09 09:00'],
  ])('falha %i: continua PENDING, próxima tentativa %s', (attempts, next) => {
    expect(afterFailure(attempts, now)).toEqual({
      status: 'PENDING',
      nextAttemptAt: clinicInstant(next),
    });
  });

  it.each([5, 6])('falha %i: FAILED', (attempts) => {
    expect(afterFailure(attempts, now)).toEqual({ status: 'FAILED' });
  });
});
