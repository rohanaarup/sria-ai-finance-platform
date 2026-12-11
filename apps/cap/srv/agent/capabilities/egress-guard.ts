/**
 * G2-17 egress guard for the research tool (T17-04). Pure checks plus a guarded GET.
 * Fetched pages are UNTRUSTED text. Allowlist by domain, https only, no private/internal addresses, redirects revalidated,
 * size and time limits, and no tenant data in the query. Only GET exists here; nothing is ever written to a remote system.
 */
import { lookup } from 'node:dns/promises';
import { neutralizeUserText } from '../../ai/goal/injection-guard.ts';

export class EgressError extends Error {
  readonly code: 'NOT_ALLOWLISTED' | 'BAD_URL' | 'PRIVATE_ADDRESS' | 'TOO_MANY_REDIRECTS' | 'TOO_LARGE' | 'TIMEOUT' | 'BAD_STATUS' | 'QUERY_REJECTED' | 'EMPTY_ALLOWLIST';
  constructor(code: EgressError['code'], message: string) { super(message); this.name = 'EgressError'; this.code = code; }
}

export function isPrivateIPv4(h: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
}
export function isPrivateAddress(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal') || h.endsWith('.lan') || !h.includes('.') && !h.includes(':')) return true;
  if (isPrivateIPv4(h)) return true;
  if (h.includes(':')) {
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(h);
    if (mapped) return isPrivateIPv4(mapped[1]);
    return h === '::' || h === '::1' || /^f[cd]/.test(h) || /^fe[89ab]/.test(h) || /^::ffff:/.test(h);
  }
  return false;
}

/** Validates one URL against the allowlist. Returns the parsed URL or throws. */
export function checkUrl(raw: string, allowlist: readonly string[]): URL {
  if (allowlist.length === 0) throw new EgressError('EMPTY_ALLOWLIST', 'No research domains are allowlisted.');
  let u: URL;
  try { u = new URL(raw); } catch { throw new EgressError('BAD_URL', 'Not a valid URL.'); }
  if (u.protocol !== 'https:') throw new EgressError('BAD_URL', 'Only https URLs are allowed.');
  if (u.username || u.password) throw new EgressError('BAD_URL', 'URLs with credentials are refused.');
  if (u.port && u.port !== '443') throw new EgressError('BAD_URL', 'Only the default https port is allowed.');
  const host = u.hostname.toLowerCase();
  if (isPrivateAddress(host)) throw new EgressError('PRIVATE_ADDRESS', 'Private or internal addresses are refused.');
  const ok = allowlist.some((d) => { const dom = d.toLowerCase().replace(/^\./, ''); return host === dom || host.endsWith(`.${dom}`); });
  if (!ok) throw new EgressError('NOT_ALLOWLISTED', `Domain "${host}" is not on the research allowlist.`);
  return u;
}

/** The query that leaves the system must carry no tenant data: forbidden terms, e-mail addresses, long digit runs. */
export function sanitizeResearchQuery(query: string, forbiddenTerms: readonly string[]): string {
  const q = query.trim();
  if (q.length < 3 || q.length > 300) throw new EgressError('QUERY_REJECTED', 'Query must be 3 to 300 characters.');
  const low = q.toLowerCase();
  if (forbiddenTerms.some((t) => t.length >= 2 && low.includes(t.toLowerCase()))) throw new EgressError('QUERY_REJECTED', 'Query contains tenant data.');
  if (/[^\s@]+@[^\s@]+\.[a-z]{2,}/i.test(q) || /\d{6,}/.test(q.replace(/[\s,.]/g, ''))) throw new EgressError('QUERY_REJECTED', 'Query contains personal or account-like data.');
  return q;
}

export interface FetchedPage { finalUrl: string; status: number; contentType: string; text: string; truncated: boolean; redirects: number }
export interface GuardedFetchOptions {
  allowlist: readonly string[]; maxBytes?: number; timeoutMs?: number; maxRedirects?: number;
  fetchImpl?: typeof fetch;
  /** resolves a host to IP addresses so a public name pointing at a private address is caught; injectable for tests */
  resolve?: (host: string) => Promise<string[]>;
}
const defaultResolve = async (host: string) => (await lookup(host, { all: true })).map((r) => r.address);

export async function guardedFetch(rawUrl: string, o: GuardedFetchOptions): Promise<FetchedPage> {
  const maxBytes = o.maxBytes ?? 200_000, maxRedirects = o.maxRedirects ?? 3, timeoutMs = o.timeoutMs ?? 8000;
  const f = o.fetchImpl ?? fetch, resolve = o.resolve ?? defaultResolve;
  let url = checkUrl(rawUrl, o.allowlist).toString();
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const u = checkUrl(url, o.allowlist); // every hop revalidated
    for (const ip of await resolve(u.hostname)) if (isPrivateAddress(ip)) throw new EgressError('PRIVATE_ADDRESS', 'Host resolves to a private address.');
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    let res: Response;
    try { res = await f(url, { method: 'GET', redirect: 'manual', signal: ctl.signal, headers: { accept: 'text/html,text/plain,application/json' } }); }
    catch (e) { clearTimeout(timer); if (ctl.signal.aborted) throw new EgressError('TIMEOUT', 'Fetch timed out.'); throw e; }
    if (res.status >= 300 && res.status < 400) {
      clearTimeout(timer);
      const loc = res.headers.get('location');
      if (!loc) throw new EgressError('BAD_STATUS', 'Redirect without a location.');
      url = new URL(loc, url).toString();
      continue;
    }
    try {
      if (res.status < 200 || res.status >= 300) throw new EgressError('BAD_STATUS', `Remote answered ${res.status}.`);
      const declared = Number(res.headers.get('content-length') ?? 0);
      if (declared > maxBytes * 5) throw new EgressError('TOO_LARGE', 'Response is too large.');
      const buf = new Uint8Array(await res.arrayBuffer());
      const truncated = buf.byteLength > maxBytes;
      const text = neutralizeUserText(new TextDecoder().decode(truncated ? buf.slice(0, maxBytes) : buf));
      return { finalUrl: url, status: res.status, contentType: res.headers.get('content-type') ?? '', text, truncated, redirects: hop };
    } finally { clearTimeout(timer); }
  }
  throw new EgressError('TOO_MANY_REDIRECTS', 'Too many redirects.');
}
