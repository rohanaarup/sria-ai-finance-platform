/**
 * G2-08.3 & G2-08.4 — Cryptographic Approval Binding, D-15 Separation, Fail-Safe Expiry & Tool Gatekeeping Tests.
 */
import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { randomUUID } from 'node:crypto';
import type { DashboardSpec } from '@sria/contracts';
import { ApprovalService, ApprovalError, resetApprovalService } from '../../../apps/cap/srv/agent/approvals/approval-service.ts';
import { createGovernedToolRegistry } from '../../../apps/cap/srv/agent/tools/index.ts';
import { StepExecutor } from '../../../apps/cap/srv/agent/runtime/executor.ts';
import { IdempotencyStore } from '../../../apps/cap/srv/agent/runtime/idempotency.ts';
import { BudgetTracker, DEFAULT_RUN_BUDGET } from '../../../apps/cap/srv/agent/runtime/budgets.ts';
import { DashboardRepository } from '../../../apps/cap/srv/lib/repositories/dashboard-repository.ts';
import { connectTestDb } from '../../../apps/cap/test/helpers/test-db.ts';
import { ensureSemanticLoaded } from '../../../apps/cap/srv/semantic/runtime.ts';

const SAMPLE_SPEC: DashboardSpec = {
  version: '1.0',
  dashboardId: '00000000-0000-4000-8000-000000000801',
  title: 'G2-08 Approval Test Dash',
  description: 'Synthetic dash',
  organizationId: 'TENANT_A',
  createdAt: '2026-01-10T00:00:00.000Z',
  generatedBy: 'manager-bob',
  widgets: [{ id: 'w1', type: 'kpi_card', title: 'Total Revenue', metricIds: ['total_revenue'] }],
  results: [
    {
      metricId: 'total_revenue',
      label: 'Total Revenue',
      value: 350000,
      formattedValue: '$350,000.00',
      currency: 'USD',
      provenance: {
        sourceType: 'mock',
        sourceSystem: 'SAP_SYNTHETIC_FIXTURES_V2',
        retrievedAt: '2026-01-10T00:00:00.000Z',
        calculationVersion: '2.0.0',
        isSynthetic: true,
        appliedFilters: { companyCode: '1000', fiscalYear: 2026 }
      }
    }
  ],
  dataProvenance: {
    sourceType: 'mock',
    sourceSystem: 'SAP_SYNTHETIC_FIXTURES_V2',
    retrievedAt: '2026-01-10T00:00:00.000Z',
    calculationVersion: '2.0.0',
    isSynthetic: true,
    appliedFilters: { companyCode: '1000', fiscalYear: 2026 }
  }
};

describe('G2-08.3 & G2-08.4 — Cryptographic Approval Binding & Tool Gating', () => {
  it('G2-08.3: binds approvals to (tenant, run, step, tool, canonical argsHash, requester, expiresAt) and rejects tampering/replay/expiry', async () => {
    await ensureSemanticLoaded();
    await connectTestDb();
    resetApprovalService();

    const svc = new ApprovalService();
    const baseNow = Date.now();
    const originalArgs = { dashboardId: 'dash-1', sharedWithUserId: 'analyst-alice', permission: 'READ' };

    const req = await svc.requestApproval({
      tenantId: 'TENANT_A',
      requesterId: 'manager-bob',
      runId: 'run-bind-1',
      stepId: 'step-share',
      tool: 'share_dashboard',
      args: originalArgs,
      scope: 'step',
      orgWide: true,
      requiresSeparateApprover: true,
      reasonCode: 'APPROVAL_SENSITIVE_SHARE',
      reason: 'Share dashboard with analyst-alice',
      ttlMs: 30_000,
      nowMs: baseNow
    });

    // D-15: Self-approval is rejected when requiresSeparateApprover=true
    await assert.rejects(
      svc.decideApproval({
        approvalId: req.approvalId,
        decision: 'APPROVED',
        ctx: { organizationId: 'TENANT_A', userId: 'manager-bob', userRoles: ['FinanceManager'] },
        nowMs: baseNow + 1000
      }),
      (err: unknown) => err instanceof ApprovalError && err.statusCode === 403
    );

    // Non-approver (FinanceAnalyst) rejected 403
    await assert.rejects(
      svc.decideApproval({
        approvalId: req.approvalId,
        decision: 'APPROVED',
        ctx: { organizationId: 'TENANT_A', userId: 'analyst-alice', userRoles: ['FinanceAnalyst'] },
        nowMs: baseNow + 1000
      }),
      (err: unknown) => err instanceof ApprovalError && err.statusCode === 403
    );

    // Independent approver approves
    await svc.decideApproval({
      approvalId: req.approvalId,
      decision: 'APPROVED',
      ctx: { organizationId: 'TENANT_A', userId: 'approver-carol', userRoles: ['RunApprover'] },
      comment: 'LGTM',
      nowMs: baseNow + 2000
    });

    // 1. Valid verification with reordered JSON keys (canonical hash!)
    const ok = await svc.verifyForExecution({
      tenantId: 'TENANT_A',
      runId: 'run-bind-1',
      stepId: 'step-share',
      tool: 'share_dashboard',
      args: { permission: 'READ', sharedWithUserId: 'analyst-alice', dashboardId: 'dash-1' },
      requesterId: 'manager-bob',
      nowMs: baseNow + 5000
    });
    assert.equal(ok.valid, true);

    // 2. Modified arguments -> FAILS CLOSED (ARGS_MISMATCH)
    const tamperedArgs = await svc.verifyForExecution({
      tenantId: 'TENANT_A',
      runId: 'run-bind-1',
      stepId: 'step-share',
      tool: 'share_dashboard',
      args: { dashboardId: 'dash-1', sharedWithUserId: 'analyst-alice', permission: 'EDIT' },
      requesterId: 'manager-bob',
      nowMs: baseNow + 5000
    });
    assert.equal(tamperedArgs.valid, false);
    assert.equal(tamperedArgs.check.reasonCode, 'ARGS_HASH_MISMATCH');

    // 3. Replay on another run -> FAILS CLOSED
    const wrongRun = await svc.verifyForExecution({
      tenantId: 'TENANT_A',
      runId: 'run-bind-OTHER',
      stepId: 'step-share',
      tool: 'share_dashboard',
      args: originalArgs,
      requesterId: 'manager-bob',
      nowMs: baseNow + 5000
    });
    assert.equal(wrongRun.valid, false);

    // 4. Replay on another stepId -> FAILS CLOSED
    const wrongStep = await svc.verifyForExecution({
      tenantId: 'TENANT_A',
      runId: 'run-bind-1',
      stepId: 'step-other',
      tool: 'share_dashboard',
      args: originalArgs,
      requesterId: 'manager-bob',
      nowMs: baseNow + 5000
    });
    assert.equal(wrongStep.valid, false);

    // 5. Replay by another user -> FAILS CLOSED
    const wrongUser = await svc.verifyForExecution({
      tenantId: 'TENANT_A',
      runId: 'run-bind-1',
      stepId: 'step-share',
      tool: 'share_dashboard',
      args: originalArgs,
      requesterId: 'attacker-dave',
      nowMs: baseNow + 5000
    });
    assert.equal(wrongUser.valid, false);

    // 6. Expiry fails closed & NEVER auto-approves
    const expiredPending = await svc.requestApproval({
      tenantId: 'TENANT_A',
      requesterId: 'manager-bob',
      runId: 'run-expire-1',
      stepId: 'step-share',
      tool: 'share_dashboard',
      args: originalArgs,
      scope: 'step',
      orgWide: true,
      requiresSeparateApprover: true,
      reasonCode: 'APPROVAL_SENSITIVE_SHARE',
      reason: 'Expiry test',
      ttlMs: 5_000,
      nowMs: baseNow
    });

    await assert.rejects(
      svc.decideApproval({
        approvalId: expiredPending.approvalId,
        decision: 'APPROVED',
        ctx: { organizationId: 'TENANT_A', userId: 'approver-carol', userRoles: ['RunApprover'] },
        nowMs: baseNow + 10_000
      }),
      (err: unknown) => err instanceof ApprovalError && err.code === 'APPROVAL_EXPIRED'
    );

    const checkExpired = await svc.verifyForExecution({
      tenantId: 'TENANT_A',
      runId: 'run-expire-1',
      stepId: 'step-share',
      tool: 'share_dashboard',
      args: originalArgs,
      requesterId: 'manager-bob',
      nowMs: baseNow + 10_000
    });
    assert.equal(checkExpired.valid, false);
    assert.equal(checkExpired.check.reasonCode, 'EXPIRED');
  });

  it('G2-08.4: blocks share_dashboard, delete_dashboard, and export_report execution in StepExecutor without bound approval', async () => {
    await ensureSemanticLoaded();
    await connectTestDb();
    resetApprovalService();

    const repo = new DashboardRepository();
    const registry = createGovernedToolRegistry({ dashboardRepo: repo });
    const approvals = new ApprovalService();
    const executor = new StepExecutor(registry, new IdempotencyStore(), undefined, approvals);
    const mgrCtx = { organizationId: 'TENANT_A', userId: 'manager-bob', userRoles: ['FinanceManager'] };
    const approverCtx = { organizationId: 'TENANT_A', userId: 'approver-carol', userRoles: ['RunApprover'] };

    const saved = (await registry.execute(
      'save_dashboard',
      { title: 'To Share/Delete', spec: SAMPLE_SPEC },
      mgrCtx
    )) as { dashboardId: string };
    const reportDoc = await registry.execute(
      'build_report',
      { companyCode: '1000', fiscalYear: 2026, metrics: ['total_revenue'] },
      mgrCtx
    );

    const sensitiveSteps = [
      {
        tool: 'share_dashboard',
        args: { dashboardId: saved.dashboardId, sharedWithUserId: 'analyst-alice', permission: 'READ' },
        requiresSeparate: true
      },
      {
        tool: 'delete_dashboard',
        args: { dashboardId: saved.dashboardId },
        requiresSeparate: true
      },
      {
        tool: 'export_report',
        args: { report: reportDoc, format: 'markdown' },
        requiresSeparate: false
      }
    ] as const;

    for (const s of sensitiveSteps) {
      const runId = `gate-${s.tool}-${randomUUID()}`;
      const step = {
        stepId: 'step-1',
        stepNumber: 1,
        revision: 0,
        tool: s.tool,
        args: s.args as Record<string, unknown>,
        purpose: `Execute ${s.tool}`,
        dependsOn: [],
        expectedOutput: { minRecords: null, requireEntities: null, requireMetrics: null, allowEmpty: true }
      };

      // Must NOT execute before approval
      const blocked = await executor.executeAttempt({
        runId,
        step,
        ctx: mgrCtx,
        budgets: new BudgetTracker(DEFAULT_RUN_BUDGET)
      });
      assert.equal(blocked.status, 'FAILED');
      assert.equal(blocked.errorCode, 'APPROVAL_REQUIRED');

      // Request + Approve -> succeeds
      const req = await approvals.requestApproval({
        tenantId: 'TENANT_A',
        requesterId: mgrCtx.userId,
        runId,
        stepId: step.stepId,
        tool: step.tool,
        args: step.args,
        scope: 'step',
        orgWide: s.requiresSeparate,
        requiresSeparateApprover: s.requiresSeparate,
        reasonCode: 'APPROVAL_HIGH_RISK_TOOL',
        reason: 'Test bound execution'
      });
      await approvals.decideApproval({
        approvalId: req.approvalId,
        decision: 'APPROVED',
        ctx: approverCtx,
        comment: 'Approved'
      });

      const executed = await executor.executeAttempt({
        runId,
        step,
        ctx: mgrCtx,
        budgets: new BudgetTracker(DEFAULT_RUN_BUDGET)
      });
      assert.equal(executed.status, 'SUCCESS', `${s.tool} failed after valid approval: ${executed.errorMessage}`);
    }
  });
});
