/**
 * MemoryService Handler (G2-07, §10, Decisions D-13 & D-18).
 *
 * Strict ownership scoping: every conversation, summary, preference, and reference
 * operation verifies `(tenantId, userId)` from the authenticated token.
 */
import cds from '@sap/cds';
import type { Request } from '@sap/cds';
import { AuthGuard } from './lib/auth/auth-guard.ts';
import { ensureSemanticLoaded } from './semantic/runtime.ts';
import { ensureAccessLoaded, permittedEntities } from './dataproduct/access.ts';
import { getPerformance } from './dataproduct/financial-performance.ts';
import { loadConfig } from './lib/config/app-config.ts';
import { DashboardRepository } from './lib/repositories/dashboard-repository.ts';
import { getConversationStore } from './agent/context/conversation-store.ts';
import { runRetentionCleanup } from './agent/context/retention-job.ts';
import { runDb } from './agent/runtime/db-helper.ts';
import type { AgentGoal, DashboardSpec, MetricId } from '@sria/contracts';
import { DashboardSpecSchema } from '@sria/contracts';

export default class MemoryServiceHandler extends cds.ApplicationService {
  async init() {
    const store = getConversationStore();
    const dashRepo = new DashboardRepository();

    this.on('GetMemory', async (req: Request) => {
      const verified = AuthGuard.tenantContext(req, 'FinanceAnalyst');
      const snapshot = await store.getMemorySnapshot({
        tenantId: verified.organizationId,
        userId: verified.userId
      });
      return { memoryJson: JSON.stringify(snapshot) };
    });

    this.on('ListConversations', async (req: Request) => {
      const verified = AuthGuard.tenantContext(req, 'FinanceAnalyst');
      const { limit } = (req.data as { limit?: number }) ?? {};
      const list = await store.listConversations(
        { tenantId: verified.organizationId, userId: verified.userId },
        limit ?? 25
      );
      return { conversationsJson: JSON.stringify(list) };
    });

    this.on('GetConversation', async (req: Request) => {
      const verified = AuthGuard.tenantContext(req, 'FinanceAnalyst');
      const { conversationId } = req.data as { conversationId: string };
      if (!conversationId) return req.error(400, 'conversationId is required.');

      const conv = await store.getConversation(
        { tenantId: verified.organizationId, userId: verified.userId },
        conversationId,
        true
      );
      if (!conv) {
        return req.error(404, `Conversation '${conversationId}' not found.`);
      }
      return { conversationJson: JSON.stringify(conv) };
    });

    this.on('DeleteConversation', async (req: Request) => {
      const verified = AuthGuard.tenantContext(req, 'FinanceAnalyst');
      const { conversationId } = req.data as { conversationId: string };
      if (!conversationId) return req.error(400, 'conversationId is required.');

      const res = await store.deleteConversation(
        { tenantId: verified.organizationId, userId: verified.userId },
        conversationId
      );
      if (!res.deleted) {
        return req.error(404, `Conversation '${conversationId}' not found.`);
      }
      return { resultJson: JSON.stringify(res) };
    });

    this.on('SetPreference', async (req: Request) => {
      const verified = AuthGuard.tenantContext(req, 'FinanceAnalyst');
      const { key, value, confirmed, enabled } = req.data as {
        key: string;
        value: string;
        confirmed: boolean;
        enabled?: boolean;
      };
      if (!key || !value) {
        return req.error(400, 'key and value are required.');
      }

      try {
        await ensureAccessLoaded();
        const cfg = loadConfig();
        const allowed = permittedEntities(
          { tenant: verified.organizationId, userId: verified.userId, roles: verified.roles },
          cfg.tier
        );
        if (key === 'defaultCompanyCode' && allowed.size > 0 && !allowed.has(value.trim().toUpperCase())) {
          return req.error(403, `Entity '${value}' is not permitted for your account.`);
        }

        const saved = await store.setPreference({
          scope: { tenantId: verified.organizationId, userId: verified.userId },
          key,
          value,
          confirmed: Boolean(confirmed),
          enabled: enabled ?? true,
          source: 'ui_panel'
        });
        return { preferenceJson: JSON.stringify(saved) };
      } catch (err) {
        return req.error(400, (err as Error).message);
      }
    });

    this.on('DeletePreference', async (req: Request) => {
      const verified = AuthGuard.tenantContext(req, 'FinanceAnalyst');
      const { key } = req.data as { key: string };
      if (!key) return req.error(400, 'key is required.');

      const res = await store.deletePreference(
        { tenantId: verified.organizationId, userId: verified.userId },
        key
      );
      return { resultJson: JSON.stringify(res) };
    });

    this.on('ToggleMemory', async (req: Request) => {
      const verified = AuthGuard.tenantContext(req, 'FinanceAnalyst');
      const { enabled } = req.data as { enabled: boolean };
      const state = await store.setMemoryEnabled(
        { tenantId: verified.organizationId, userId: verified.userId },
        Boolean(enabled)
      );
      return { memoryEnabled: state };
    });

    this.on('ForgetMemory', async (req: Request) => {
      const verified = AuthGuard.tenantContext(req, 'FinanceAnalyst');
      const { scope, targetId } = req.data as { scope: string; targetId?: string };

      const owner = { tenantId: verified.organizationId, userId: verified.userId };
      if (scope === 'preference') {
        if (!targetId) return req.error(400, 'targetId (preference key) is required.');
        const res = await store.deletePreference(owner, targetId);
        return { resultJson: JSON.stringify(res) };
      }
      if (scope === 'conversation') {
        if (!targetId) return req.error(400, 'targetId (conversationId) is required.');
        const res = await store.deleteConversation(owner, targetId);
        if (!res.deleted) return req.error(404, `Conversation '${targetId}' not found.`);
        return { resultJson: JSON.stringify(res) };
      }
      if (scope === 'all') {
        const res = await store.forgetAllMemory(owner);
        return { resultJson: JSON.stringify(res) };
      }
      return req.error(400, `Unsupported scope '${scope}'. Expected 'preference' | 'conversation' | 'all'.`);
    });

    this.on('ResolveReference', async (req: Request) => {
      await ensureSemanticLoaded();
      await ensureAccessLoaded();
      const verified = AuthGuard.tenantContext(req, 'FinanceAnalyst');
      const { kind, targetId } = req.data as { kind: string; targetId: string };
      if (!kind || !targetId) {
        return req.error(400, 'kind and targetId are required.');
      }

      if (kind === 'run') {
        const row = await runDb(async (db) => {
          const rows = await db.run(
            SELECT.from('sria.finance.AgentRuns')
              .columns('ID', 'goalJson', 'state', 'promptDigest', 'startedAt')
              .where({ ID: targetId, tenantId: verified.organizationId, userId: verified.userId })
              .limit(1)
          );
          return rows?.[0] ?? null;
        });
        if (!row) {
          return req.error(404, `Run reference '${targetId}' not found.`);
        }
        const goal = row.goalJson ? (JSON.parse(row.goalJson) as AgentGoal) : null;
        if (!goal || !goal.entities?.length || !goal.metrics?.length || !goal.period?.fiscalYear) {
          return {
            referenceJson: JSON.stringify({
              kind: 'run',
              targetId,
              reFetched: false,
              reason: 'Referenced run contains metadata/state only with no queryable metric parameters.',
              state: row.state,
              promptDigest: row.promptDigest
            })
          };
        }

        // Re-check EntityAccess authorization & re-fetch fresh live figures from DataProduct!
        try {
          const dpResult = await getPerformance(
            {
              entities: goal.entities,
              fiscalYear: goal.period.fiscalYear,
              periodFrom: goal.period.periodFrom ?? '01',
              periodTo: goal.period.periodTo ?? '12',
              metrics: goal.metrics as MetricId[],
              groupBy: []
            },
            {
              tenant: verified.organizationId,
              userId: verified.userId,
              roles: verified.roles
            }
          );
          return {
            referenceJson: JSON.stringify({
              kind: 'run',
              targetId,
              reFetched: true,
              authorizedAt: new Date().toISOString(),
              query: {
                entities: goal.entities,
                fiscalYear: goal.period.fiscalYear,
                periodFrom: goal.period.periodFrom ?? '01',
                periodTo: goal.period.periodTo ?? '12',
                metrics: goal.metrics
              },
              groups: dpResult.groups,
              provenance: dpResult.provenance
            })
          };
        } catch (err: any) {
          const status = typeof err?.status === 'number' ? err.status : 403;
          return req.error(status, err?.message || 'Authorization check failed during reference re-fetch.');
        }
      }

      if (kind === 'dashboard') {
        try {
          const dash = await dashRepo.getDashboardById(targetId, {
            organizationId: verified.organizationId,
            userId: verified.userId,
            roles: verified.roles
          });
          if (!dash || !dash.latestSpec?.specJson) {
            return req.error(404, `Dashboard reference '${targetId}' not found.`);
          }
          const spec: DashboardSpec = DashboardSpecSchema.parse(JSON.parse(dash.latestSpec.specJson));
          const filters = spec.dataProvenance?.appliedFilters || {};
          const companyCode = String(filters['companyCode'] || '1000');
          const fiscalYear = Number(filters['fiscalYear'] || 2026);
          const periodFrom = filters['periodFrom'] ? String(filters['periodFrom']) : '01';
          const periodTo = filters['periodTo'] ? String(filters['periodTo']) : '12';
          const metrics = (spec.results ?? []).map((r) => r.metricId as MetricId);
          if (metrics.length === 0) metrics.push('total_revenue');

          const dpResult = await getPerformance(
            {
              entities: [companyCode],
              fiscalYear,
              periodFrom,
              periodTo,
              metrics,
              groupBy: []
            },
            {
              tenant: verified.organizationId,
              userId: verified.userId,
              roles: verified.roles
            }
          );

          return {
            referenceJson: JSON.stringify({
              kind: 'dashboard',
              targetId,
              title: spec.title,
              reFetched: true,
              authorizedAt: new Date().toISOString(),
              groups: dpResult.groups,
              provenance: dpResult.provenance
            })
          };
        } catch (err: any) {
          const status = typeof err?.status === 'number' ? err.status : 403;
          return req.error(status, err?.message || 'Dashboard reference authorization failed.');
        }
      }

      return req.error(400, `Unsupported reference kind '${kind}'. Expected 'run' | 'dashboard'.`);
    });

    this.on('RunRetentionCleanup', async (req: Request) => {
      const verified = AuthGuard.tenantContext(req, 'TenantAdmin');
      const { asOfIso } = (req.data as { asOfIso?: string }) ?? {};
      const asOf = asOfIso ? new Date(asOfIso) : new Date();
      if (Number.isNaN(asOf.getTime())) {
        return req.error(400, 'Invalid asOfIso timestamp.');
      }
      const report = await runRetentionCleanup({
        asOf,
        tenantId: verified.organizationId
      });
      return { reportJson: JSON.stringify(report) };
    });

    return super.init();
  }
}
