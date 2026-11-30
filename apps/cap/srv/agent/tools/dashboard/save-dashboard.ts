/**
 * Approved Tool P1: save_dashboard (§11 Manifest).
 *
 * Persists a validated DashboardSpec into the tenant-scoped repository.
 * Requires FinanceManager or TenantAdmin role; keyed idempotency prevents duplicate saves on retries.
 */
import { z } from 'zod';
import { DashboardSpecSchema } from '@sria/contracts';
import type { ExecutionContext } from '../../../ai/tool-registry.ts';
import { DashboardRepository } from '../../../lib/repositories/dashboard-repository.ts';
import type { ToolManifest } from '../manifest.ts';

export const SaveDashboardInputSchema = z.object({
  title: z.string().min(1).max(160),
  description: z.string().max(500).optional(),
  workspaceId: z.string().min(1).max(64).default('00000000-0000-0000-0000-000000000001'),
  spec: DashboardSpecSchema
}).strict();

export type SaveDashboardInput = z.infer<typeof SaveDashboardInputSchema>;

export const SaveDashboardOutputSchema = z.object({
  dashboardId: z.string(),
  title: z.string(),
  savedAt: z.string(),
  status: z.literal('SAVED')
});
export type SaveDashboardOutput = z.infer<typeof SaveDashboardOutputSchema>;

export function createSaveDashboardTool(
  repo = new DashboardRepository()
): ToolManifest<SaveDashboardInput, SaveDashboardOutput> {
  return {
    name: 'save_dashboard',
    version: '1.0.0',
    family: 'dashboard',
    priority: 'P1',
    purpose: 'Persist the active dashboard specification to the user’s tenant workspace.',
    input: SaveDashboardInputSchema,
    output: SaveDashboardOutputSchema,
    permissions: ['FinanceManager', 'TenantAdmin'],
    risk: 'medium',
    approval: 'never',
    idempotency: 'keyed',
    timeoutMs: 8_000,
    retry: { max: 1, on: ['TRANSIENT', 'TOOL_TIMEOUT'] },
    dataClass: 'metadata',
    digestFields: ['dashboardId', 'title', 'savedAt', 'status'],
    audit: {
      action: 'TOOL_SAVE_DASHBOARD',
      fields: ['dashboardId', 'title', 'status']
    },
    failure: {
      userMessage: 'Unable to persist dashboard to repository (requires FinanceManager role).',
      recoverable: true
    },
    outputDigest: (o) => ({
      dashboardId: o.dashboardId,
      title: o.title,
      savedAt: o.savedAt,
      status: o.status
    }),
    async execute(input, ctx: ExecutionContext): Promise<SaveDashboardOutput> {
      const created = await repo.createDashboard(
        {
          workspaceId: input.workspaceId,
          title: input.title.trim(),
          description: input.description?.trim() ?? input.spec.description,
          specJson: JSON.stringify(input.spec),
          metricIds: (input.spec.results ?? []).map((r) => r.metricId).join(','),
          sourceType: input.spec.dataProvenance.sourceType
        },
        {
          organizationId: ctx.organizationId,
          userId: ctx.userId,
          roles: ctx.userRoles
        }
      );

      return {
        dashboardId: String(created?.ID || input.spec.dashboardId),
        title: input.title.trim(),
        savedAt: new Date().toISOString(),
        status: 'SAVED' as const
      };
    }
  };
}

