/**
 * Token source for the Fabric adapter (G2-12): OAuth 2.0 client-credentials against Microsoft Entra.
 *
 * Security properties (each has a test):
 *  - The client SECRET is read from a SecretSource at the moment a token is needed and is never stored
 *    in this object, in configuration, in logs, in errors or in audit rows.
 *  - The access token is cached in memory only until shortly before it expires.
 *  - Error messages are written here; the response body from the identity provider is never copied.
 *  - The only host contacted is the fixed login host below (egress allowlist by construction).
 *  - Serialising or inspecting the object reveals nothing (toJSON / inspect are redacted).
 *
 * Today the secret comes from the process environment (FABRIC_CRED__<ALIAS>), which is acceptable for a
 * developer machine. G2-15 replaces the SecretSource with a managed secret store; nothing else changes.
 */
import { inspect } from 'node:util';
import { AdapterError } from '../adapter-contract.ts';

export const LOGIN_HOST = 'login.microsoftonline.com';

export interface SecretSource { get(ref: string): Promise<string | undefined> | string | undefined }

/** Reads FABRIC_CRED__<ALIAS> where ALIAS is the credential alias upper-cased with non-alphanumerics → "_". */
export class EnvSecretSource implements SecretSource {
  private readonly env: Record<string, string | undefined>;
  constructor(env: Record<string, string | undefined> = process.env) { this.env = env; }
  static variableName(ref: string): string { return `FABRIC_CRED__${ref.toUpperCase().replace(/[^A-Z0-9]/g, '_')}`; }
  get(ref: string): string | undefined {
    const v = this.env[EnvSecretSource.variableName(ref)];
    return v === undefined || v === '' ? undefined : v;
  }
  toJSON() { return '[env secret source]'; }
  [inspect.custom]() { return '[env secret source]'; }
}

export interface TokenSource { getToken(signal?: AbortSignal): Promise<string> }

export interface ClientCredentialsOptions {
  tenantId: string;
  clientId: string;
  /** Alias of the secret in the SecretSource. */
  credentialRef: string;
  scope: string;
  secrets: SecretSource;
  fetchImpl?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
  /** Seconds before expiry at which a cached token is no longer used. */
  skewSeconds?: number;
}

export class ClientCredentialsTokenSource implements TokenSource {
  private readonly o: ClientCredentialsOptions;
  private cached: { token: string; expiresAt: number } | null = null;
  private inflight: Promise<string> | null = null;

  constructor(options: ClientCredentialsOptions) { this.o = options; }

  async getToken(signal?: AbortSignal): Promise<string> {
    const now = (this.o.now ?? Date.now)();
    if (this.cached && now < this.cached.expiresAt) return this.cached.token;
    this.inflight ??= this.refresh(signal).finally(() => { this.inflight = null; });
    return this.inflight;
  }

  private async refresh(signal?: AbortSignal): Promise<string> {
    const secret = await this.o.secrets.get(this.o.credentialRef);
    if (!secret) throw new AdapterError('AUTH', `No credential is available for the alias "${this.o.credentialRef}". Provide it through the secret source (see the runbook); it is never read from the repository.`);
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), this.o.timeoutMs ?? 8000);
    const sig = signal ? AbortSignal.any([signal, ctl.signal]) : ctl.signal;
    try {
      const body = new URLSearchParams({ grant_type: 'client_credentials', client_id: this.o.clientId, client_secret: secret, scope: this.o.scope });
      const res = await (this.o.fetchImpl ?? fetch)(`https://${LOGIN_HOST}/${encodeURIComponent(this.o.tenantId)}/oauth2/v2.0/token`, {
        method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body, signal: sig
      });
      if (res.status === 429) throw new AdapterError('THROTTLED', 'The identity provider is throttling token requests.');
      if (res.status === 400 || res.status === 401 || res.status === 403) throw new AdapterError('AUTH', 'The identity provider rejected the application credentials (check the application id, tenant id, secret value and expiry).');
      if (res.status >= 500) throw new AdapterError('UNAVAILABLE', 'The identity provider is temporarily unavailable.');
      if (res.status < 200 || res.status >= 300) throw new AdapterError('SOURCE_ERROR', 'Unexpected response from the identity provider.');
      let json: { access_token?: unknown; expires_in?: unknown };
      try { json = await res.json() as typeof json; } catch { throw new AdapterError('MALFORMED', 'The identity provider returned an unreadable response.'); }
      if (typeof json.access_token !== 'string' || !json.access_token) throw new AdapterError('MALFORMED', 'The identity provider response contained no access token.');
      const ttl = typeof json.expires_in === 'number' && json.expires_in > 0 ? json.expires_in : 300;
      const skew = this.o.skewSeconds ?? 60;
      this.cached = { token: json.access_token, expiresAt: (this.o.now ?? Date.now)() + Math.max(0, ttl - skew) * 1000 };
      return json.access_token;
    } catch (e) {
      if (e instanceof AdapterError) throw e;
      if (signal?.aborted) throw new AdapterError('ABORTED', 'The request was cancelled.');
      if (ctl.signal.aborted) throw new AdapterError('TIMEOUT', 'The identity provider did not answer in time.');
      throw new AdapterError('UNAVAILABLE', 'The identity provider could not be reached.');
    } finally {
      clearTimeout(timer);
    }
  }

  toJSON() { return '[token source]'; }
  [inspect.custom]() { return '[token source]'; }
}
