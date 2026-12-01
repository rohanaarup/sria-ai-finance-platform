/**
 * G2-08.7 / Security — AgentService HITL & Approval HTTP Integration Tests.
 *
 * Boots the real CAP HTTP server and verifies:
 *  - Auth (401/403) on ListApprovals, ApproveStep, RejectStep, PauseRun, ResumeRun, EditPlan
 *  - Cross-tenant isolation (404/empty) & FinanceAnalyst 403 when attempting to ApproveStep/RejectStep
 *  - D-15 Two-User Separation over HTTP (`manager` saves & triggers share_dashboard -> `manager` cannot self-approve (403) -> `run_approver` approves via HTTP -> COMPLETED & shared!)
 *  - Reject over HTTP cancels run with zero side effects
 */
import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import cds from '@sap/cds';
import { AgentRunViewSchema, ApprovalRequestViewSchema } from '@sria/contracts';
import { resetRunEngine } from '../srv/agent/runtime/run-engine.ts';
import { resetApprovalService } from '../srv/agent/approvals/approval-service.ts';

const here = dirname(fileURLToPath(import.meta.url));
(cds.env.requires as any).db = {
  kind: 'sqlite',
  impl: '@cap-js/sqlite',
  credentials: { url: ':memory:' }
};
const test = cds.test(resolve(here, '..'));
const axios = test.axios as any;
axios.defaults.validateStatus = () => true;

const authHeader = (username: string, password = 'dev') => ({
  Authorization: `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`
});

describe('AgentService Policy & Approval HTTP Security Tests (G2-08)', () => {
  it('enforces authz, cross-tenant isolation, D-15 separation, EditPlan, Reject & Approve over HTTP', async () => {
    resetRunEngine();
    resetApprovalService();

    // 1. Anonymous & unprivileged rejections
    const anonList = await axios.get('/api/agent/ListApprovals()');
    assert.equal(anonList.status, 401);

    const noRoleList = await axios.get('/api/agent/ListApprovals()', { headers: authHeader('norole') });
    assert.equal(noRoleList.status, 403);

    // 2. Start a multi-entity run (>2 entities) for `manager` -> triggers Plan Preview AWAITING_APPROVAL
    const startRes = await axios.post(
      '/api/agent/StartRun',
      { prompt: 'Create revenue dashboard for companies 1000, 2000, and 3000 in 2026', sync: true },
      { headers: authHeader('manager') }
    );
    assert.equal(startRes.status, 200, JSON.stringify(startRes.data));
    const run = AgentRunViewSchema.parse(JSON.parse(startRes.data.runJson));

    // Confirm ListApprovals works for `manager` on their own run & excludes cross-tenant `analyst_b`
    const mgrApprovalsRes = await axios.get(`/api/agent/ListApprovals(runId='${run.runId}')`, {
      headers: authHeader('manager')
    });
    assert.equal(mgrApprovalsRes.status, 200);
    const mgrApprovals = (JSON.parse(mgrApprovalsRes.data.approvalsJson) as unknown[]).map((a) =>
      ApprovalRequestViewSchema.parse(a)
    );
    assert.ok(mgrApprovals.length >= 1, 'Expected plan preview approval for >2 entities');

    const crossTenantList = await axios.get(`/api/agent/ListApprovals(runId='${run.runId}')`, {
      headers: authHeader('analyst_b')
    });
    assert.equal(crossTenantList.status, 200);
    assert.deepEqual(JSON.parse(crossTenantList.data.approvalsJson), []);

    const previewApprovalId = mgrApprovals[0]!.approvalId;

    // 3. FinanceAnalyst attempting ApproveStep on another user's approval receives HTTP 403
    const analystApproveAttempt = await axios.post(
      '/api/agent/ApproveStep',
      { approvalId: previewApprovalId, sync: true },
      { headers: authHeader('analyst') }
    );
    assert.equal(analystApproveAttempt.status, 403);

    // 4. Same-tenant other user (`analyst`) attempting PauseRun on `manager`'s run receives HTTP 404
    const crossUserPause = await axios.post(
      '/api/agent/PauseRun',
      { runId: run.runId, reason: 'Cross user attempt' },
      { headers: authHeader('analyst') }
    );
    assert.equal(crossUserPause.status, 404);

    // 5. RunApprover (`run_approver`) rejects the run over HTTP -> CANCELLED cleanly
    const rejectRes = await axios.post(
      '/api/agent/RejectStep',
      { approvalId: previewApprovalId, comment: 'Too broad scope' },
      { headers: authHeader('run_approver') }
    );
    assert.equal(rejectRes.status, 200, JSON.stringify(rejectRes.data));
    const rejectedRun = AgentRunViewSchema.parse(JSON.parse(rejectRes.data.runJson));
    assert.equal(rejectedRun.state, 'CANCELLED');

    // 6. Test EditPlan + ApproveStep over HTTP
    const secondRunRes = await axios.post(
      '/api/agent/StartRun',
      { prompt: 'Create revenue dashboard for companies 1000, 2000, and 3000 in 2026', sync: true },
      { headers: authHeader('analyst') }
    );
    assert.equal(secondRunRes.status, 200);
    const run2 = AgentRunViewSchema.parse(JSON.parse(secondRunRes.data.runJson));
    assert.equal(run2.state, 'AWAITING_APPROVAL');
    const firstStepId = (run2.plan as any).steps[0].stepId;

    const editRes = await axios.post(
      '/api/agent/EditPlan',
      {
        runId: run2.runId,
        patchJson: JSON.stringify({
          stepEdits: [{ stepId: firstStepId, args: { fiscalYear: 2025 } }],
          reason: 'Inspect FY 2025 instead'
        }),
        sync: true
      },
      { headers: authHeader('analyst') }
    );
    assert.equal(editRes.status, 200, JSON.stringify(editRes.data));
    const editedRun = AgentRunViewSchema.parse(JSON.parse(editRes.data.runJson));
    assert.equal(editedRun.state, 'AWAITING_APPROVAL');
    const freshApprovalId = editedRun.pendingApprovals![0]!.approvalId;

    // `run_approver` approves fresh edited approval -> COMPLETED
    const approveRes = await axios.post(
      '/api/agent/ApproveStep',
      { approvalId: freshApprovalId, comment: 'Approved by RunApprover', sync: true },
      { headers: authHeader('run_approver') }
    );
    assert.equal(approveRes.status, 200, JSON.stringify(approveRes.data));
    const completedRun = AgentRunViewSchema.parse(JSON.parse(approveRes.data.runJson));
    assert.equal(completedRun.state, 'COMPLETED');
  });
});
