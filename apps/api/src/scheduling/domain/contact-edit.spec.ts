import {
  normalizeEmail,
  normalizeName,
  normalizeNotes,
  patientDiffers,
  tokenEffect,
} from './contact-edit';

describe('[RN-38] efeito no token', () => {
  it('[CA-2.19] incluir e-mail onde não havia gera token', () => {
    expect(tokenEffect(null, 'maria@x.com')).toBe('GENERATE');
  });

  it('[CA-2.20] trocar o e-mail gera token novo', () => {
    expect(tokenEffect('a@x.com', 'b@x.com')).toBe('ROTATE');
  });

  it('[CA-2.20] remover o e-mail zera o token', () => {
    expect(tokenEffect('a@x.com', null)).toBe('CLEAR');
  });

  it('sem e-mail antes e depois: mantém', () => {
    expect(tokenEffect(null, null)).toBe('KEEP');
  });

  it('mesmo e-mail: mantém', () => {
    expect(tokenEffect('maria@x.com', 'maria@x.com')).toBe('KEEP');
  });

  it('normalizeEmail apara e põe em minúsculas', () => {
    expect(normalizeEmail(' Maria@X.com ')).toBe('maria@x.com');
  });

  it('normalizeEmail de vazio, só espaços, null ou undefined é null', () => {
    expect(normalizeEmail('')).toBeNull();
    expect(normalizeEmail('   ')).toBeNull();
    expect(normalizeEmail(null)).toBeNull();
    expect(normalizeEmail(undefined)).toBeNull();
  });
});

describe('[RN-11] normalização de nome e observação', () => {
  it('normalizeName apara as pontas', () => {
    expect(normalizeName('  Maria Souza  ')).toBe('Maria Souza');
  });

  it('normalizeNotes converte CRLF e CR isolado em LF (Decisão 3)', () => {
    expect(normalizeNotes('linha 1\r\nlinha 2\rlinha 3\nlinha 4')).toBe(
      'linha 1\nlinha 2\nlinha 3\nlinha 4',
    );
  });

  it('normalizeNotes apara; vazio vira null', () => {
    expect(normalizeNotes('  traz exames  ')).toBe('traz exames');
    expect(normalizeNotes('')).toBeNull();
    expect(normalizeNotes('   ')).toBeNull();
    expect(normalizeNotes(null)).toBeNull();
    expect(normalizeNotes(undefined)).toBeNull();
  });
});

describe('[RN-15] dados diferentes do cadastro', () => {
  it('acento, caixa e espaços internos não contam como diferença de nome', () => {
    expect(
      patientDiffers(
        { name: 'José  da Silva', email: null },
        { name: 'jose da silva', email: null },
      ),
    ).toEqual({ name: false, email: false });
  });

  it('nome com conteúdo diferente diverge', () => {
    expect(
      patientDiffers(
        { name: 'Maria Souza', email: null },
        { name: 'Maria S. Souza', email: null },
      ).name,
    ).toBe(true);
  });

  it('e-mail omitido no agendamento não é divergência', () => {
    expect(
      patientDiffers(
        { name: 'Maria', email: null },
        { name: 'Maria', email: 'a@x.com' },
      ).email,
    ).toBe(false);
  });

  it.each([[''], ['   ']])(
    'e-mail vazio ("%s") no agendamento equivale a omitido: não diverge',
    (email) => {
      expect(
        patientDiffers(
          { name: 'Maria', email },
          { name: 'Maria', email: 'a@x.com' },
        ).email,
      ).toBe(false);
    },
  );

  it('e-mail só difere na caixa: não diverge', () => {
    expect(
      patientDiffers(
        { name: 'Maria', email: 'A@X.com' },
        { name: 'Maria', email: 'a@x.com' },
      ).email,
    ).toBe(false);
  });

  it('e-mail diferente diverge', () => {
    expect(
      patientDiffers(
        { name: 'Maria', email: 'b@x.com' },
        { name: 'Maria', email: 'a@x.com' },
      ).email,
    ).toBe(true);
  });

  it('agendamento com e-mail e paciente sem e-mail diverge', () => {
    expect(
      patientDiffers(
        { name: 'Maria', email: 'a@x.com' },
        { name: 'Maria', email: null },
      ).email,
    ).toBe(true);
  });
});
