/**
 * Governed Tool P1: share_dashboard (§11 Manifest, G2-08 Approval-Gated).
 *
 * Registered behind mandatory human approval (`approval: 'on-share'`, `risk: 'high'`)
 * and Decision D-15 (requires an independent second approver for org/user sharing).
 * Never executes inside StepExecutor without a verified, bound ApprovalRequest.
 */
import { z } from 'zod';
import type { ExecutionContext } from '../../../ai/tool-registry.ts';
import { DashboardRepository } from '../../../lib/repositories/dashboard-repository.ts';
import type { ToolManifest } from '../manifest.ts';

export const ShareDashboardInputSchema = z.object({
  dashboardId: z.string().min(1).max(80),
  sharedWithUserId: z.string().min(1).max(100).regex(/^[A-Za-z0-9_.@-]{1,100}$/, 'Invalid target user identifier'),
  permission: z.enum(['READ', 'EDIT']).default('READ')
}).strict();

export type ShareDashboardInput = z.infer<typeof ShareDashboardInputSchema>;

export const ShareDashboardOutputSchema = z.object({
  dashboardId: z.string(),
  sharedWithUserId: z.string(),
  permission: z.enum(['READ', 'EDIT']),
  sharedAt: z.string(),
  status: z.literal('SHARED')
});
export type ShareDashboardOutput = z.infer<typeof ShareDashboardOutputSchema>;

export function createShareDashboardTool(
  repo = new DashboardRepository()
): ToolManifest<ShareDashboardInput, ShareDashboardOutput> {
  return {
    name: 'share_dashboard',
    version: '1.0.0',
    family: 'dashboard',
    priority: 'P1',
    purpose: 'Share a persisted tenant dashboard with a verified user in the same organization (approval required).',
    input: ShareDashboardInputSchema,
    output: ShareDashboardOutputSchema,
    permissions: ['FinanceManager', 'RunApprover', 'TenantAdmin'],
    risk: 'high',
    approval: 'on-share',
    idempotency: 'keyed',
    timeoutMs: 8_000,
    retry: { max: 1, on: ['TRANSIENT'] },
    dataClass: 'metadata',
    digestFields: ['dashboardId', 'sharedWithUserId', 'permission', 'sharedAt', 'status'],
    audit: {
      action: 'TOOL_SHARE_DASHBOARD',
      fields: ['dashboardId', 'sharedWithUserId', 'permission', 'status']
    },
    failure: {
      userMessage: 'Unable to share dashboard (requires FinanceManager/Admin role, ownership, and bound approval).',
      recoverable: false
    },
    outputDigest: (o) => ({
      dashboardId: o.dashboardId,
      sharedWithUserId: o.sharedWithUserId,
      permission: o.permission,
      sharedAt: o.sharedAt,
      status: o.status
    }),
    async execute(input, ctx: ExecutionContext): Promise<ShareDashboardOutput> {
      const tenantCtx = {
        organizationId: ctx.organizationId,
        userId: ctx.userId,
        roles: ctx.userRoles
      };
      await repo.shareDashboard(
        input.dashboardId,
        input.sharedWithUserId.trim(),
        input.permission,
        tenantCtx
      );

      return {
        dashboardId: input.dashboardId,
        sharedWithUserId: input.sharedWithUserId.trim(),
        permission: input.permission,
        sharedAt: new Date().toISOString(),
        status: 'SHARED' as const
      };
    }
  };
}

