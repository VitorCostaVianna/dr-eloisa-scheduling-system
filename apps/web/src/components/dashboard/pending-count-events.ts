// O layout do painel não roda de novo na navegação no cliente: quem decide um pedido avisa o
// menu por aqui, e ele relê a contagem.
export const PENDING_COUNT_CHANGED = 'pending-count-changed';

export function notifyPendingCountChanged(): void {
  window.dispatchEvent(new Event(PENDING_COUNT_CHANGED));
}
