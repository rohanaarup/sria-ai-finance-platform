/**
 * Embed-token service (G2-14, ADR-025). SERVER-SIDE ONLY, behind the capability flag BI_EMBED (off by default).
 *
 * A token is minted only after the backend has authorised the request: the capability is on, the
 * report is registered for the caller's tenant, ACTIVE, embeddable and allowed for the caller's role,
 * and the caller is under the rate limit. The token is short-lived (server-configured TTL, 30-600 s),
 * scoped to ONE report, and returned to the authenticated caller only. It never enters a tool result,
 * a model prompt, a log line, a URL or an audit row: the audit records the report alias and the expiry
 * time, nothing else.
 *
 * IMPORTANT: the only provider that exists is a STUB. It mints an opaque stand-in value that is NOT a
 * Power BI token and cannot open any report. The real provider (Power BI "embed for your customers")
 * needs paid capacity and a verified model (decision D-24) and is NOT built. Nothing may claim embedded
 * BI until that exists and has been verified. Configuration refuses the stub in pilot and production.
 */
import { randomBytes } from 'node:crypto';
import type { EmbedTokenResponse } from '@sria/contracts';
import { findEmbeddable } from './bi-links.ts';

export type EmbedDenyReason = 'DISABLED' | 'NOT_FOUND' | 'RATE_LIMITED';
export class EmbedTokenError extends Error {
  readonly reason: EmbedDenyReason;
  constructor(reason: EmbedDenyReason, message: string) { super(message); this.name = 'EmbedTokenError'; this.reason = reason; }
}

export interface EmbedTokenProvider {
  readonly stub: boolean;
  mint(req: { reportId: string; tenantId: string; userId: string; ttlSeconds: number }): Promise<{ token: string; expiresAt: string }>;
}

/** Development stand-in. The value is opaque, unique, expires, and is NOT a Power BI token. */
export class StubEmbedTokenProvider implements EmbedTokenProvider {
  readonly stub = true;
  private readonly now: () => number;
  constructor(now: () => number = Date.now) { this.now = now; }
  async mint(req: { ttlSeconds: number }) {
    return { token: `stub-${randomBytes(24).toString('hex')}`, expiresAt: new Date(this.now() + req.ttlSeconds * 1000).toISOString() };
  }
  toJSON() { return '[stub embed provider]'; }
}

export interface EmbedAuditEvent { tenant: string; userId: string; action: 'EMBED_TOKEN_ISSUED' | 'EMBED_TOKEN_DENIED'; reportId: string; expiresAt?: string; reason?: EmbedDenyReason }

export interface EmbedServiceOptions {
  enabled: boolean;
  ttlSeconds: number;
  provider?: EmbedTokenProvider;
  audit?: (e: EmbedAuditEvent) => void | Promise<void>;
  /** requests allowed per user per window */
  rateLimit?: { max: number; windowMs: number };
  now?: () => number;
}

export class EmbedTokenService {
  private readonly o: EmbedServiceOptions;
  private readonly hits = new Map<string, number[]>();
  constructor(options: EmbedServiceOptions) { this.o = options; }

  /** True when the capability is on. The web app uses this to choose between embedding and the deep link. */
  get enabled(): boolean { return this.o.enabled; }

  async issue(req: { tenant: string; userId: string; roles: readonly string[]; reportId: string }): Promise<EmbedTokenResponse> {
    const deny = async (reason: EmbedDenyReason, message: string): Promise<never> => {
      await this.o.audit?.({ tenant: req.tenant, userId: req.userId, action: 'EMBED_TOKEN_DENIED', reportId: req.reportId.slice(0, 64), reason });
      throw new EmbedTokenError(reason, message);
    };
    if (!this.o.enabled) return deny('DISABLED', 'Embedded reports are not enabled. Use the link to open the report.');
    // the same message for "no such report", "another tenant's report", "not embeddable" and "not allowed for you"
    const report = findEmbeddable({ tenant: req.tenant, roles: req.roles, reportId: req.reportId });
    if (!report) return deny('NOT_FOUND', 'That report cannot be embedded for you.');
    const now = (this.o.now ?? Date.now)();
    const rl = this.o.rateLimit ?? { max: 10, windowMs: 60_000 };
    const key = `${req.tenant}\u0000${req.userId}`;
    const recent = (this.hits.get(key) ?? []).filter((t) => now - t < rl.windowMs);
    if (recent.length >= rl.max) { this.hits.set(key, recent); return deny('RATE_LIMITED', 'Too many requests. Try again shortly.'); }
    recent.push(now); this.hits.set(key, recent);
    const ttl = Math.min(600, Math.max(30, this.o.ttlSeconds));
    const provider = this.o.provider ?? new StubEmbedTokenProvider(this.o.now);
    const minted = await provider.mint({ reportId: report.reportId, tenantId: req.tenant, userId: req.userId, ttlSeconds: ttl });
    await this.o.audit?.({ tenant: req.tenant, userId: req.userId, action: 'EMBED_TOKEN_ISSUED', reportId: report.reportId, expiresAt: minted.expiresAt });
    return { token: minted.token, expiresAt: minted.expiresAt, reportId: report.reportId, stub: provider.stub };
  }
}
