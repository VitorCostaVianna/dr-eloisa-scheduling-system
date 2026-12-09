// Nomes acessíveis e textos fixos da tela: contrato com os testes. As mensagens de erro da API
// vêm de `lib/api-errors` (readApiError).
export const BOOKING_LABELS = {
  procedureGroup: 'Procedimento',
  noProcedure: 'Sem procedimento',
  daysGroup: 'Dias com horário',
  timesGroup: 'Horários',
  name: 'Nome',
  phone: 'Telefone',
  email: 'E-mail',
  notes: 'Observação (opcional)',
  privacyLink: 'Aviso de privacidade',
  submit: 'Enviar pedido',
  submitting: 'Enviando…',
  retryLoad: 'Tentar de novo',
  successHeading: 'Pedido enviado',
  cancelLink: 'Link para cancelar o pedido',
} as const;

export const BOOKING_TEXTS = {
  healthNotice: 'Não informe dados de saúde detalhados; isso será conversado na consulta.',
  loadingTimes: 'Carregando horários…',
  noTimes: 'Nenhum horário disponível nos próximos dias.',
  awaitingApproval: 'Seu pedido está aguardando aprovação.',
  captchaPending: 'Aguarde a verificação anti-robô terminar e envie de novo.',
  tooManyRequests: 'Muitas tentativas em pouco tempo. Aguarde alguns minutos e envie de novo.',
} as const;

export const BOOKING_FIELD_MESSAGES = {
  name: 'Informe seu nome (2 a 100 caracteres).',
  phone: 'Informe seu telefone com DDD.',
  email: 'Informe um e-mail válido.',
  notes: 'A observação pode ter até 500 caracteres.',
} as const;

export type BookingField = keyof typeof BOOKING_FIELD_MESSAGES;
/** Na ordem da tela: o primeiro com erro recebe o foco. */
export const BOOKING_FIELDS: readonly BookingField[] = ['name', 'phone', 'email', 'notes'];
