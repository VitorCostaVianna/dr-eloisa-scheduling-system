// Textos do aviso de e-mail com falha: contrato com os testes.
export const OPS_TEXTS = {
  failedNotifications: (count: number) =>
    count === 1 ? '1 e-mail não pôde ser enviado.' : `${count} e-mails não puderam ser enviados.`,
} as const;
