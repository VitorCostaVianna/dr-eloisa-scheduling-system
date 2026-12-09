// Nomes acessíveis e textos fixos de /cancelar: contrato com os testes.
export const CANCELLATION_LABELS = {
  pageHeading: 'Seu agendamento',
  cancel: 'Cancelar agendamento',
  cancelling: 'Cancelando…',
  retry: 'Tentar de novo',
} as const;

export const CANCELLATION_TEXTS = {
  loading: 'Carregando seu agendamento…',
  timeZone: 'Horário de Brasília.',
  noProcedure: 'Sem procedimento',
  invalidLink: 'Link inválido. Confira se o endereço foi copiado por inteiro.',
  loadError: 'Não foi possível carregar seu agendamento.',
  cancelError: 'Não foi possível cancelar. Tente de novo.',
  tooManyRequests: 'Muitas tentativas em pouco tempo. Aguarde alguns minutos e tente de novo.',
} as const;

/** Uma frase por estado efetivo devolvido pelo `lookup` (RN-50, RN-54). */
export const CANCELLATION_STATE_MESSAGES = {
  pending: 'Seu pedido está aguardando aprovação.',
  confirmed: 'Sua consulta está confirmada.',
  /** Complementa pending/confirmed quando `canCancel` é falso. */
  alreadyStarted: 'O horário já começou; não é mais possível cancelar por este link.',
  completed: 'Esta consulta já foi realizada.',
  noShow: 'Esta consulta foi registrada como falta.',
  rejected: 'Este pedido foi recusado.',
  expired: 'Este pedido expirou sem resposta.',
  cancelledByPatient: 'Este agendamento foi cancelado por você.',
  /** `cancelReason` DENTIST ou BLOCK. */
  cancelledByClinic: 'Este agendamento foi cancelado pela clínica.',
  cancelledApprovalTimeout: 'Este pedido foi cancelado por não ter sido aprovado a tempo.',
  /** CANCELLED sem `cancelReason`. */
  cancelled: 'Este agendamento foi cancelado.',
} as const;
