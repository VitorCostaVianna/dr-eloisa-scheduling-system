import { PURGEABLE_STATUSES, purgeCutoff } from './purge-policy';
import { clinicInstant } from '../../../test/support/clock';

describe('[RN-70] expurgo de encerrados', () => {
  const now = clinicInstant('2026-11-16 08:00');
  // Regra do repositório: apaga quem tem closedAt <= purgeCutoff(now).
  const purges = (closedAt: Date) =>
    closedAt.getTime() <= purgeCutoff(now).getTime();

  it('o corte é agora − 7 dias', () => {
    expect(purgeCutoff(now)).toEqual(clinicInstant('2026-11-09 08:00'));
  });

  it('[CA-3.29] encerrado há 7 dias e 1 minuto entra; há 6 dias fica', () => {
    expect(purges(clinicInstant('2026-11-09 07:59'))).toBe(true);
    expect(purges(clinicInstant('2026-11-10 08:00'))).toBe(false);
  });

  it('na borda: 7 dias exatos entra; 1 ms a menos fica', () => {
    const exact = clinicInstant('2026-11-09 08:00');
    expect(purges(exact)).toBe(true);
    expect(purges(new Date(exact.getTime() + 1))).toBe(false);
  });

  it('7 dias absolutos, mesmo atravessando a troca de horário de verão', () => {
    const tz = 'America/New_York';
    expect(purgeCutoff(clinicInstant('2026-11-04 12:00', tz))).toEqual(
      clinicInstant('2026-10-28 13:00', tz),
    );
  });
});

describe('[RN-71] fora do expurgo', () => {
  it('[CA-3.29] só REJECTED, CANCELLED e EXPIRED são apagáveis', () => {
    expect([...PURGEABLE_STATUSES].sort()).toEqual([
      'CANCELLED',
      'EXPIRED',
      'REJECTED',
    ]);
  });
});
