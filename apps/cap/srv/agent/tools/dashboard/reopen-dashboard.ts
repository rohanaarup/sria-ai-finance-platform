/**
 * Approved Tool P1: reopen_dashboard (§11 Manifest).
 *
 * Retrieves a tenant-scoped saved DashboardSpec and marks figures stale (`isStale: true`)
 * until explicitly refreshed via `refresh_dashboard`.
 */
import { z } from 'zod';
import { DashboardSpecSchema } from '@sria/contracts';
import type { ExecutionContext } from '../../../ai/tool-registry.ts';
import { DashboardRepository } from '../../../lib/repositories/dashboard-repository.ts';
import type { ToolManifest } from '../manifest.ts';

export const ReopenDashboardInputSchema = z.object({
  dashboardId: z.string().min(1).max(80)
}).strict();

export type ReopenDashboardInput = z.infer<typeof ReopenDashboardInputSchema>;

export const ReopenDashboardOutputSchema = z.object({
  dashboardId: z.string(),
  title: z.string(),
  isStale: z.literal(true),
  spec: DashboardSpecSchema
});
export type ReopenDashboardOutput = z.infer<typeof ReopenDashboardOutputSchema>;

export function createReopenDashboardTool(
  repo = new DashboardRepository()
): ToolManifest<ReopenDashboardInput, ReopenDashboardOutput> {
  return {
    name: 'reopen_dashboard',
    version: '1.0.0',
    family: 'dashboard',
    priority: 'P1',
    purpose: 'Reopen a previously saved dashboard specification (marked stale until refreshed).',
    input: ReopenDashboardInputSchema,
    output: ReopenDashboardOutputSchema,
    permissions: ['FinanceAnalyst', 'FinanceManager', 'TenantAdmin'],
    risk: 'low',
    approval: 'never',
    idempotency: 'pure',
    timeoutMs: 8_000,
    retry: { max: 2, on: ['TRANSIENT', 'TOOL_TIMEOUT'] },
    dataClass: 'aggregate',
    digestFields: ['dashboardId', 'title', 'isStale', 'retrievedAt'],
    audit: {
      action: 'TOOL_REOPEN_DASHBOARD',
      fields: ['dashboardId', 'title', 'isStale']
    },
    failure: {
      userMessage: 'Saved dashboard not found or not accessible in your tenant.',
      recoverable: false
    },
    outputDigest: (o) => ({
      dashboardId: o.dashboardId,
      title: o.title,
      isStale: o.isStale,
      retrievedAt: o.spec.dataProvenance.retrievedAt
    }),
    async execute(input, ctx: ExecutionContext): Promise<ReopenDashboardOutput> {
      const record = await repo.getDashboardById(input.dashboardId, {
        organizationId: ctx.organizationId,
        userId: ctx.userId,
        roles: ctx.userRoles
      });
      if (!record || !record.latestSpec?.specJson) {
        throw Object.assign(
          new Error(`Dashboard "${input.dashboardId}" not found or access denied.`),
          { code: 'NOT_FOUND' }
        );
      }

      const spec = DashboardSpecSchema.parse(JSON.parse(record.latestSpec.specJson));
      return {
        dashboardId: String(record.ID),
        title: String(record.title || spec.title),
        isStale: true as const,
        spec
      };
    }
  };
}

