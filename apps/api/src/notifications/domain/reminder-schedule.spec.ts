import { CLINIC_TIME_ZONE } from '../../common/time/clinic-time';
import { clinicInstant } from '../../../test/support/clock';
import {
  isReminderDue,
  reminderDueAt,
  type ReminderDueInput,
  reminderDedupeKey,
} from './reminder-schedule';

const due = (start: string) =>
  reminderDueAt(clinicInstant(start), CLINIC_TIME_ZONE);

/** CONFIRMED terça 10/11 14:00, com e-mail, nada planejado ainda. */
const isDue = (now: string, over: Partial<ReminderDueInput> = {}) =>
  isReminderDue(
    {
      status: 'CONFIRMED',
      contactEmail: 'maria@example.com',
      startAt: clinicInstant('2026-11-10 14:00'),
      now: clinicInstant(now),
      reminderAlreadyPlanned: false,
      scheduleEmailAfterDue: false,
      ...over,
    },
    CLINIC_TIME_ZONE,
  );

describe('[RN-62] momento do lembrete: 07:00', () => {
  // CA-4.6: CONFIRMED terça 10/11 14:00 → lembrete em 10/11 a partir das 07:00.
  // CONFIRMED segunda 09/11 08:00 → lembrete domingo 08/11 a partir das 07:00.
  it('[CA-4.6] tarde: 07:00 do mesmo dia; manhã de segunda: 07:00 de domingo', () => {
    expect(due('2026-11-10 14:00')).toEqual(clinicInstant('2026-11-10 07:00'));
    expect(due('2026-11-09 08:00')).toEqual(clinicInstant('2026-11-08 07:00'));
  });

  it('[CA-4.6] não sai às 06:59 e sai a partir das 07:00 (tarde)', () => {
    expect(isDue('2026-11-10 06:59')).toBe(false);
    expect(isDue('2026-11-10 07:00')).toBe(true);
  });

  it('[CA-4.6] não sai às 06:59 de domingo e sai às 07:00 (segunda de manhã)', () => {
    const startAt = clinicInstant('2026-11-09 08:00');
    expect(isDue('2026-11-08 06:59', { startAt })).toBe(false);
    expect(isDue('2026-11-08 07:00', { startAt })).toBe(true);
  });

  // CA-4.7: CONFIRMED às 11:30 (encaixe no almoço) é "manhã" → 07:00 do dia anterior.
  it('[CA-4.7] 11:30 recebe às 07:00 do dia anterior', () => {
    expect(due('2026-11-10 11:30')).toEqual(clinicInstant('2026-11-09 07:00'));
    expect(
      isDue('2026-11-09 07:00', {
        startAt: clinicInstant('2026-11-10 11:30'),
      }),
    ).toBe(true);
  });

  it('o limite é 12:00: 11:59 é manhã, 12:00 é tarde', () => {
    expect(due('2026-11-10 11:59')).toEqual(clinicInstant('2026-11-09 07:00'));
    expect(due('2026-11-10 12:00')).toEqual(clinicInstant('2026-11-10 07:00'));
  });

  it('o dia anterior atravessa a virada de mês e de ano', () => {
    expect(due('2026-12-01 09:00')).toEqual(clinicInstant('2026-11-30 07:00'));
    expect(due('2027-01-01 09:00')).toEqual(clinicInstant('2026-12-31 07:00'));
  });

  it('usa o fuso recebido por parâmetro', () => {
    const tz = 'America/Manaus';
    expect(reminderDueAt(clinicInstant('2026-11-10 14:00', tz), tz)).toEqual(
      clinicInstant('2026-11-10 07:00', tz),
    );
  });
});

describe('[RN-62] só CONFIRMED e só com e-mail', () => {
  // CA-4.11: PENDING, CANCELLED ou qualquer status diferente de CONFIRMED → nenhum
  // lembrete.
  it.each([
    'PENDING',
    'CANCELLED',
    'REJECTED',
    'EXPIRED',
    'COMPLETED',
    'NO_SHOW',
  ])('[CA-4.11] %s não recebe lembrete', (status) => {
    expect(isDue('2026-11-10 07:00', { status })).toBe(false);
  });

  // CA-4.4: sem contactEmail, nenhum e-mail de paciente.
  it('[CA-4.4] sem contactEmail não há lembrete', () => {
    expect(isDue('2026-11-10 07:00', { contactEmail: null })).toBe(false);
  });
});

describe('[RN-63] lembrete com recuperação e sem repetição', () => {
  it('servidor fora às 07:00: ainda sai até antes do início', () => {
    expect(isDue('2026-11-10 13:59')).toBe(true);
  });

  it('no início ou depois dele não sai mais', () => {
    expect(isDue('2026-11-10 14:00')).toBe(false);
    expect(isDue('2026-11-10 14:01')).toBe(false);
  });

  it('já planejado para este startAt: não repete', () => {
    expect(isDue('2026-11-10 07:01', { reminderAlreadyPlanned: true })).toBe(
      false,
    );
  });

  it('confirmado depois do momento do lembrete: sem lembrete', () => {
    expect(isDue('2026-11-10 09:01', { scheduleEmailAfterDue: true })).toBe(
      false,
    );
  });

  // CA-4.16: remarcado às 09:00 para 15:00 do mesmo dia COM aviso → sem novo lembrete.
  it('[CA-4.16] remarcação com aviso depois do dueAt: sem novo lembrete', () => {
    expect(
      isDue('2026-11-10 09:01', {
        startAt: clinicInstant('2026-11-10 15:00'),
        scheduleEmailAfterDue: true,
      }),
    ).toBe(false);
  });

  // CA-4.16: repetindo SEM aviso → o lembrete do novo horário sai na próxima execução.
  // A chave do horário novo (15:00) ainda não existe.
  it('[CA-4.16] remarcação sem aviso: o lembrete das 15:00 sai na próxima execução', () => {
    expect(
      isDue('2026-11-10 09:01', {
        startAt: clinicInstant('2026-11-10 15:00'),
        reminderAlreadyPlanned: false,
        scheduleEmailAfterDue: false,
      }),
    ).toBe(true);
  });

  // CA-4.17: quinta 12/11 14:00 remarcado na segunda 09/11 (antes do dueAt) com aviso →
  // o lembrete de quinta 07:00 sai normalmente (o aviso não é >= dueAt).
  it('[CA-4.17] remarcado antes do dueAt: lembrete de quinta 07:00 sai', () => {
    const startAt = clinicInstant('2026-11-12 14:00');
    expect(reminderDueAt(startAt, CLINIC_TIME_ZONE)).toEqual(
      clinicInstant('2026-11-12 07:00'),
    );
    expect(isDue('2026-11-09 10:00', { startAt })).toBe(false);
    expect(isDue('2026-11-12 07:00', { startAt })).toBe(true);
  });

  // CA-4.18: confirmação FAILED criada depois do dueAt não conta → lembrete enviado.
  // (Parte pura: FAILED chega como scheduleEmailAfterDue = false; a consulta é da T3.)
  it('[CA-4.18] confirmação FAILED não impede o lembrete', () => {
    expect(isDue('2026-11-10 10:00', { scheduleEmailAfterDue: false })).toBe(
      true,
    );
  });
});

describe('chave do lembrete (arquitetura §2.10)', () => {
  it('é reminder:{agendamento}:{início em ISO UTC}', () => {
    expect(reminderDedupeKey('abc', clinicInstant('2026-11-10 14:00'))).toBe(
      'reminder:abc:2026-11-10T17:00:00.000Z',
    );
  });
});
