import { affectedByBlock, validateKeepIds } from './block-impact';
import { clinicInstant } from '../../../test/support/clock';

function occ(
  id: string,
  status: string,
  start: string,
  end: string,
  createdAt = '2026-11-01 10:00',
) {
  return {
    id,
    status,
    createdAt: clinicInstant(createdAt),
    start: clinicInstant(start),
    end: clinicInstant(end),
  };
}

describe('[RN-43] agendamentos afetados por bloqueio', () => {
  const tuesdayBlock = {
    start: clinicInstant('2026-11-10 13:30'),
    end: clinicInstant('2026-11-10 16:30'),
  };

  it('[CA-2.11] lista PENDING/CONFIRMED futuros que intersectam, por início', () => {
    const now = clinicInstant('2026-11-09 08:00');
    const occupants = [
      occ('C', 'CONFIRMED', '2026-11-10 16:00', '2026-11-10 16:30'),
      occ('X-cancelado', 'CANCELLED', '2026-11-10 15:00', '2026-11-10 15:30'),
      occ('A', 'CONFIRMED', '2026-11-10 13:30', '2026-11-10 14:00'),
      occ('X-encosta', 'CONFIRMED', '2026-11-10 16:30', '2026-11-10 17:00'),
      occ('B', 'PENDING', '2026-11-10 14:30', '2026-11-10 15:00'),
    ];
    expect(affectedByBlock(tuesdayBlock, occupants, now)).toEqual([
      'A',
      'B',
      'C',
    ]);
  });

  it('[CA-2.17] em andamento fica de fora; só o que ainda não começou entra', () => {
    const now = clinicInstant('2026-11-10 14:10');
    const occupants = [
      occ('andamento', 'CONFIRMED', '2026-11-10 14:00', '2026-11-10 15:00'),
      occ('futuro', 'CONFIRMED', '2026-11-10 15:00', '2026-11-10 15:30'),
    ];
    expect(affectedByBlock(tuesdayBlock, occupants, now)).toEqual(['futuro']);
  });

  it('começa exatamente agora (start == now): fora, pois exige start > now', () => {
    const now = clinicInstant('2026-11-10 15:00');
    expect(
      affectedByBlock(
        tuesdayBlock,
        [occ('agora', 'CONFIRMED', '2026-11-10 15:00', '2026-11-10 15:30')],
        now,
      ),
    ).toEqual([]);
  });

  it('bloqueio que cruza a meia-noite: em andamento 23:30–00:30 fica de fora, o de 00:30 entra', () => {
    const now = clinicInstant('2026-11-09 23:40');
    const block = {
      start: clinicInstant('2026-11-09 23:00'),
      end: clinicInstant('2026-11-10 02:00'),
    };
    const occupants = [
      occ('andamento', 'CONFIRMED', '2026-11-09 23:30', '2026-11-10 00:30'),
      occ('depois', 'CONFIRMED', '2026-11-10 00:30', '2026-11-10 01:00'),
    ];
    expect(affectedByBlock(block, occupants, now)).toEqual(['depois']);
  });

  // CA-3.34: PENDING criado com mais de 24h, "agora" >= startAt − 24h e job sem rodar:
  // a prévia do bloqueio não o lista.
  it('[CA-3.34] PENDING antecipado com prazo vencido fica de fora; o CONFIRMED no mesmo horário relativo entra', () => {
    const now = clinicInstant('2026-11-09 14:30');
    const occupants = [
      occ('vencido', 'PENDING', '2026-11-10 14:30', '2026-11-10 15:00'),
      occ('confirmado', 'CONFIRMED', '2026-11-10 14:00', '2026-11-10 14:30'),
    ];
    expect(affectedByBlock(tuesdayBlock, occupants, now)).toEqual([
      'confirmado',
    ]);
  });

  it('[CA-3.34] um minuto antes do prazo o PENDING ainda é listado', () => {
    const now = clinicInstant('2026-11-09 14:29');
    expect(
      affectedByBlock(
        tuesdayBlock,
        [occ('aberto', 'PENDING', '2026-11-10 14:30', '2026-11-10 15:00')],
        now,
      ),
    ).toEqual(['aberto']);
  });

  it('PENDING em cima da hora, ainda não iniciado, continua listado', () => {
    const now = clinicInstant('2026-11-10 10:00');
    expect(
      affectedByBlock(
        tuesdayBlock,
        [
          occ(
            'em-cima',
            'PENDING',
            '2026-11-10 14:30',
            '2026-11-10 15:00',
            '2026-11-10 09:00',
          ),
        ],
        now,
      ),
    ).toEqual(['em-cima']);
  });

  it('sem ocupantes: lista vazia', () => {
    expect(
      affectedByBlock(tuesdayBlock, [], clinicInstant('2026-11-09 08:00')),
    ).toEqual([]);
  });

  it('[CA-2.12] prévia mudou (alguém a mais ou a menos): STALE', () => {
    expect(validateKeepIds(['A', 'B', 'C'], ['A', 'B'], [])).toBe('STALE');
    expect(validateKeepIds(['A'], ['A', 'B'], [])).toBe('STALE');
  });

  it('[CA-2.12] mesmo tamanho, conteúdo diferente: STALE', () => {
    expect(validateKeepIds(['B', 'C'], ['A', 'B'], [])).toBe('STALE');
  });

  it('ocupante que começa antes do bloqueio e entra nele é afetado; o que só encosta na borda esquerda não', () => {
    const now = clinicInstant('2026-11-09 08:00');
    expect(
      affectedByBlock(
        tuesdayBlock,
        [occ('entra', 'CONFIRMED', '2026-11-10 13:00', '2026-11-10 14:00')],
        now,
      ),
    ).toEqual(['entra']);
    expect(
      affectedByBlock(
        tuesdayBlock,
        [occ('encosta', 'CONFIRMED', '2026-11-10 13:00', '2026-11-10 13:30')],
        now,
      ),
    ).toEqual([]);
  });

  it.each(['COMPLETED', 'NO_SHOW', 'REJECTED', 'EXPIRED'])(
    'ocupante futuro %s dentro do bloqueio fica de fora',
    (status) => {
      const now = clinicInstant('2026-11-09 08:00');
      expect(
        affectedByBlock(
          tuesdayBlock,
          [occ('x', status, '2026-11-10 14:00', '2026-11-10 14:30')],
          now,
        ),
      ).toEqual([]);
    },
  );

  it('[CA-2.12] keep fora do que foi enviado: KEEP_NOT_SUBSET', () => {
    expect(validateKeepIds(['A', 'B'], ['A', 'B'], ['X'])).toBe(
      'KEEP_NOT_SUBSET',
    );
  });

  it('[CA-2.12] comparação é de conjunto: ordem e repetição não importam', () => {
    expect(validateKeepIds(['A', 'B'], ['B', 'A', 'A'], ['B', 'B'])).toBe('OK');
  });

  it('keep malformado vence o STALE (1º keep, 2º conjunto)', () => {
    expect(validateKeepIds(['A', 'B', 'C'], ['A', 'B'], ['X'])).toBe(
      'KEEP_NOT_SUBSET',
    );
  });

  it('conjunto vazio com prévia vazia e sem keep: OK', () => {
    expect(validateKeepIds([], [], [])).toBe('OK');
  });
});
