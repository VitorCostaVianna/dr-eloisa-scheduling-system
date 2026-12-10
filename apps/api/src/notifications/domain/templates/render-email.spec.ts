import { clinicInstant } from '../../../../test/support/clock';
import type { NotificationKind } from '../notification-kind';
import { renderEmail, type EmailData } from './render-email';

// Record força a lista a acompanhar o tipo: kind novo sem entrada não compila.
const KIND_SET: Record<NotificationKind, 'patient' | 'dentist'> = {
  request_received: 'patient',
  dentist_new_request: 'dentist',
  confirmed: 'patient',
  direct_booking: 'patient',
  rejected: 'patient',
  cancelled_timeout: 'patient',
  cancelled_block: 'patient',
  cancelled_dentist: 'patient',
  patient_cancelled_confirmation: 'patient',
  dentist_patient_cancelled: 'dentist',
  rescheduled: 'patient',
  reminder: 'patient',
};
const ALL = Object.keys(KIND_SET) as NotificationKind[];
const PATIENT = ALL.filter((k) => KIND_SET[k] === 'patient');
const DENTIST = ALL.filter((k) => KIND_SET[k] === 'dentist');

const CANCEL_URL = 'https://agenda.example.com/cancelar/tok123';
const PANEL_URL = 'https://agenda.example.com/painel/pedidos/abc';
const WHEN = 'segunda-feira, 9 de novembro, 08:00';

function data(
  kind: NotificationKind,
  over: Partial<EmailData> = {},
): EmailData {
  const dentist = KIND_SET[kind] === 'dentist';
  return {
    contactName: 'Maria Aparecida Souza',
    startAt: clinicInstant('2026-11-09 08:00'),
    procedureName: 'Limpeza',
    cancelUrl: dentist ? null : CANCEL_URL,
    panelUrl: dentist ? PANEL_URL : null,
    rejectionMessage: null,
    suggestedStartAt: null,
    clinic: {
      name: 'Consultório Dra. Eloísa',
      phone: '(31) 3333-4444',
      address: 'Rua das Flores, 100, Belo Horizonte',
    },
    ...over,
  };
}

const render = (kind: NotificationKind, over: Partial<EmailData> = {}) =>
  renderEmail(kind, data(kind, over));

// Ideia fixada pela spec, redação livre: o horário sugerido não está reservado.
const NOT_RESERVED = /n[ãa]o[^.!?]{0,60}reserv|sem reserva/i;

describe('[RN-64] conteúdo mínimo dos e-mails', () => {
  // CA-4.15: cada e-mail tem versão texto puro e horários no fuso da clínica
  // ("segunda-feira, 9 de novembro, 08:00"). Remetente e Reply-To são do adaptador (T2).
  it.each(ALL)('[CA-4.15] %s: texto puro, HTML e data por extenso', (kind) => {
    const email = render(kind);

    expect(email.subject.trim()).not.toBe('');
    expect(email.text).toContain(WHEN);
    expect(email.html).toContain(WHEN);
    expect(email.text).not.toMatch(/<\/?[a-z][^>]*>/i);
    expect(email.html).toMatch(/<[a-z]/i);
    for (const part of [email.subject, email.text, email.html]) {
      expect(part).not.toMatch(/\b(null|undefined)\b|\[object |Invalid/);
    }
  });

  it.each(ALL)('%s: HTML declara utf-8', (kind) => {
    expect(render(kind).html).toMatch(/<meta charset="utf-8"\s*\/?>/i);
  });

  it.each(ALL)('[CA-4.15] %s: 23:30 não muda de dia', (kind) => {
    const email = render(kind, {
      startAt: clinicInstant('2026-11-09 23:30'),
    });

    expect(email.text).toContain('segunda-feira, 9 de novembro, 23:30');
  });

  it.each(PATIENT)('%s: paciente é chamado só pelo primeiro nome', (kind) => {
    const email = render(kind);

    for (const body of [email.text, email.html]) {
      expect(body).toContain('Maria');
      expect(body).not.toContain('Aparecida');
      expect(body).not.toContain('Souza');
    }
  });

  it.each<NotificationKind>([
    'request_received',
    'confirmed',
    'direct_booking',
    'rescheduled',
  ])('%s: traz o link de cancelamento e o procedimento', (kind) => {
    const email = render(kind);

    for (const body of [email.text, email.html]) {
      expect(body).toContain(CANCEL_URL);
      expect(body).toContain('Limpeza');
    }
  });

  it('confirmed: traz o endereço da clínica', () => {
    const email = render('confirmed');

    expect(email.text).toContain('Rua das Flores, 100');
    expect(email.html).toContain('Rua das Flores, 100');
  });

  it.each<NotificationKind>([
    'rejected',
    'cancelled_timeout',
    'cancelled_block',
  ])('%s: traz o telefone da clínica', (kind) => {
    const email = render(kind);

    expect(email.text).toContain('(31) 3333-4444');
    expect(email.html).toContain('(31) 3333-4444');
  });
});

describe('[RN-61] e-mails para a dentista', () => {
  it.each(DENTIST)('%s: nome completo e link do painel, sem token', (kind) => {
    // Mesmo que o chamador passe cancelUrl, o token não vai para a dentista.
    const email = render(kind, { cancelUrl: CANCEL_URL });

    for (const body of [email.text, email.html]) {
      expect(body).toContain('Maria Aparecida Souza');
      expect(body).toContain(PANEL_URL);
      expect(body).not.toContain('tok123');
    }
  });

  it('dentist_new_request: mostra o procedimento', () => {
    expect(render('dentist_new_request').text).toContain('Limpeza');
  });

  it('dentist_new_request: sem procedimento escreve "sem procedimento"', () => {
    const email = render('dentist_new_request', { procedureName: null });

    expect(email.text).toMatch(/sem procedimento/i);
    expect(email.html).toMatch(/sem procedimento/i);
  });
});

describe('[RN-64] assunto fixo e conteúdo do paciente escapado', () => {
  const HOSTILE = [
    ['<script>', '<script>alert("x")</script>'],
    ['aspas', 'Ana"><img src=x onerror=alert(1)>'],
    ['quebra de linha', 'Ana\r\nBcc: invasor@example.com'],
    ['muito longo', 'Z'.repeat(5000)],
  ];

  // CA-4.13: nome com <script> ou quebra de linha → texto escapado, assunto fixo e
  // nenhum cabeçalho com dado do paciente.
  describe.each(HOSTILE)('nome hostil: %s', (_label, contactName) => {
    it.each(ALL)('[CA-4.13] %s: assunto fixo e HTML sem injeção', (kind) => {
      const email = render(kind, { contactName });

      expect(email.subject).toBe(render(kind).subject);
      expect(email.subject).not.toMatch(/[\r\n]/);
      expect(email.html).not.toMatch(/<script|<img src=x/i);
      expect(email.html).not.toContain('"><img');
    });
  });

  it.each(ALL)('[CA-4.13] %s: o <script> aparece escapado', (kind) => {
    const email = render(kind, {
      contactName: '<script>alert("x")</script>',
    });

    expect(email.html).toContain('&lt;script&gt;');
  });

  it.each(ALL)('%s: assunto não depende de nenhum dado', (kind) => {
    const other = render(kind, {
      contactName: 'Joaquim Pereira',
      startAt: clinicInstant('2027-03-15 16:30'),
      procedureName: 'Clareamento',
      rejectionMessage: 'Estarei fora',
      suggestedStartAt: clinicInstant('2027-03-16 10:00'),
    });

    expect(other.subject).toBe(render(kind).subject);
  });

  it.each(ALL)('%s: a observação do paciente nunca aparece', (kind) => {
    // `notes` não faz parte de EmailData; um snapshot inteiro espalhado não pode vazar.
    const email = renderEmail(kind, {
      ...data(kind),
      notes: 'OBSERVACAO-SECRETA',
    } as EmailData);

    expect(JSON.stringify(email)).not.toContain('OBSERVACAO-SECRETA');
  });
});

describe('[RN-21] e-mail de recusa', () => {
  const message = 'Estarei num curso <b>"o dia todo"</b>';
  const suggested = clinicInstant('2026-11-11 14:00');
  const SUGGESTED_TEXT = 'quarta-feira, 11 de novembro, 14:00';

  // CA-4.19: recusa com justificativa e sugestão → texto escapado, horário sugerido no
  // fuso da clínica e a frase de que ele não está reservado.
  it('[CA-4.19] justificativa escapada, horário sugerido e aviso de não reservado', () => {
    const email = render('rejected', {
      rejectionMessage: message,
      suggestedStartAt: suggested,
    });

    expect(email.text).toContain('Estarei num curso');
    expect(email.html).toContain('Estarei num curso &lt;b&gt;');
    expect(email.html).not.toContain('<b>"o dia todo"');
    expect(email.text).toContain(SUGGESTED_TEXT);
    expect(email.html).toContain(SUGGESTED_TEXT);
    expect(email.text).toMatch(NOT_RESERVED);
    expect(email.html).toMatch(NOT_RESERVED);
  });

  // CA-4.19: sem justificativa nem sugestão → texto padrão.
  it('[CA-4.19] sem justificativa nem sugestão: texto padrão', () => {
    const email = render('rejected');

    expect(email.text).toContain(WHEN);
    expect(email.text).toContain('(31) 3333-4444');
    expect(email.text).not.toContain(SUGGESTED_TEXT);
    expect(email.text).not.toMatch(NOT_RESERVED);
    expect(email.html).not.toMatch(NOT_RESERVED);
    expect(email.text).not.toMatch(/\b(null|undefined)\b/);
  });

  it('[CA-4.19] só justificativa: sem menção a horário sugerido', () => {
    const email = render('rejected', { rejectionMessage: 'Estarei num curso' });

    expect(email.text).toContain('Estarei num curso');
    expect(email.text).not.toMatch(NOT_RESERVED);
  });

  it('[CA-4.19] só sugestão: horário e aviso de não reservado', () => {
    const email = render('rejected', { suggestedStartAt: suggested });

    expect(email.text).toContain(SUGGESTED_TEXT);
    expect(email.text).toMatch(NOT_RESERVED);
  });

  // CA-4.19: "A observação do paciente nunca aparece."
  it('[CA-4.19] a observação do paciente nunca aparece', () => {
    const email = renderEmail('rejected', {
      ...data('rejected', { rejectionMessage: 'Estarei num curso' }),
      notes: 'OBSERVACAO-SECRETA',
    } as EmailData);

    expect(JSON.stringify(email)).not.toContain('OBSERVACAO-SECRETA');
  });
});
