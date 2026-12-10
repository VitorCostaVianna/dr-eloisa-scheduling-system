// RN-64: assunto fixo por tipo, corpo em texto puro e HTML.
// `notes` (observação do paciente) não faz parte de EmailData e nunca vai em e-mail.
import { formatClinicDateTime } from '../../../common/time/clinic-time';
import { isDentistKind, type NotificationKind } from '../notification-kind';
import { html } from './html';

export interface EmailData {
  contactName: string;
  startAt: Date;
  procedureName: string | null;
  cancelUrl: string | null;
  panelUrl: string | null;
  rejectionMessage: string | null;
  suggestedStartAt: Date | null;
  clinic: { name: string; phone: string; address: string };
}

export interface RenderedEmail {
  subject: string;
  text: string;
  html: string;
}

interface Template {
  subject: string;
  body: (when: string, data: EmailData) => string[];
  /** Só nos e-mails de um horário que o paciente ainda pode cancelar. */
  cancellable?: true;
}

const TEMPLATES: Record<NotificationKind, Template> = {
  request_received: {
    subject: 'Recebemos seu pedido de consulta',
    body: (when) => [
      `Recebemos seu pedido de consulta para ${when}.`,
      'Ele ainda aguarda confirmação. Avisaremos você por e-mail.',
    ],
    cancellable: true,
  },
  confirmed: {
    subject: 'Sua consulta foi confirmada',
    body: (when) => [`Sua consulta foi confirmada para ${when}.`],
    cancellable: true,
  },
  direct_booking: {
    subject: 'Sua consulta foi marcada',
    body: (when) => [`Sua consulta foi marcada para ${when}.`],
    cancellable: true,
  },
  rescheduled: {
    subject: 'Sua consulta foi remarcada',
    body: (when) => [`Sua consulta foi remarcada. O novo horário é ${when}.`],
    cancellable: true,
  },
  reminder: {
    subject: 'Lembrete da sua consulta',
    body: (when) => [`Lembrete: sua consulta está marcada para ${when}.`],
    cancellable: true,
  },
  rejected: {
    subject: 'Sobre o seu pedido de consulta',
    body: (when, { rejectionMessage, suggestedStartAt }) => [
      `Não foi possível confirmar seu pedido de consulta para ${when}.`,
      ...(rejectionMessage ? [`Mensagem da clínica: ${rejectionMessage}`] : []),
      ...(suggestedStartAt
        ? [
            `Horário sugerido: ${formatClinicDateTime(suggestedStartAt)}. Esse horário não está reservado para você.`,
          ]
        : []),
      'Para marcar outro horário, entre em contato com a clínica.',
    ],
  },
  cancelled_timeout: {
    subject: 'Seu pedido de consulta foi cancelado',
    body: (when) => [
      `Seu pedido de consulta para ${when} não foi confirmado a tempo e foi cancelado.`,
      'Para marcar outro horário, ligue para a clínica.',
    ],
  },
  cancelled_block: {
    subject: 'Sua consulta foi cancelada',
    body: (when) => [
      `A clínica não poderá atender no horário da sua consulta (${when}), e ela foi cancelada.`,
      'Para marcar outro horário, ligue para a clínica.',
    ],
  },
  cancelled_dentist: {
    subject: 'Sua consulta foi cancelada',
    body: (when) => [
      `Sua consulta de ${when} foi cancelada pela clínica.`,
      'Para marcar outro horário, ligue para a clínica.',
    ],
  },
  patient_cancelled_confirmation: {
    subject: 'Cancelamento confirmado',
    body: (when) => [
      `Sua consulta de ${when} foi cancelada, como solicitado pelo link.`,
      'Se não foi você quem cancelou, ligue para a clínica.',
    ],
  },
  dentist_new_request: {
    subject: 'Novo pedido de consulta',
    body: (when) => [`Há um novo pedido de consulta para ${when}.`],
  },
  dentist_patient_cancelled: {
    subject: 'Um paciente cancelou a consulta',
    body: (when) => [
      `Um paciente cancelou a consulta de ${when}. O horário está livre.`,
    ],
  },
};

// O nome vem do formulário público: sem quebras de linha no corpo.
const oneLine = (value: string) => value.trim().replace(/\s+/g, ' ');

export function renderEmail(
  kind: NotificationKind,
  data: EmailData,
): RenderedEmail {
  const template = TEMPLATES[kind];
  const forDentist = isDentistKind(kind);
  const name = oneLine(data.contactName);
  const procedure = data.procedureName ?? 'sem procedimento';
  const body = template.body(formatClinicDateTime(data.startAt), data);

  const paragraphs = forDentist
    ? [...body, `Paciente: ${name}`, `Procedimento: ${procedure}`]
    : [
        `Olá, ${name.split(' ')[0]}!`,
        ...body,
        ...(data.procedureName ? [`Procedimento: ${data.procedureName}`] : []),
      ];

  // A dentista recebe o link do painel (exige login), nunca o token do paciente.
  const url = forDentist
    ? data.panelUrl
    : template.cancellable
      ? data.cancelUrl
      : null;
  const link = url
    ? {
        label: forDentist ? 'Abrir no painel' : 'Para cancelar, acesse',
        url,
      }
    : null;

  const { clinic } = data;
  const signature = forDentist
    ? []
    : [clinic.name, clinic.address, `Telefone: ${clinic.phone}`];

  const text = [
    ...paragraphs,
    ...(link ? [`${link.label}: ${link.url}`] : []),
    ...(signature.length ? [signature.join('\n')] : []),
  ].join('\n\n');

  const document = html`<!doctype html>
    <html lang="pt-BR">
      <head>
        <meta charset="utf-8" />
      </head>
      <body>
        ${paragraphs.map((p) => html`<p style="white-space: pre-line">${p}</p>`)}
        ${
          link
            ? html`<p>${link.label}: <a href="${link.url}">${link.url}</a></p>`
            : ''
        }
        ${signature.map((line) => html`<div>${line}</div>`)}
      </body>
    </html>`;

  return { subject: template.subject, text, html: document.value };
}
