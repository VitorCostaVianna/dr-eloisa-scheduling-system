import type { DentistAction } from '@sistema-agendamento/shared-types';
import {
  allowedDentistActions,
  assertCanDentistCancel,
  assertCanEditContact,
  assertCanMarkOutcome,
  assertCanReschedule,
  assertNewStartNotInPast,
  hasStarted,
  validateManualDuration,
} from './appointment-rules';
import { DomainError } from '../../common/errors/domain-error';
import { clinicInstant } from '../../../test/support/clock';

function thrown(fn: () => void): DomainError {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(DomainError);
    return e as DomainError;
  }
  throw new Error('esperava DomainError, nada foi lançado');
}

describe('[RN-35] sem passado', () => {
  const now = clinicInstant('2026-11-09 10:00');

  it('[CA-2.8] novo início 09:59 com now 10:00 lança START_IN_PAST', () => {
    const err = thrown(() =>
      assertNewStartNotInPast(clinicInstant('2026-11-09 09:59'), now),
    );
    expect(err.code).toBe('START_IN_PAST');
  });

  it('[CA-2.8] novo início == now lança START_IN_PAST (sem tolerância)', () => {
    const err = thrown(() => assertNewStartNotInPast(now, now));
    expect(err.code).toBe('START_IN_PAST');
  });

  it('[CA-2.8] novo início 10:01 passa', () => {
    expect(() =>
      assertNewStartNotInPast(clinicInstant('2026-11-09 10:01'), now),
    ).not.toThrow();
  });

  it('[CA-2.8] remarcar agendamento que começou às 09:30 lança ALREADY_STARTED', () => {
    const err = thrown(() =>
      assertCanReschedule(
        { status: 'CONFIRMED', startAt: clinicInstant('2026-11-09 09:30') },
        clinicInstant('2026-11-09 11:00'),
        now,
      ),
    );
    expect(err.code).toBe('ALREADY_STARTED');
  });

  it('[CA-2.8] remarcar confirmado futuro para 10:01 passa', () => {
    expect(() =>
      assertCanReschedule(
        { status: 'CONFIRMED', startAt: clinicInstant('2026-11-09 11:00') },
        clinicInstant('2026-11-09 10:01'),
        now,
      ),
    ).not.toThrow();
  });

  it('remarcar confirmado futuro para um início no passado lança START_IN_PAST', () => {
    const err = thrown(() =>
      assertCanReschedule(
        { status: 'CONFIRMED', startAt: clinicInstant('2026-11-09 11:00') },
        clinicInstant('2026-11-09 09:59'),
        now,
      ),
    );
    expect(err.code).toBe('START_IN_PAST');
  });

  it('remarcar com status diferente de CONFIRMED lança INVALID_STATE com o status atual', () => {
    const err = thrown(() =>
      assertCanReschedule(
        { status: 'CANCELLED', startAt: clinicInstant('2026-11-09 11:00') },
        clinicInstant('2026-11-09 12:00'),
        now,
      ),
    );
    expect(err.code).toBe('INVALID_STATE');
    expect(err.details).toEqual({ currentStatus: 'CANCELLED' });
  });

  it('status vem antes do tempo: CANCELLED já iniciado lança INVALID_STATE', () => {
    const err = thrown(() =>
      assertCanReschedule(
        { status: 'CANCELLED', startAt: clinicInstant('2026-11-09 09:30') },
        clinicInstant('2026-11-09 12:00'),
        now,
      ),
    );
    expect(err.code).toBe('INVALID_STATE');
  });
});

describe('[RN-32] cancelar', () => {
  const startAt = clinicInstant('2026-11-09 10:00');

  it('[CA-2.9] now 09:59 com início 10:00 passa', () => {
    expect(() =>
      assertCanDentistCancel(
        { status: 'CONFIRMED', startAt },
        clinicInstant('2026-11-09 09:59'),
      ),
    ).not.toThrow();
  });

  it('[CA-2.9] now 10:00 com início 10:00 lança ALREADY_STARTED', () => {
    const err = thrown(() =>
      assertCanDentistCancel(
        { status: 'CONFIRMED', startAt },
        clinicInstant('2026-11-09 10:00'),
      ),
    );
    expect(err.code).toBe('ALREADY_STARTED');
  });

  it('[CA-2.9] CANCELLED lança INVALID_STATE com currentStatus', () => {
    const err = thrown(() =>
      assertCanDentistCancel(
        { status: 'CANCELLED', startAt },
        clinicInstant('2026-11-09 09:00'),
      ),
    );
    expect(err.code).toBe('INVALID_STATE');
    expect(err.details).toEqual({ currentStatus: 'CANCELLED' });
  });
});

describe('[RN-36] concluído/faltou', () => {
  const startAt = clinicInstant('2026-11-09 10:00');

  it('[CA-2.10] now 09:59 com início 10:00 lança OUTCOME_TOO_EARLY', () => {
    const err = thrown(() =>
      assertCanMarkOutcome(
        { status: 'CONFIRMED', startAt },
        clinicInstant('2026-11-09 09:59'),
      ),
    );
    expect(err.code).toBe('OUTCOME_TOO_EARLY');
  });

  it('[CA-2.10] now 10:00 passa', () => {
    expect(() =>
      assertCanMarkOutcome(
        { status: 'CONFIRMED', startAt },
        clinicInstant('2026-11-09 10:00'),
      ),
    ).not.toThrow();
  });

  it('[CA-2.10] COMPLETED lança INVALID_STATE', () => {
    const err = thrown(() =>
      assertCanMarkOutcome(
        { status: 'COMPLETED', startAt },
        clinicInstant('2026-11-09 10:30'),
      ),
    );
    expect(err.code).toBe('INVALID_STATE');
    expect(err.details).toEqual({ currentStatus: 'COMPLETED' });
  });

  it('[CA-2.10] now 09:59: oferece reagendar, cancelar e editar contato (sem NO_SHOW)', () => {
    const actions: DentistAction[] = allowedDentistActions(
      { status: 'CONFIRMED', startAt },
      clinicInstant('2026-11-09 09:59'),
    );
    expect(actions).toEqual(['RESCHEDULE', 'CANCEL', 'EDIT_CONTACT']);
  });

  it('[CA-2.10] now 10:00: oferece só concluir e faltou', () => {
    expect(
      allowedDentistActions(
        { status: 'CONFIRMED', startAt },
        clinicInstant('2026-11-09 10:00'),
      ),
    ).toEqual(['COMPLETE', 'NO_SHOW']);
  });

  it('CANCELLED, COMPLETED e NO_SHOW não oferecem ação', () => {
    const now = clinicInstant('2026-11-09 09:00');
    expect(
      allowedDentistActions({ status: 'CANCELLED', startAt }, now),
    ).toEqual([]);
    expect(
      allowedDentistActions({ status: 'COMPLETED', startAt }, now),
    ).toEqual([]);
    expect(allowedDentistActions({ status: 'NO_SHOW', startAt }, now)).toEqual(
      [],
    );
  });

  it('PENDING, REJECTED e EXPIRED não oferecem ação', () => {
    const now = clinicInstant('2026-11-09 09:00');
    for (const status of ['PENDING', 'REJECTED', 'EXPIRED'] as const) {
      expect(allowedDentistActions({ status, startAt }, now)).toEqual([]);
    }
  });

  it('hasStarted: start <= now é verdadeiro; start > now é falso', () => {
    const start = clinicInstant('2026-11-09 10:00');
    expect(hasStarted(start, clinicInstant('2026-11-09 09:59'))).toBe(false);
    expect(hasStarted(start, clinicInstant('2026-11-09 10:00'))).toBe(true);
    expect(hasStarted(start, clinicInstant('2026-11-09 10:01'))).toBe(true);
  });
});

describe('[RN-38] editar contato', () => {
  it('[CA-2.21] CONFIRMED já iniciado lança ALREADY_STARTED', () => {
    const err = thrown(() =>
      assertCanEditContact(
        { status: 'CONFIRMED', startAt: clinicInstant('2026-11-09 10:00') },
        clinicInstant('2026-11-09 10:00'),
      ),
    );
    expect(err.code).toBe('ALREADY_STARTED');
  });

  it('CONFIRMED futuro passa', () => {
    expect(() =>
      assertCanEditContact(
        { status: 'CONFIRMED', startAt: clinicInstant('2026-11-09 10:00') },
        clinicInstant('2026-11-09 09:59'),
      ),
    ).not.toThrow();
  });

  it.each([
    'CANCELLED',
    'COMPLETED',
    'NO_SHOW',
    'PENDING',
    'REJECTED',
    'EXPIRED',
  ] as const)(
    '[CA-2.21] %s lança INVALID_STATE, no futuro e no passado',
    (status) => {
      const now = clinicInstant('2026-11-09 10:00');
      const future = thrown(() =>
        assertCanEditContact(
          { status, startAt: clinicInstant('2026-11-09 11:00') },
          now,
        ),
      );
      const past = thrown(() =>
        assertCanEditContact(
          { status, startAt: clinicInstant('2026-11-09 09:00') },
          now,
        ),
      );
      expect(future.code).toBe('INVALID_STATE');
      expect(future.details).toEqual({ currentStatus: status });
      expect(past.code).toBe('INVALID_STATE');
      expect(past.details).toEqual({ currentStatus: status });
    },
  );
});

describe('[RN-30] duração manual', () => {
  it.each([15, 30, 45, 60, 480])('%i minutos é aceito', (minutes) => {
    expect(() => validateManualDuration(minutes)).not.toThrow();
  });

  it.each([0, 10, 25, 495, -15, 30.5, Number.NaN])(
    '%p lança INVALID_DURATION',
    (minutes) => {
      expect(thrown(() => validateManualDuration(minutes)).code).toBe(
        'INVALID_DURATION',
      );
    },
  );
});
