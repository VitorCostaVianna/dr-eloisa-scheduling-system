import { normalizeBrPhone } from './phone';

describe('[RN-11] telefone brasileiro em E.164', () => {
  it('[CA-2.2] formatações diferentes do mesmo número normalizam igual', () => {
    expect(normalizeBrPhone('11988887777')).toBe('+5511988887777');
    expect(normalizeBrPhone('(11) 98888-7777')).toBe('+5511988887777');
    expect(normalizeBrPhone('11988887777')).toBe(
      normalizeBrPhone('(11) 98888-7777'),
    );
  });

  it.each([
    ['(11) 98888-7777', '+5511988887777'],
    ['11988887777', '+5511988887777'],
    ['+55 11 98888-7777', '+5511988887777'],
    ['+5511988887777', '+5511988887777'],
    ['11 98888 7777', '+5511988887777'],
    ['(31) 3222-1234', '+553132221234'],
  ])('válido: %s -> %s', (raw, expected) => {
    expect(normalizeBrPhone(raw)).toBe(expected);
  });

  it.each([
    ['1234'],
    ['+1 202 555 0100'],
    [''],
    ['(11) 9888'],
    ['(11) 8888-7777'], // celular antigo, sem o 9
    ['(11) 1234-5678'], // fixo não começa com 1
    ['11 08888 7777'],
    ['11 18888 7777'],
    ['Ligue 11988887777 obrigado'], // texto em volta não é telefone
    ['abc11988887777xyz'],
  ])('inválido: "%s" -> null', (raw) => {
    expect(normalizeBrPhone(raw)).toBeNull();
  });
});
