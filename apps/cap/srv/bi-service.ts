/**
 * BiService handler (G2-14). See bi-service.cds.
 */
import cds from '@sap/cds';
import { AuthGuard } from './lib/auth/auth-guard.ts';
import { loadConfig } from './lib/config/app-config.ts';
import { listDataSources } from './dataproduct/sources.ts';
import { ensureAccessLoaded } from './dataproduct/access.ts';
import { ensureBiReportsLoaded, listBiLinks } from './bi/bi-links.ts';
import { EmbedTokenService, EmbedTokenError } from './bi/embed-token-service.ts';
import type { EmbedAuditEvent } from './bi/embed-token-service.ts';

let embed: EmbedTokenService | null = null;
/** Tests may inject a service (for example one with a fake clock). */
export function setEmbedServiceForTests(s: EmbedTokenService | null): void { embed = s; }

async function writeAudit(e: EmbedAuditEvent): Promise<void> {
  const db = (cds as any).db;
  if (!db) return;
  // The audit row holds the report alias and expiry only: never the token, never a link.
  const details = `report=${e.reportId}${e.expiresAt ? ` expires=${e.expiresAt}` : ''}${e.reason ? ` reason=${e.reason}` : ''}`;
  await db.tx({ user: new (cds as any).User.Privileged() }, (tx: any) => tx.run(INSERT.into('sria.finance.AuditEvents').entries({
    organizationId: e.tenant, workspaceId: 'BI', userId: e.userId, action: e.action, sourceSystem: 'BI_EMBED', details: details.slice(0, 1000)
  })));
}

function embedService(): EmbedTokenService {
  const cfg = loadConfig();
  return (embed ??= new EmbedTokenService({ enabled: cfg.biEmbed.enabled, ttlSeconds: cfg.biEmbed.ttlSeconds, audit: writeAudit }));
}

export default class BiService extends cds.ApplicationService {
  async init() {
    const ctxOf = (req: any) => AuthGuard.tenantContext(req, 'FinanceAnalyst');

    this.on('dataSources', async (req: any) => {
      const ctx = ctxOf(req);
      await ensureAccessLoaded();
      return JSON.stringify(listDataSources(ctx.organizationId, loadConfig().tier));
    });

    this.on('reports', async (req: any) => {
      const ctx = ctxOf(req);
      await ensureBiReportsLoaded();
      return JSON.stringify(listBiLinks(ctx.organizationId, ctx.roles));
    });

    this.on('embedStatus', (req: any) => {
      ctxOf(req);
      const cfg = loadConfig();
      return { enabled: cfg.biEmbed.enabled, stubProvider: cfg.biEmbed.provider === 'stub' };
    });

    this.on('embedToken', async (req: any) => {
      const ctx = ctxOf(req);
      await ensureBiReportsLoaded();
      try {
        const r = await embedService().issue({ tenant: ctx.organizationId, userId: ctx.userId, roles: ctx.roles, reportId: String(req.data.reportId ?? '').slice(0, 100) });
        return { token: r.token, expiresAt: r.expiresAt, reportId: r.reportId, stub: r.stub };
      } catch (e) {
        if (e instanceof EmbedTokenError) return req.error(e.reason === 'DISABLED' ? 403 : e.reason === 'RATE_LIMITED' ? 429 : 404, e.message);
        throw e;
      }
    });

    return super.init();
  }
}
