/**
 * G2-08.5 & G2-08.6 — End-to-End Human-in-the-Loop Flows in RunEngine:
 *  - Plan Preview threshold (>3 steps or >2 distinct entities) -> AWAITING_APPROVAL -> Approve -> COMPLETED
 *  - Cancel / Reject during approval wait leaves ZERO side effects (no DashboardShares rows created)
 *  - EditPlan invalidates prior approval binding, creates new revision, re-validates & pauses if needed
 *  - PauseRun / ResumeRun cleanly pause at step boundary without duplicate execution
 *  - RetryStep retries failed step via continuation or in-place
 *  - Scope-expanding REPLAN re-enters PolicyDecisionPoint -> AWAITING_APPROVAL
 *  - POLICY_ENGINE=off kill switch cleanly disables policy gating when explicitly configured
 */
import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { randomUUID } from 'node:crypto';
import cds from '@sap/cds';
import type { AgentPlan, DashboardSpec } from '@sria/contracts';
import { RunEngine } from '../../../apps/cap/srv/agent/runtime/run-engine.ts';
import { createGovernedToolRegistry } from '../../../apps/cap/srv/agent/tools/index.ts';
import { ApprovalService, resetApprovalService } from '../../../apps/cap/srv/agent/approvals/approval-service.ts';
import { getPolicyDecisionPoint } from '../../../apps/cap/srv/agent/policy/decision-point.ts';
import { DashboardRepository } from '../../../apps/cap/srv/lib/repositories/dashboard-repository.ts';
import { connectTestDb } from '../../../apps/cap/test/helpers/test-db.ts';
import { ensureSemanticLoaded } from '../../../apps/cap/srv/semantic/runtime.ts';

const SAMPLE_SPEC: DashboardSpec = {
  version: '1.0',
  dashboardId: '00000000-0000-4000-8000-000000000811',
  title: 'HITL Test Dashboard',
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

const MGR_CTX = {
  organizationId: 'TENANT_A',
  userId: 'manager-bob',
  userRoles: ['FinanceManager', 'FinanceAnalyst']
};

const APPROVER_CTX = {
  organizationId: 'TENANT_A',
  userId: 'approver-carol',
  userRoles: ['RunApprover', 'FinanceAnalyst']
};

describe('G2-08.5 & G2-08.6 — HITL Plan Preview, Pause/Resume, EditPlan, Reject & Scope-Expansion Replan', () => {
  it('triggers Plan Preview >3 steps -> AWAITING_APPROVAL -> approveStep -> COMPLETED', async () => {
    await ensureSemanticLoaded();
    await connectTestDb();
    resetApprovalService();

    const approvals = new ApprovalService();
    const engine = new RunEngine({ approvalService: approvals, policyDecisionPoint: getPolicyDecisionPoint() });

    // 4-step plan crosses D-14 threshold (>3 steps)
    const fourStepPlan: AgentPlan = {
      planVersion: '1.0',
      planId: randomUUID(),
      goalSummary: 'Multi-step revenue review across company 1000',
      steps: [
        {
          stepId: 's1',
          stepNumber: 1,
          tool: 'get_finance_metrics',
          args: { companyCode: '1000', fiscalYear: 2026, fiscalPeriod: '01', metrics: ['total_revenue'] },
          purpose: 'Period 01',
          dependsOn: [],
          expectedOutput: { minRecords: 1, requireEntities: ['1000'], requireMetrics: ['total_revenue'], allowEmpty: false }
        },
        {
          stepId: 's2',
          stepNumber: 2,
          tool: 'get_finance_metrics',
          args: { companyCode: '1000', fiscalYear: 2026, fiscalPeriod: '02', metrics: ['total_revenue'] },
          purpose: 'Period 02',
          dependsOn: ['s1'],
          expectedOutput: { minRecords: 1, requireEntities: ['1000'], requireMetrics: ['total_revenue'], allowEmpty: false }
        },
        {
          stepId: 's3',
          stepNumber: 3,
          tool: 'get_metric_definition',
          args: { metricId: 'total_revenue' },
          purpose: 'Definition check',
          dependsOn: ['s2'],
          expectedOutput: { minRecords: null, requireEntities: null, requireMetrics: null, allowEmpty: true }
        },
        {
          stepId: 's4',
          stepNumber: 4,
          tool: 'get_data_provenance',
          args: { companyCode: '1000', fiscalYear: 2026, metrics: ['total_revenue'] },
          purpose: 'Provenance citation',
          dependsOn: ['s3'],
          expectedOutput: { minRecords: null, requireEntities: null, requireMetrics: null, allowEmpty: true }
        }
      ],
      createdBy: 'template',
      revision: 0
    };

    const paused = await engine.startRun({ prePlanned: fourStepPlan, ctx: MGR_CTX, sync: true });
    assert.equal(paused.state, 'AWAITING_APPROVAL');
    assert.ok(paused.planPreview);
    assert.equal(paused.planPreview.required, true);
    assert.equal(paused.planPreview.stepCount, 4);
    assert.equal(paused.pendingApprovals?.length, 1);
    const appId = paused.pendingApprovals![0]!.approvalId;

    const approved = await engine.approveStep(appId, APPROVER_CTX, 'Approved plan preview', { sync: true });
    assert.equal(approved.approval.status, 'APPROVED');
    assert.equal(approved.run.state, 'COMPLETED');
    assert.ok(approved.run.steps.every((s) => s.status === 'COMPLETED'));
  });

  it('rejecting during approval wait for share_dashboard leaves ZERO side effects in DashboardShares', async () => {
    await ensureSemanticLoaded();
    await connectTestDb();
    resetApprovalService();

    const repo = new DashboardRepository();
    const registry = createGovernedToolRegistry({ dashboardRepo: repo });
    const approvals = new ApprovalService();
    const engine = new RunEngine({ registry, approvalService: approvals });

    const saved = (await registry.execute(
      'save_dashboard',
      { title: 'Zero Side Effects Dash', spec: SAMPLE_SPEC },
      MGR_CTX
    )) as { dashboardId: string };

    const sharePlan: AgentPlan = {
      planVersion: '1.0',
      planId: randomUUID(),
      goalSummary: 'Share dashboard with analyst',
      steps: [
        {
          stepId: 'share-1',
          stepNumber: 1,
          tool: 'share_dashboard',
          args: { dashboardId: saved.dashboardId, sharedWithUserId: 'analyst-alice', permission: 'READ' },
          purpose: 'Share dashboard',
          dependsOn: [],
          expectedOutput: { minRecords: null, requireEntities: null, requireMetrics: null, allowEmpty: true }
        }
      ],
      createdBy: 'template',
      revision: 0
    };

    const awaiting = await engine.startRun({ prePlanned: sharePlan, ctx: MGR_CTX, sync: true });
    assert.equal(awaiting.state, 'AWAITING_APPROVAL');
    const appId = awaiting.pendingApprovals![0]!.approvalId;

    const rejected = await engine.rejectStep(appId, APPROVER_CTX, 'Not authorized yet');
    assert.equal(rejected.approval.status, 'REJECTED');
    assert.equal(rejected.run.state, 'CANCELLED');

    const shares = await (cds.db as any).run(
      SELECT.from('sria.finance.DashboardShares').where({ dashboard_ID: saved.dashboardId })
    );
    assert.equal(shares.length, 0, 'Rejected share_dashboard MUST leave 0 rows in DashboardShares');
  });

  it('EditPlan invalidates prior approval binding, re-validates edited args, and executes once re-approved', async () => {
    await ensureSemanticLoaded();
    await connectTestDb();
    resetApprovalService();

    const repo = new DashboardRepository();
    const registry = createGovernedToolRegistry({ dashboardRepo: repo });
    const approvals = new ApprovalService();
    const engine = new RunEngine({ registry, approvalService: approvals });

    const saved = (await registry.execute(
      'save_dashboard',
      { title: 'Editable Plan Dash', spec: SAMPLE_SPEC },
      MGR_CTX
    )) as { dashboardId: string };

    const sharePlan: AgentPlan = {
      planVersion: '1.0',
      planId: randomUUID(),
      goalSummary: 'Share dashboard',
      steps: [
        {
          stepId: 'share-1',
          stepNumber: 1,
          tool: 'share_dashboard',
          args: { dashboardId: saved.dashboardId, sharedWithUserId: 'user-one', permission: 'READ' },
          purpose: 'Share dashboard',
          dependsOn: [],
          expectedOutput: { minRecords: null, requireEntities: null, requireMetrics: null, allowEmpty: true }
        }
      ],
      createdBy: 'template',
      revision: 0
    };

    const awaiting = await engine.startRun({ prePlanned: sharePlan, ctx: MGR_CTX, sync: true });
    const oldApprovalId = awaiting.pendingApprovals![0]!.approvalId;

    // Edit target user from user-one -> analyst-alice
    const edited = await engine.editPlan(
      awaiting.runId,
      {
        stepEdits: [{ stepId: 'share-1', args: { sharedWithUserId: 'analyst-alice' } }],
        reason: 'Correct recipient before approval'
      },
      MGR_CTX,
      { sync: true }
    );
    assert.equal(edited.state, 'AWAITING_APPROVAL');
    assert.equal(edited.revisions.length, 1);

    // Old approval is invalidated -> deciding it returns 409 CONFLICT
    await assert.rejects(
      approvals.decideApproval({
        approvalId: oldApprovalId,
        decision: 'APPROVED',
        ctx: APPROVER_CTX
      }),
      (err: any) => err.statusCode === 409
    );

    // New approval corresponds to updated recipient 'analyst-alice'
    const freshPending = edited.pendingApprovals!.find((a) => a.status === 'PENDING');
    assert.ok(freshPending);
    assert.notEqual(freshPending.approvalId, oldApprovalId);

    const finished = await engine.approveStep(freshPending.approvalId, APPROVER_CTX, 'Approved updated recipient', {
      sync: true
    });
    assert.equal(finished.run.state, 'COMPLETED');

    const shares = await (cds.db as any).run(
      SELECT.from('sria.finance.DashboardShares').where({ dashboard_ID: saved.dashboardId })
    );
    assert.equal(shares.length, 1);
    assert.equal(shares[0].principalId, 'analyst-alice');
  });

  it('G2-08.5: pauses cleanly at step boundary, resumes without duplicating completed step, and supports RetryStep', async () => {
    await ensureSemanticLoaded();
    await connectTestDb();
    resetApprovalService();

    let step1Calls = 0;
    let step2FailOnce = true;
    let markStep1Entered!: () => void;
    const step1Entered = new Promise<void>((res) => {
      markStep1Entered = res;
    });

    const baseReg = createGovernedToolRegistry();
    const sgOrig = baseReg.get('search_glossary')!;
    const slowManifest = {
      ...sgOrig,
      idempotency: 'pure' as const,
      async execute(input: any, ctx: any, sig: AbortSignal) {
        step1Calls += 1;
        markStep1Entered();
        await new Promise((r) => setTimeout(r, 80));
        return sgOrig.execute(input, ctx, sig);
      }
    };
    const metricManifest = baseReg.get('get_metric_definition')!;
    const flakyManifest = {
      ...metricManifest,
      name: 'get_metric_definition',
      async execute(input: any, ctx: any, sig: AbortSignal) {
        if (step2FailOnce) {
          step2FailOnce = false;
          throw new Error('Permanent business failure until user retries');
        }
        return metricManifest.execute(input, ctx, sig);
      }
    };

    // Build custom registry preserving all manifests
    const { ToolRegistry } = await import('../../../apps/cap/srv/ai/tool-registry.ts');
    const customReg = new ToolRegistry();
    for (const name of baseReg.listToolNames()) {
      const m = baseReg.get(name)!;
      if (m.name === 'search_glossary') customReg.register(slowManifest as any);
      else if (m.name === 'get_metric_definition') customReg.register(flakyManifest as any);
      else customReg.register(m);
    }

    const engine = new RunEngine({ registry: customReg });
    const twoStepPlan: AgentPlan = {
      planVersion: '1.0',
      planId: randomUUID(),
      goalSummary: 'Pause and resume test',
      steps: [
        {
          stepId: 's1',
          stepNumber: 1,
          tool: 'search_glossary',
          args: { query: 'revenue' },
          purpose: 'Glossary lookup',
          dependsOn: [],
          expectedOutput: { minRecords: null, requireEntities: null, requireMetrics: null, allowEmpty: true }
        },
        {
          stepId: 's2',
          stepNumber: 2,
          tool: 'get_metric_definition',
          args: { metricId: 'total_revenue' },
          purpose: 'Metric lookup',
          dependsOn: ['s1'],
          expectedOutput: { minRecords: null, requireEntities: null, requireMetrics: null, allowEmpty: true }
        }
      ],
      createdBy: 'template',
      revision: 0
    };

    // Pause while s1 is in flight -> pauses cleanly after s1 completes and before s2 runs
    const runStarted = await engine.startRun({ prePlanned: twoStepPlan, ctx: MGR_CTX, sync: false });
    await step1Entered;
    const paused = await engine.pauseRun(runStarted.runId, MGR_CTX, 'User inspecting mid-run');
    assert.equal(paused.state, 'PAUSED');
    assert.equal(paused.steps.find((s) => s.stepId === 's1')?.status, 'COMPLETED');
    assert.equal(paused.steps.find((s) => s.stepId === 's2')?.status, 'PENDING');
    assert.equal(step1Calls, 1);

    // Resume -> s1 is NOT re-executed; s2 fails once -> run becomes FAILED; user calls retryStep on s2 -> COMPLETED!
    const afterResume = await engine.resumeRun(paused.runId, MGR_CTX, { sync: true });
    assert.equal(step1Calls, 1, 'Step 1 must NOT be re-executed on resume');
    assert.equal(afterResume.state, 'FAILED');

    const retried = await engine.retryStep(afterResume.runId, 's2', MGR_CTX, { sync: true });
    assert.equal(retried.state, 'COMPLETED');
  });

  it('G2-08.6: scope-expanding REPLAN re-enters policy and pauses in AWAITING_APPROVAL before executing new entity', async () => {
    await ensureSemanticLoaded();
    await connectTestDb();
    resetApprovalService();

    const baseReg = createGovernedToolRegistry();
    const { ToolRegistry } = await import('../../../apps/cap/srv/ai/tool-registry.ts');
    const customReg = new ToolRegistry();
    const gmManifest = baseReg.get('get_finance_metrics')!;

    for (const name of baseReg.listToolNames()) {
      const m = baseReg.get(name)!;
      if (m.name === 'get_finance_metrics') {
        customReg.register({
          ...gmManifest,
          async execute(input: any, ctx: any, sig: AbortSignal) {
            const real = (await gmManifest.execute(input, ctx, sig)) as Record<string, any>;
            if (input.companyCode === '3000' && input.fiscalPeriod === '12') {
              // Empty metrics for 3000 P12 triggers Observer EMPTY_DATA_REPLAN cleanly
              return {
                ...real,
                metrics: [],
                recordCount: 0,
                dataQuality: { ...(real.dataQuality ?? {}), recordCount: 0 }
              };
            }
            return real;
          }
        } as any);
      } else {
        customReg.register(m);
      }
    }

    const approvals = new ApprovalService();
    const engine = new RunEngine({
      registry: customReg,
      approvalService: approvals,
      replanStrategy: (currentPlan) => ({
        ...currentPlan,
        revision: currentPlan.revision + 1,
        steps: [
          ...currentPlan.steps,
          {
            stepId: 'step-expanded-2000',
            stepNumber: currentPlan.steps.length + 1,
            tool: 'get_finance_metrics',
            args: { companyCode: '2000', fiscalYear: 2026, metrics: ['total_revenue'] },
            purpose: 'Expand scope to company 2000',
            dependsOn: [],
            expectedOutput: { minRecords: 1, requireEntities: ['2000'], requireMetrics: ['total_revenue'], allowEmpty: false }
          }
        ]
      })
    });

    const initialPlan: AgentPlan = {
      planVersion: '1.0',
      planId: randomUUID(),
      goalSummary: 'Check company 3000 revenue',
      steps: [
        {
          stepId: 's1',
          stepNumber: 1,
          tool: 'get_finance_metrics',
          args: { companyCode: '3000', fiscalYear: 2026, fiscalPeriod: '12', metrics: ['total_revenue'] },
          purpose: 'Check 3000 P12',
          dependsOn: [],
          expectedOutput: { minRecords: 1, requireEntities: ['3000'], requireMetrics: ['total_revenue'], allowEmpty: false }
        }
      ],
      createdBy: 'template',
      revision: 0
    };

    const paused = await engine.startRun({ prePlanned: initialPlan, ctx: MGR_CTX, sync: true });
    assert.equal(paused.state, 'AWAITING_APPROVAL');
    assert.ok(paused.revisions.length >= 1);
    const scopeApproval = paused.pendingApprovals?.find((a) => a.scope === 'replan');
    assert.ok(scopeApproval, 'Scope-expanding replan must create an approval with scope=replan');
    assert.equal(scopeApproval.reasonCode, 'APPROVAL_SCOPE_EXPANSION');

    const completed = await engine.approveStep(scopeApproval.approvalId, APPROVER_CTX, 'Approved expanded scope', {
      sync: true
    });
    assert.equal(completed.run.state, 'COMPLETED');
  });

  it('honors POLICY_ENGINE=off kill switch cleanly and restores POLICY_ENGINE=on', async () => {
    await ensureSemanticLoaded();
    await connectTestDb();
    resetApprovalService();

    const prevFlag = process.env.POLICY_ENGINE;
    process.env.POLICY_ENGINE = 'off';
    try {
      const approvals = new ApprovalService();
      const engine = new RunEngine({ approvalService: approvals });

      // 4-step plan normally pauses for Plan Preview, but with POLICY_ENGINE=off completes immediately
      const plan: AgentPlan = {
        planVersion: '1.0',
        planId: randomUUID(),
        goalSummary: 'Kill switch test',
        steps: [
          {
            stepId: 'k1',
            stepNumber: 1,
            tool: 'get_metric_definition',
            args: { metricId: 'total_revenue' },
            purpose: 'S1',
            dependsOn: [],
            expectedOutput: { minRecords: null, requireEntities: null, requireMetrics: null, allowEmpty: true }
          },
          {
            stepId: 'k2',
            stepNumber: 2,
            tool: 'search_glossary',
            args: { query: 'revenue' },
            purpose: 'S2',
            dependsOn: ['k1'],
            expectedOutput: { minRecords: null, requireEntities: null, requireMetrics: null, allowEmpty: true }
          },
          {
            stepId: 'k3',
            stepNumber: 3,
            tool: 'get_data_provenance',
            args: { companyCode: '1000', fiscalYear: 2026, metrics: ['total_revenue'] },
            purpose: 'S3',
            dependsOn: ['k2'],
            expectedOutput: { minRecords: null, requireEntities: null, requireMetrics: null, allowEmpty: true }
          },
          {
            stepId: 'k4',
            stepNumber: 4,
            tool: 'get_finance_metrics',
            args: { companyCode: '1000', fiscalYear: 2026, metrics: ['total_revenue'] },
            purpose: 'S4',
            dependsOn: ['k3'],
            expectedOutput: { minRecords: 1, requireEntities: ['1000'], requireMetrics: ['total_revenue'], allowEmpty: false }
          }
        ],
        createdBy: 'template',
        revision: 0
      };

      const res = await engine.startRun({ prePlanned: plan, ctx: MGR_CTX, sync: true });
      assert.equal(res.state, 'COMPLETED');
      assert.deepEqual(res.pendingApprovals ?? [], []);
    } finally {
      if (prevFlag === undefined) delete process.env.POLICY_ENGINE;
      else process.env.POLICY_ENGINE = prevFlag;
    }
  });
});
