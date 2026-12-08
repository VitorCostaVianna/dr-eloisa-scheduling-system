// Nomes acessíveis e textos fixos dos pedidos pendentes: contrato com os testes.
// `when` = `${formatClinicDate(localDateOf(startAt))}, ${formatTimeRange(startAt, endAt)}`.
export const PENDING_LABELS = {
  pageHeading: 'Pedidos pendentes',
  detailHeading: 'Pedido de horário',
  backToList: 'Voltar aos pedidos',
  navItem: 'Pedidos',
  navItemWithCount: (count: number) =>
    `Pedidos (${count} ${count === 1 ? 'pendente' : 'pendentes'})`,
  list: 'Pedidos pendentes',
  openRequest: (name: string, when: string) => `Abrir pedido de ${name}, ${when}`,
  selectRequest: (name: string, when: string) => `Selecionar pedido de ${name}, ${when}`,
  rejectSelected: 'Recusar selecionados',

  // Botões no detalhe (agenda e /dashboard/pedidos/[id]).
  approve: 'Aprovar',
  reject: 'Recusar',

  approveDialog: 'Aprovar pedido',
  procedure: 'Procedimento',
  duration: 'Duração (minutos)',
  confirmApprove: 'Confirmar aprovação',

  rejectDialog: 'Recusar pedido',
  rejectionMessage: 'Justificativa (opcional)',
  suggestedDate: 'Data sugerida (opcional)',
  suggestedTime: 'Hora sugerida (opcional)',
  confirmReject: 'Confirmar recusa',

  batchDialog: (count: number) =>
    count === 1 ? 'Recusar 1 pedido?' : `Recusar ${count} pedidos?`,
  confirmBatch: 'Sim, recusar',

  updatePatient: 'Atualizar cadastro',
  back: 'Voltar',
} as const;

export const PENDING_TEXTS = {
  empty: 'Nenhum pedido pendente.',
  noProcedure: 'Sem procedimento',
  autoCancel: (remaining: string) => `cancela automaticamente em ${remaining}`,
  lessThanOneHour: 'menos de 1h',
  expires: (time: string) => `pedido em cima da hora — expira às ${time}`,
  suggestionNotReserved:
    'O horário sugerido não é reservado: continua livre para qualquer pessoa.',
  incompleteSuggestion: 'Informe a data e a hora da sugestão, ou deixe as duas em branco.',
  batchDescription: 'Os pedidos são recusados sem justificativa nem sugestão de horário.',
  tooManySelected: (max: number) => `Selecione no máximo ${max} pedidos por vez.`,
  batchRejected: (count: number) =>
    count === 1 ? '1 pedido recusado.' : `${count} pedidos recusados.`,
  batchSkipped: (count: number) =>
    count === 1 ? '1 pedido não pôde ser recusado.' : `${count} pedidos não puderam ser recusados.`,
  patientRecord: (name: string, email: string | null) =>
    `Cadastro: ${name}, ${email ?? 'sem e-mail'}`,
} as const;
