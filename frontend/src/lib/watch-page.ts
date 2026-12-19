/**
 * A minimal plain HTML answer for the watch links opened from an email. With
 * `form`, the page carries one button that POSTs back to the same address:
 * a GET never acts, so a mail scanner that follows links changes nothing.
 * No script.
 */
const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export function watchPage(status: number, sentence: string, form?: { action: string; button: string }): Response {
  const button = form
    ? `<form method="post" action="${esc(form.action)}"><button type="submit" style="font:inherit;padding:.5rem 1rem;background:#08519c;color:#fff;border:0;border-radius:2px;cursor:pointer">${esc(form.button)}</button></form>`
    : '';
  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="robots" content="noindex"><meta name="viewport" content="width=device-width,initial-scale=1"><title>AINPI watch</title></head><body style="font-family:system-ui,sans-serif;max-width:40rem;margin:4rem auto;padding:0 1rem;color:#171310;background:#faf8f5"><p>${esc(sentence)}</p>${button}<p><a href="https://ainpi.dev/">ainpi.dev</a></p></body></html>`;
  return new Response(html, {
    status,
    headers: { 'content-type': 'text/html; charset=utf-8', 'x-robots-tag': 'noindex', 'cache-control': 'no-store' },
  });
}

/** The same path with only the token, for the form action. */
export function selfAction(path: string, token: string): string {
  return `${path}?t=${encodeURIComponent(token)}`;
}
