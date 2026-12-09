import { html, SafeHtml } from './html';

describe('[RN-64] tag html escapa toda interpolação', () => {
  // CA-4.13: nome com <script> ou quebra de linha aparece escapado.
  it('[CA-4.13] escapa <, >, & e aspas', () => {
    const out = html`<p title="${`"'`}">${'<script>a&b</script>'}</p>`;

    expect(out).toBeInstanceOf(SafeHtml);
    expect(out.value).toContain('&lt;script&gt;a&amp;b&lt;/script&gt;');
    expect(out.value).toContain('&quot;');
    expect(out.value).not.toContain('<script');
    expect(out.value).not.toContain(`"'`);
    expect(out.value).toMatch(/^<p title="&quot;(&#39;|&#x27;|&apos;)">/);
  });

  it('[CA-4.13] SafeHtml interpolado não é escapado de novo', () => {
    const inner = html`<b>${'a<b'}</b>`;

    expect(html`<p>${inner}</p>`.value).toBe('<p><b>a&lt;b</b></p>');
  });
});
