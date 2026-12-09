import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { clinicLocalToIso } from '@/lib/clinic-time';
import { deadlineText } from './deadline-text';
import { PendingDeadline } from './pending-deadline';

// Camada W. CA-3.22 (texto do prazo) com `now` fixo. As frases são as da spec, literais.
// Decisão do orquestrador: horas inteiras para baixo; "menos de 1h" abaixo disso; em cima da
// hora mostra só a hora do início, no fuso da clínica.
const NOW = clinicLocalToIso('2026-11-08', '04:00');
const autoCancel = (date: string, time: string) =>
  ({ kind: 'AUTO_CANCEL', at: clinicLocalToIso(date, time) }) as const;

afterEach(cleanup);

describe('[RN-23] prazo do pedido na tela', () => {
  // CA-3.22: Dado o painel, então pedidos pendentes aparecem em destaque com contador no menu,
  // ordenados por início, cada um com o prazo ("cancela automaticamente em 5h" ou "pedido em
  // cima da hora — expira às 08:00").
  it.each([
    ['5h exatas', '2026-11-08', '09:00', '5h'],
    ['5h59 arredonda para baixo', '2026-11-08', '09:59', '5h'],
    ['1h exata', '2026-11-08', '05:00', '1h'],
    ['59 min', '2026-11-08', '04:59', 'menos de 1h'],
    ['1 min', '2026-11-08', '04:01', 'menos de 1h'],
    ['mais de um dia continua em horas', '2026-11-10', '05:30', '49h'],
  ])('[CA-3.22] cancelamento automático, %s', (_what, date, time, remaining) => {
    expect(deadlineText(autoCancel(date, time), NOW)).toBe(
      `cancela automaticamente em ${remaining}`,
    );
  });

  it.each(['08:00', '23:30', '00:15'])(
    '[CA-3.22] [RN-24] em cima da hora: "expira às %s" (hora da clínica)',
    (time) => {
      const deadline = { kind: 'EXPIRES', at: clinicLocalToIso('2026-11-09', time) } as const;
      expect(deadlineText(deadline, NOW)).toBe(`pedido em cima da hora — expira às ${time}`);
    },
  );

  it('[CA-3.22] PendingDeadline mostra o texto do prazo', () => {
    const { container } = render(
      <PendingDeadline deadline={autoCancel('2026-11-08', '09:00')} now={NOW} />,
    );
    expect(container).toHaveTextContent('cancela automaticamente em 5h');
  });
});
