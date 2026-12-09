import { isDentistKind, type NotificationKind } from './notification-kind';
import { planNotifications, type PlanInput } from './notification-plan';

// A ordem dos kinds não é regra: compara como conjunto (com repetição).
const plan = (input: PlanInput, hasEmail: boolean) =>
  [...planNotifications(input, hasEmail)].sort();
const sorted = (kinds: NotificationKind[]) => [...kinds].sort();

type Row = [string, PlanInput, NotificationKind[], NotificationKind[]];

// [descrição, evento, kinds com e-mail do paciente, kinds sem e-mail do paciente]
const TABLE: Row[] = [
  [
    'T1 pedido novo',
    { event: 'requested' },
    ['request_received', 'dentist_new_request'],
    ['dentist_new_request'],
  ],
  [
    'T2 marcação direta com aviso',
    { event: 'confirmed', via: 'DIRECT', notifyPatient: true },
    ['direct_booking'],
    [],
  ],
  [
    'T2 marcação direta sem aviso',
    { event: 'confirmed', via: 'DIRECT', notifyPatient: false },
    [],
    [],
  ],
  [
    'T3 aprovação',
    { event: 'confirmed', via: 'APPROVAL', notifyPatient: true },
    ['confirmed'],
    [],
  ],
  [
    'T3 aprovação (aviso não é opcional)',
    { event: 'confirmed', via: 'APPROVAL', notifyPatient: false },
    ['confirmed'],
    [],
  ],
  ['T4 recusa', { event: 'rejected' }, ['rejected'], []],
  [
    'T5/T10 cancelado pelo paciente',
    { event: 'cancelled', reason: 'PATIENT', notifyPatient: true },
    ['patient_cancelled_confirmation', 'dentist_patient_cancelled'],
    ['dentist_patient_cancelled'],
  ],
  [
    'T5/T10 cancelado pelo paciente (aviso não é opcional)',
    { event: 'cancelled', reason: 'PATIENT', notifyPatient: false },
    ['patient_cancelled_confirmation', 'dentist_patient_cancelled'],
    ['dentist_patient_cancelled'],
  ],
  [
    'T5b/T6 prazo de 24h, sem "paciente cancelou" para a dentista',
    { event: 'cancelled', reason: 'APPROVAL_TIMEOUT', notifyPatient: true },
    ['cancelled_timeout'],
    [],
  ],
  [
    'T5b/T6 prazo de 24h (aviso não é opcional)',
    { event: 'cancelled', reason: 'APPROVAL_TIMEOUT', notifyPatient: false },
    ['cancelled_timeout'],
    [],
  ],
  [
    'T7 bloqueio',
    { event: 'cancelled', reason: 'BLOCK', notifyPatient: true },
    ['cancelled_block'],
    [],
  ],
  [
    'T7 bloqueio (aviso não é opcional)',
    { event: 'cancelled', reason: 'BLOCK', notifyPatient: false },
    ['cancelled_block'],
    [],
  ],
  ['T8 expiração', { event: 'expired' }, [], []],
  [
    'T9 remarcação com aviso',
    { event: 'rescheduled', notifyPatient: true },
    ['rescheduled'],
    [],
  ],
  [
    'T9 remarcação sem aviso',
    { event: 'rescheduled', notifyPatient: false },
    [],
    [],
  ],
  [
    'T11 cancelado pela dentista com aviso',
    { event: 'cancelled', reason: 'DENTIST', notifyPatient: true },
    ['cancelled_dentist'],
    [],
  ],
  [
    'T11 cancelado pela dentista sem aviso',
    { event: 'cancelled', reason: 'DENTIST', notifyPatient: false },
    [],
    [],
  ],
  ['T13 contato editado', { event: 'contact_updated' }, [], []],
];

describe('[RN-60] e-mails gerados por evento', () => {
  // CA-4.3: Para cada transição da tabela da seção 5, o e-mail da coluna "E-mail" é
  // enviado, e nenhum outro (expiração e edição de contato não enviam nada).
  it.each(TABLE)('[CA-4.3] %s', (_name, input, withEmail) => {
    expect(plan(input, true)).toEqual(sorted(withEmail));
  });

  // CA-4.4: sem contactEmail, nenhum e-mail de paciente é gerado, em nenhuma transição.
  // Os da dentista (RN-61) continuam.
  it.each(TABLE)(
    '[CA-4.4] sem e-mail do paciente: %s',
    (_name, input, _withEmail, withoutEmail) => {
      expect(plan(input, false)).toEqual(sorted(withoutEmail));
    },
  );
});

describe('[RN-37] avisar o paciente desmarcado', () => {
  // CA-4.5: "avisar paciente" desmarcado numa remarcação ou cancelamento pela dentista
  // → o paciente não recebe e-mail.
  it.each<[string, PlanInput]>([
    ['remarcação', { event: 'rescheduled', notifyPatient: false }],
    [
      'cancelamento pela dentista',
      { event: 'cancelled', reason: 'DENTIST', notifyPatient: false },
    ],
  ])('[CA-4.5] %s sem aviso não gera e-mail', (_name, input) => {
    expect(planNotifications(input, true)).toEqual([]);
  });
});

describe('[RN-61] destinatário de cada tipo', () => {
  it.each<[NotificationKind, boolean]>([
    ['request_received', false],
    ['dentist_new_request', true],
    ['confirmed', false],
    ['direct_booking', false],
    ['rejected', false],
    ['cancelled_timeout', false],
    ['cancelled_block', false],
    ['cancelled_dentist', false],
    ['patient_cancelled_confirmation', false],
    ['dentist_patient_cancelled', true],
    ['rescheduled', false],
    ['reminder', false],
  ])('%s é da dentista? %s', (kind, expected) => {
    expect(isDentistKind(kind)).toBe(expected);
  });
});
