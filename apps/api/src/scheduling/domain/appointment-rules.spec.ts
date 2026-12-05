import type { DentistAction } from '@sistema-agendamento/shared-types';
import {
  allowedDentistActions,
  approvalDeadline,
  assertCanApprove,
  assertCanDentistCancel,
  assertCanEditContact,
  assertCanMarkOutcome,
  assertCanReject,
  assertCanReschedule,
  assertNewStartNotInPast,
  effectiveStatus,
  hasStarted,
  isLastMinuteRequest,
  openRequestStartBound,
  patientCancelPath,
  pendingOutcome,
  timedOutStartBound,
  validateManualDuration,
} from './appointment-rules';
import { DomainError } from '../../common/errors/domain-error';
import { clinicInstant } from '../../../test/support/clock';

// Muito antes de todos os inícios; só pesa em PENDING.
const CREATED_AT = clinicInstant('2026-11-01 10:00');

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
        {
          status: 'CONFIRMED',
          startAt: clinicInstant('2026-11-09 09:30'),
        },
        clinicInstant('2026-11-09 11:00'),
        now,
      ),
    );
    expect(err.code).toBe('ALREADY_STARTED');
  });

  it('[CA-2.8] remarcar confirmado futuro para 10:01 passa', () => {
    expect(() =>
      assertCanReschedule(
        {
          status: 'CONFIRMED',
          startAt: clinicInstant('2026-11-09 11:00'),
        },
        clinicInstant('2026-11-09 10:01'),
        now,
      ),
    ).not.toThrow();
  });

  it('remarcar confirmado futuro para um início no passado lança START_IN_PAST', () => {
    const err = thrown(() =>
      assertCanReschedule(
        {
          status: 'CONFIRMED',
          startAt: clinicInstant('2026-11-09 11:00'),
        },
        clinicInstant('2026-11-09 09:59'),
        now,
      ),
    );
    expect(err.code).toBe('START_IN_PAST');
  });

  it('remarcar com status diferente de CONFIRMED lança INVALID_STATE com o status atual', () => {
    const err = thrown(() =>
      assertCanReschedule(
        {
          status: 'CANCELLED',
          startAt: clinicInstant('2026-11-09 11:00'),
        },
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
        {
          status: 'CANCELLED',
          startAt: clinicInstant('2026-11-09 09:30'),
        },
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
      { status: 'CONFIRMED', createdAt: CREATED_AT, startAt },
      clinicInstant('2026-11-09 09:59'),
    );
    expect(actions).toEqual(['RESCHEDULE', 'CANCEL', 'EDIT_CONTACT']);
  });

  it('[CA-2.10] now 10:00: oferece só concluir e faltou', () => {
    expect(
      allowedDentistActions(
        { status: 'CONFIRMED', createdAt: CREATED_AT, startAt },
        clinicInstant('2026-11-09 10:00'),
      ),
    ).toEqual(['COMPLETE', 'NO_SHOW']);
  });

  it('CANCELLED, COMPLETED e NO_SHOW não oferecem ação', () => {
    const now = clinicInstant('2026-11-09 09:00');
    expect(
      allowedDentistActions(
        { status: 'CANCELLED', createdAt: CREATED_AT, startAt },
        now,
      ),
    ).toEqual([]);
    expect(
      allowedDentistActions(
        { status: 'COMPLETED', createdAt: CREATED_AT, startAt },
        now,
      ),
    ).toEqual([]);
    expect(
      allowedDentistActions(
        { status: 'NO_SHOW', createdAt: CREATED_AT, startAt },
        now,
      ),
    ).toEqual([]);
  });

  it('REJECTED e EXPIRED não oferecem ação', () => {
    const now = clinicInstant('2026-11-09 09:00');
    for (const status of ['REJECTED', 'EXPIRED'] as const) {
      expect(
        allowedDentistActions({ status, createdAt: CREATED_AT, startAt }, now),
      ).toEqual([]);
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
        {
          status: 'CONFIRMED',
          createdAt: CREATED_AT,
          startAt: clinicInstant('2026-11-09 10:00'),
        },
        clinicInstant('2026-11-09 10:00'),
      ),
    );
    expect(err.code).toBe('ALREADY_STARTED');
  });

  it('CONFIRMED futuro passa', () => {
    expect(() =>
      assertCanEditContact(
        {
          status: 'CONFIRMED',
          createdAt: CREATED_AT,
          startAt: clinicInstant('2026-11-09 10:00'),
        },
        clinicInstant('2026-11-09 09:59'),
      ),
    ).not.toThrow();
  });

  it.each([
    'CANCELLED',
    'COMPLETED',
    'NO_SHOW',
    'REJECTED',
    'EXPIRED',
  ] as const)(
    '[CA-2.21] %s lança INVALID_STATE, no futuro e no passado',
    (status) => {
      const now = clinicInstant('2026-11-09 10:00');
      const future = thrown(() =>
        assertCanEditContact(
          {
            status,
            createdAt: CREATED_AT,
            startAt: clinicInstant('2026-11-09 11:00'),
          },
          now,
        ),
      );
      const past = thrown(() =>
        assertCanEditContact(
          {
            status,
            createdAt: CREATED_AT,
            startAt: clinicInstant('2026-11-09 09:00'),
          },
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

// Pedido da CA-3.13: criado sábado 07/11 10:00 para segunda 09/11 08:00 (46h antes).
const EARLY = {
  status: 'PENDING' as const,
  createdAt: clinicInstant('2026-11-07 10:00'),
  startAt: clinicInstant('2026-11-09 08:00'),
};
// Pedido da CA-3.15: criado domingo 08/11 09:00 para segunda 09/11 08:00 (23h antes).
const LAST_MINUTE = {
  status: 'PENDING' as const,
  createdAt: clinicInstant('2026-11-08 09:00'),
  startAt: clinicInstant('2026-11-09 08:00'),
};
// Pedido da CA-3.16: criado exatamente 24h antes.
const EXACTLY_24H = {
  status: 'PENDING' as const,
  createdAt: clinicInstant('2026-11-08 08:00'),
  startAt: clinicInstant('2026-11-09 08:00'),
};

/** 07:59:59 etc.: clinicInstant só vai até o minuto. */
function plusMs(local: string, ms: number): Date {
  return new Date(clinicInstant(local).getTime() + ms);
}

describe('[RN-23] prazo de aprovação', () => {
  it('[CA-3.13] prazo de segunda 09/11 08:00 é domingo 08/11 08:00', () => {
    expect(approvalDeadline(EARLY.startAt)).toEqual(
      clinicInstant('2026-11-08 08:00'),
    );
  });

  it('o prazo é 24h absolutas, mesmo atravessando a troca de horário de verão', () => {
    const tz = 'America/New_York';
    expect(approvalDeadline(clinicInstant('2026-11-01 12:00', tz))).toEqual(
      clinicInstant('2026-10-31 13:00', tz),
    );
  });

  it('[CA-3.13] domingo 07:59 ainda OPEN; 1 ms antes das 08:00 também', () => {
    expect(pendingOutcome(EARLY, clinicInstant('2026-11-08 07:59'))).toBe(
      'OPEN',
    );
    expect(pendingOutcome(EARLY, plusMs('2026-11-08 08:00', -1))).toBe('OPEN');
  });

  it('[CA-3.13] domingo 08:00 é APPROVAL_TIMEOUT', () => {
    expect(pendingOutcome(EARLY, clinicInstant('2026-11-08 08:00'))).toBe(
      'APPROVAL_TIMEOUT',
    );
  });
});

describe('[RN-24] pedido em cima da hora', () => {
  it('[CA-3.13] 46h antes não é em cima da hora', () => {
    expect(isLastMinuteRequest(EARLY.createdAt, EARLY.startAt)).toBe(false);
  });

  it('1 ms antes de startAt − 24h não é em cima da hora', () => {
    expect(
      isLastMinuteRequest(plusMs('2026-11-08 08:00', -1), EARLY.startAt),
    ).toBe(false);
  });

  it('[CA-3.15] 23h antes é em cima da hora', () => {
    expect(
      isLastMinuteRequest(LAST_MINUTE.createdAt, LAST_MINUTE.startAt),
    ).toBe(true);
  });

  it('[CA-3.16] exatamente 24h antes é em cima da hora', () => {
    expect(
      isLastMinuteRequest(EXACTLY_24H.createdAt, EXACTLY_24H.startAt),
    ).toBe(true);
  });

  it('[CA-3.16] exatamente 24h: nunca APPROVAL_TIMEOUT; OPEN até o início, depois EXPIRED', () => {
    expect(pendingOutcome(EXACTLY_24H, EXACTLY_24H.createdAt)).toBe('OPEN');
    expect(pendingOutcome(EXACTLY_24H, plusMs('2026-11-09 08:00', -1))).toBe(
      'OPEN',
    );
    expect(pendingOutcome(EXACTLY_24H, EXACTLY_24H.startAt)).toBe('EXPIRED');
  });
});

describe('[RN-25] expiração', () => {
  it('[CA-3.15] OPEN até segunda 07:59:59', () => {
    expect(
      pendingOutcome(LAST_MINUTE, plusMs('2026-11-09 07:59', 59_000)),
    ).toBe('OPEN');
  });

  it('[CA-3.15] EXPIRED a partir de segunda 08:00', () => {
    expect(pendingOutcome(LAST_MINUTE, clinicInstant('2026-11-09 08:00'))).toBe(
      'EXPIRED',
    );
  });

  it('[CA-3.32] segunda 08:30: o de 46h antes é APPROVAL_TIMEOUT, o de 23h antes é EXPIRED', () => {
    const now = clinicInstant('2026-11-09 08:30');
    expect(pendingOutcome(EARLY, now)).toBe('APPROVAL_TIMEOUT');
    expect(pendingOutcome(LAST_MINUTE, now)).toBe('EXPIRED');
  });
});

describe('[RN-26] aprovar e recusar respeitam o prazo', () => {
  const guards = [
    [
      'assertCanApprove',
      (a: Parameters<typeof assertCanApprove>[0], now: Date) =>
        assertCanApprove(a, now),
    ],
    [
      'assertCanReject',
      (a: Parameters<typeof assertCanReject>[0], now: Date) =>
        assertCanReject(a, now),
    ],
  ] as const;

  describe.each(guards)('%s', (_name, guard) => {
    it('[CA-3.14] domingo 08/11 07:59 passa', () => {
      expect(() =>
        guard(EARLY, clinicInstant('2026-11-08 07:59')),
      ).not.toThrow();
    });

    it.each(['2026-11-08 08:00', '2026-11-08 08:01', '2026-11-09 08:30'])(
      '[CA-3.14] [CA-3.34] pedido antecipado em %s lança APPROVAL_EXPIRED',
      (local) => {
        const err = thrown(() => guard(EARLY, clinicInstant(local)));
        expect(err.code).toBe('APPROVAL_EXPIRED');
        expect(err.details).toEqual({ currentStatus: 'PENDING' });
      },
    );

    it('[CA-3.15] em cima da hora passa até segunda 07:59:59', () => {
      expect(() =>
        guard(LAST_MINUTE, plusMs('2026-11-09 07:59', 59_000)),
      ).not.toThrow();
    });

    it('[CA-3.15] em cima da hora às 08:00 lança APPROVAL_EXPIRED', () => {
      const err = thrown(() => guard(LAST_MINUTE, LAST_MINUTE.startAt));
      expect(err.code).toBe('APPROVAL_EXPIRED');
      expect(err.details).toEqual({ currentStatus: 'PENDING' });
    });

    it.each([
      'CONFIRMED',
      'REJECTED',
      'CANCELLED',
      'EXPIRED',
      'COMPLETED',
      'NO_SHOW',
    ] as const)('%s lança INVALID_STATE, antes e depois do prazo', (status) => {
      for (const local of ['2026-11-08 07:00', '2026-11-09 09:00']) {
        const err = thrown(() =>
          guard({ ...EARLY, status }, clinicInstant(local)),
        );
        expect(err.code).toBe('INVALID_STATE');
        expect(err.details).toEqual({ currentStatus: status });
      }
    });
  });
});

describe('[RN-38] editar contato de pendente (RN-26)', () => {
  it('PENDING aberto passa (antecipado e em cima da hora)', () => {
    expect(() =>
      assertCanEditContact(EARLY, clinicInstant('2026-11-08 07:59')),
    ).not.toThrow();
    expect(() =>
      assertCanEditContact(LAST_MINUTE, plusMs('2026-11-09 07:59', 59_000)),
    ).not.toThrow();
  });

  it('[CA-3.34] PENDING antecipado com prazo vencido lança APPROVAL_EXPIRED', () => {
    const err = thrown(() =>
      assertCanEditContact(EARLY, clinicInstant('2026-11-08 08:00')),
    );
    expect(err.code).toBe('APPROVAL_EXPIRED');
    expect(err.details).toEqual({ currentStatus: 'PENDING' });
  });

  it.each([
    ['antecipado, depois do início', EARLY, '2026-11-09 08:30'],
    ['em cima da hora, no início', LAST_MINUTE, '2026-11-09 08:00'],
  ] as const)('PENDING %s lança APPROVAL_EXPIRED', (_label, a, local) => {
    const err = thrown(() => assertCanEditContact(a, clinicInstant(local)));
    expect(err.code).toBe('APPROVAL_EXPIRED');
  });

  it('PENDING aberto oferece aprovar, recusar e editar contato', () => {
    expect(
      allowedDentistActions(EARLY, clinicInstant('2026-11-08 07:59')),
    ).toEqual(['APPROVE', 'REJECT', 'EDIT_CONTACT']);
    expect(
      allowedDentistActions(LAST_MINUTE, plusMs('2026-11-09 07:59', 59_000)),
    ).toEqual(['APPROVE', 'REJECT', 'EDIT_CONTACT']);
  });

  it('[CA-3.34] PENDING vencido não oferece ação', () => {
    expect(
      allowedDentistActions(EARLY, clinicInstant('2026-11-08 08:00')),
    ).toEqual([]);
    expect(allowedDentistActions(LAST_MINUTE, LAST_MINUTE.startAt)).toEqual([]);
  });
});

describe('[RN-54] estado efetivo de pendente vencido', () => {
  it('[CA-3.28] domingo 08:02 o paciente vê cancelado por falta de aprovação', () => {
    expect(effectiveStatus(EARLY, clinicInstant('2026-11-08 08:02'))).toEqual({
      status: 'CANCELLED',
      cancelReason: 'APPROVAL_TIMEOUT',
    });
  });

  it('[CA-3.32] depois do início continua cancelado por falta de aprovação; o em cima da hora é EXPIRED', () => {
    const now = clinicInstant('2026-11-09 08:30');
    expect(effectiveStatus(EARLY, now)).toEqual({
      status: 'CANCELLED',
      cancelReason: 'APPROVAL_TIMEOUT',
    });
    expect(effectiveStatus(LAST_MINUTE, now)).toEqual({ status: 'EXPIRED' });
  });

  it('pendente aberto continua PENDING', () => {
    expect(effectiveStatus(EARLY, clinicInstant('2026-11-08 07:59'))).toEqual({
      status: 'PENDING',
    });
  });

  it('status já gravado passa como está, com o motivo, mesmo depois do prazo', () => {
    const now = clinicInstant('2026-11-09 08:30');
    expect(
      effectiveStatus(
        { ...EARLY, status: 'CANCELLED', cancelReason: 'PATIENT' },
        now,
      ),
    ).toEqual({ status: 'CANCELLED', cancelReason: 'PATIENT' });
    expect(effectiveStatus({ ...EARLY, status: 'CONFIRMED' }, now)).toEqual({
      status: 'CONFIRMED',
    });
  });
});

describe('[RN-50] caminho do cancelamento pelo paciente', () => {
  it('PENDING dentro do prazo é T5 (antecipado e em cima da hora)', () => {
    expect(patientCancelPath(EARLY, clinicInstant('2026-11-08 07:59'))).toBe(
      'T5',
    );
    expect(
      patientCancelPath(LAST_MINUTE, plusMs('2026-11-09 07:59', 59_000)),
    ).toBe('T5');
  });

  it.each([
    '2026-11-08 08:00',
    '2026-11-08 08:02',
    '2026-11-09 08:00',
    '2026-11-09 08:30',
  ])(
    '[CA-3.28] PENDING antecipado vencido em %s é T5b, mesmo depois do início',
    (local) => {
      expect(patientCancelPath(EARLY, clinicInstant(local))).toBe('T5b');
    },
  );

  it('CONFIRMED antes do início é T10, mesmo a menos de 24h', () => {
    expect(
      patientCancelPath(
        { ...EARLY, status: 'CONFIRMED' },
        plusMs('2026-11-09 07:59', 59_000),
      ),
    ).toBe('T10');
  });

  it('CONFIRMED a partir do início é DENIED', () => {
    expect(
      patientCancelPath({ ...EARLY, status: 'CONFIRMED' }, EARLY.startAt),
    ).toBe('DENIED');
  });

  it('PENDING em cima da hora a partir do início é DENIED', () => {
    expect(patientCancelPath(LAST_MINUTE, LAST_MINUTE.startAt)).toBe('DENIED');
    expect(
      patientCancelPath(EXACTLY_24H, clinicInstant('2026-11-09 08:30')),
    ).toBe('DENIED');
  });

  it.each([
    'CANCELLED',
    'REJECTED',
    'EXPIRED',
    'COMPLETED',
    'NO_SHOW',
  ] as const)('%s é DENIED', (status) => {
    expect(
      patientCancelPath(
        { ...EARLY, status },
        clinicInstant('2026-11-08 07:00'),
      ),
    ).toBe('DENIED');
  });
});

describe('[RN-26] limite de início no WHERE de um pedido aberto', () => {
  const startAt = clinicInstant('2026-11-09 08:00');
  const now = clinicInstant('2026-11-08 07:00');
  const dayAfterNow = clinicInstant('2026-11-09 07:00');

  it('pedido normal: só casa início depois de agora + 24h', () => {
    const createdAt = clinicInstant('2026-11-07 10:00');
    expect(openRequestStartBound({ createdAt, startAt }, now)).toEqual({
      gt: dayAfterNow,
    });
  });

  it('pedido em cima da hora: só casa início depois de agora', () => {
    const createdAt = clinicInstant('2026-11-08 09:00');
    expect(openRequestStartBound({ createdAt, startAt }, now)).toEqual({
      gt: now,
    });
  });
});

describe('[RN-23] timedOutStartBound', () => {
  it('é o complemento do limite de openRequestStartBound para o pedido normal', () => {
    const now = clinicInstant('2026-11-08 08:00');
    const startAt = clinicInstant('2026-11-09 08:00');
    expect(timedOutStartBound(now)).toEqual({ lte: startAt });
    expect(
      openRequestStartBound({ startAt, createdAt: CREATED_AT }, now),
    ).toEqual({ gt: startAt });
  });
});
