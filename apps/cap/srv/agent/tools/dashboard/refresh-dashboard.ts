/**
 * Approved Tool P1: refresh_dashboard (§11 Manifest).
 *
 * Re-loads a saved dashboard, re-queries governed finance metrics through the
 * FinancialPerformance data product, recompiles the DashboardSpec with fresh
 * provenance, and persists the updated spec version.
 */
import { z } from 'zod';
import { DashboardSpecSchema, type MetricId } from '@sria/contracts';
import type { ExecutionContext } from '../../../ai/tool-registry.ts';
import type { DataSourceOverride } from '../../../dataproduct/financial-performance.ts';
import { DashboardRepository } from '../../../lib/repositories/dashboard-repository.ts';
import type { ToolManifest } from '../manifest.ts';
import { createGetFinanceMetricsTool } from '../finance/get-finance-metrics.ts';
import { compileDashboardFromToolResults } from '../../skills/create-dashboard.ts';

export const RefreshDashboardInputSchema = z.object({
  dashboardId: z.string().min(1).max(80)
}).strict();

export type RefreshDashboardInput = z.infer<typeof RefreshDashboardInputSchema>;

export const RefreshDashboardOutputSchema = z.object({
  dashboardId: z.string(),
  refreshedAt: z.string(),
  isStale: z.literal(false),
  spec: DashboardSpecSchema
});
export type RefreshDashboardOutput = z.infer<typeof RefreshDashboardOutputSchema>;

export function createRefreshDashboardTool(
  source?: DataSourceOverride,
  repo = new DashboardRepository()
): ToolManifest<RefreshDashboardInput, RefreshDashboardOutput> {
  const metricsTool = createGetFinanceMetricsTool(source);

  return {
    name: 'refresh_dashboard',
    version: '1.0.0',
    family: 'dashboard',
    priority: 'P1',
    purpose: 'Re-run the saved dashboard query against the governed data product and save updated provenance.',
    input: RefreshDashboardInputSchema,
    output: RefreshDashboardOutputSchema,
    permissions: ['FinanceManager', 'TenantAdmin'],
    risk: 'medium',
    approval: 'never',
    idempotency: 'keyed',
    timeoutMs: 12_000,
    retry: { max: 1, on: ['TRANSIENT', 'TOOL_TIMEOUT'] },
    dataClass: 'aggregate',
    digestFields: ['dashboardId', 'refreshedAt', 'isStale', 'title'],
    audit: {
      action: 'TOOL_REFRESH_DASHBOARD',
      fields: ['dashboardId', 'refreshedAt']
    },
    failure: {
      userMessage: 'Unable to refresh the saved dashboard (requires FinanceManager role and ownership).',
      recoverable: true
    },
    outputDigest: (o) => ({
      dashboardId: o.dashboardId,
      refreshedAt: o.refreshedAt,
      isStale: o.isStale,
      title: o.spec.title
    }),
    async execute(input, ctx: ExecutionContext, signal: AbortSignal): Promise<RefreshDashboardOutput> {
      const tenantCtx = { organizationId: ctx.organizationId, userId: ctx.userId, roles: ctx.userRoles };
      const existing = await repo.getDashboardById(input.dashboardId, tenantCtx);
      if (!existing || !existing.latestSpec?.specJson) {
        throw Object.assign(
          new Error(`Dashboard "${input.dashboardId}" not found or access denied.`),
          { code: 'NOT_FOUND' }
        );
      }

      const oldSpec = DashboardSpecSchema.parse(JSON.parse(existing.latestSpec.specJson));
      const f = oldSpec.dataProvenance.appliedFilters || {};
      const companyCode = String(f['companyCode'] || '1000');
      const fiscalYear = Number(f['fiscalYear'] || 2026);
      const fiscalPeriod = f['periodFrom'] ? String(f['periodFrom']) : undefined;
      const metrics = (oldSpec.results ?? []).map((r) => r.metricId as MetricId);
      if (metrics.length === 0) metrics.push('total_revenue');

      const fresh = await metricsTool.execute(
        { companyCode, fiscalYear, ...(fiscalPeriod ? { fiscalPeriod } : {}), metrics },
        ctx,
        signal
      );

      const compiled = compileDashboardFromToolResults({
        organizationId: ctx.organizationId,
        userId: ctx.userId,
        preferredTitle: oldSpec.title,
        toolResults: [fresh]
      });

      const refreshedAt = compiled.dataProvenance.retrievedAt;
      await repo.updateDashboard(input.dashboardId, { specJson: JSON.stringify(compiled) }, tenantCtx);

      return {
        dashboardId: input.dashboardId,
        refreshedAt,
        isStale: false as const,
        spec: compiled
      };
    }
  };
}

