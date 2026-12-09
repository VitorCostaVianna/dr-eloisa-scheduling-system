// Tag `html`: escapa toda interpolação (CA-4.13).

/** Trecho já escapado; interpolado em outro `html` não é escapado de novo. */
export class SafeHtml {
  constructor(readonly value: string) {}
}

export type HtmlValue = string | number | SafeHtml | SafeHtml[];

const ENTITIES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

function render(value: HtmlValue): string {
  if (value instanceof SafeHtml) return value.value;
  if (Array.isArray(value)) return value.map(render).join('');
  return String(value).replace(/[&<>"']/g, (char) => ENTITIES[char]);
}

export function html(
  strings: TemplateStringsArray,
  ...values: HtmlValue[]
): SafeHtml {
  return new SafeHtml(
    strings.reduce((out, part, i) => out + render(values[i - 1]) + part),
  );
}
