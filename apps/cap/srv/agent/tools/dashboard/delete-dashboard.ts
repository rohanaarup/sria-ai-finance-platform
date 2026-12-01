/**
 * Governed Tool P1: delete_dashboard (§11 Manifest, G2-08 Approval-Gated).
 *
 * Registered behind mandatory human approval (`approval: 'always'`, `risk: 'high'`)
 * and Decision D-15 separation of duties. Soft-archives the dashboard via
 * DashboardRepository only after bound approval verification.
 */
import { z } from 'zod';
import type { ExecutionContext } from '../../../ai/tool-registry.ts';
import { DashboardRepository } from '../../../lib/repositories/dashboard-repository.ts';
import type { ToolManifest } from '../manifest.ts';

export const DeleteDashboardInputSchema = z.object({
  dashboardId: z.string().min(1).max(80)
}).strict();

export type DeleteDashboardInput = z.infer<typeof DeleteDashboardInputSchema>;

export const DeleteDashboardOutputSchema = z.object({
  dashboardId: z.string(),
  archivedAt: z.string(),
  status: z.literal('DELETED')
});
export type DeleteDashboardOutput = z.infer<typeof DeleteDashboardOutputSchema>;

export function createDeleteDashboardTool(
  repo = new DashboardRepository()
): ToolManifest<DeleteDashboardInput, DeleteDashboardOutput> {
  return {
    name: 'delete_dashboard',
    version: '1.0.0',
    family: 'dashboard',
    priority: 'P1',
    purpose: 'Archive/delete a persisted tenant dashboard (mandatory bound human approval required).',
    input: DeleteDashboardInputSchema,
    output: DeleteDashboardOutputSchema,
    permissions: ['FinanceManager', 'RunApprover', 'TenantAdmin'],
    risk: 'high',
    approval: 'always',
    idempotency: 'keyed',
    timeoutMs: 8_000,
    retry: { max: 0, on: [] },
    dataClass: 'metadata',
    digestFields: ['dashboardId', 'archivedAt', 'status'],
    audit: {
      action: 'TOOL_DELETE_DASHBOARD',
      fields: ['dashboardId', 'status']
    },
    failure: {
      userMessage: 'Unable to delete dashboard (requires role permission, ownership, and bound approval).',
      recoverable: false
    },
    outputDigest: (o) => ({
      dashboardId: o.dashboardId,
      archivedAt: o.archivedAt,
      status: o.status
    }),
    async execute(input, ctx: ExecutionContext): Promise<DeleteDashboardOutput> {
      const ok = await repo.archiveDashboard(input.dashboardId, {
        organizationId: ctx.organizationId,
        userId: ctx.userId,
        roles: ctx.userRoles
      });
      if (!ok) {
        throw Object.assign(
          new Error(`Dashboard "${input.dashboardId}" could not be archived or access denied.`),
          { code: 'NOT_FOUND' }
        );
      }
      return {
        dashboardId: input.dashboardId,
        archivedAt: new Date().toISOString(),
        status: 'DELETED' as const
      };
    }
  };
}

