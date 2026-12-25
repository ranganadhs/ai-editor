/** Turns what a person types in the address bar into a loadable URL (localhost and IPs default to http). */
export function normalizeUrl(input: string): string {
  const s = input.trim();
  if (!s) return '';
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s) || /^(about|file|data|blob|chrome):/i.test(s)) return s;
  const host = s.split(/[/?#]/)[0].replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
  const local = host === 'localhost' || host.endsWith('.localhost') || host === '::1' || /^\d{1,3}(\.\d{1,3}){3}$/.test(host);
  return `${local ? 'http' : 'https'}://${s}`;
}
