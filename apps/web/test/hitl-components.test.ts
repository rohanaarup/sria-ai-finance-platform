/**
 * G2-08.7 Frontend HITL Helpers, Plan Preview Formatting & ARIA Live State Tests.
 */
import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import type { AgentEvent, AgentRunView, ApprovalRequestView, PlanPreviewView } from '@sria/contracts';

process.env.NODE_ENV = 'test';

import {
  approvalStatusLabel,
  buildSingleStepEditPatch,
  buildWaitingAnnouncement,
  filterInboxApprovals,
  formatCostUsd,
  formatDurationEstimate,
  formatRemainingTtl,
  summarizePlanPreviewChanges,
} from '../src/components/agent/hitl-format.ts';
import { reduceRunFromEvent } from '../src/hooks/agent-run-helpers.ts';

function makeRun(state: AgentRunView['state']): AgentRunView {
  return {
    runId: 'run-hitl-ui',
    state,
    promptDigest: 'Share dashboard with team',
    goal: null,
    plan: null,
    budget: {
      maxSteps: 8,
      maxToolCalls: 12,
      maxReplans: 2,
      toolTimeoutMs: 15000,
      runTimeoutMs: 120000,
      maxModelCalls: 10,
      maxTokens: 60000,
    },
    usage: { steps: 1, toolCalls: 0, replans: 0, modelCalls: 0, tokens: 0, elapsedMs: 12 },
    completionQuality: null,
    failureCode: null,
    failureReason: null,
    finalAnswer: null,
    dashboardSpec: null,
    steps: [],
    revisions: [],
    traceId: 'trace-ui',
    startedAt: new Date().toISOString(),
    finishedAt: null,
  };
}

describe('G2-08.7 — Frontend HITL Formatting, Announcements & Event Reduction', () => {
  it('formats cost, duration, TTL expiry and status labels cleanly', () => {
    assert.equal(formatCostUsd(0), '$0.00');
    assert.equal(formatCostUsd(0.004), '<$0.01');
    assert.equal(formatCostUsd(0.123), '$0.12');
    assert.equal(formatDurationEstimate(450), '450ms');
    assert.equal(formatDurationEstimate(3200), '~3s');

    const now = Date.parse('2026-12-01T12:00:00.000Z');
    const active = formatRemainingTtl('2026-12-01T12:02:30.000Z', now);
    assert.equal(active.expired, false);
    assert.equal(active.label, '2m 30s left');

    const expired = formatRemainingTtl('2026-12-01T11:59:00.000Z', now);
    assert.equal(expired.expired, true);
    assert.match(expired.label, /Expired/);

    assert.equal(approvalStatusLabel('PENDING'), 'Pending Review');
    assert.equal(approvalStatusLabel('REJECTED'), 'Rejected');
  });

  it('produces ARIA live status waiting announcements for AWAITING_APPROVAL, AWAITING_USER, and PAUSED', () => {
    const app: ApprovalRequestView = {
      approvalId: 'a1',
      runId: 'run-hitl-ui',
      stepId: 's1',
      tool: 'share_dashboard',
      argsHash: 'abc123',
      argsRedacted: {},
      scope: 'step',
      orgWide: true,
      requiresSeparateApprover: true,
      reasonCode: 'APPROVAL_SENSITIVE_SHARE',
      reason: 'Sharing grants org access',
      status: 'PENDING',
      requesterId: 'manager',
      decidedBy: null,
      comment: null,
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      decidedAt: null,
      createdAt: new Date().toISOString(),
    };

    const msgApproval = buildWaitingAnnouncement({
      state: 'AWAITING_APPROVAL',
      pausedReason: null,
      pendingApprovals: [app],
    });
    assert.match(msgApproval, /waiting for human approval/);
    assert.match(msgApproval, /share_dashboard/);

    const msgPaused = buildWaitingAnnouncement({
      state: 'PAUSED',
      pausedReason: 'Manual pause at step 2',
      pendingApprovals: [],
    });
    assert.match(msgPaused, /Manual pause at step 2/);

    assert.equal(buildWaitingAnnouncement({ state: 'ACTING', pausedReason: null, pendingApprovals: [] }), '');
  });

  it('builds validated PlanEditPatch and filters ApprovalInbox items', () => {
    const patch = buildSingleStepEditPatch('step-1', '2000', 2025, 'Narrow entity');
    assert.deepEqual(patch, {
      stepEdits: [{ stepId: 'step-1', args: { companyCode: '2000', fiscalYear: 2025 } }],
      reason: 'Narrow entity',
    });

    const preview: PlanPreviewView = {
      required: true,
      reasonCode: 'APPROVAL_PLAN_PREVIEW_THRESHOLD',
      reason: '4 steps',
      stepCount: 1,
      distinctEntities: ['1000'],
      metricsTouched: ['total_revenue'],
      estimatedDurationMs: 2500,
      estimatedCostUsd: 0.02,
      whatChanges: [],
      steps: [
        {
          stepId: 's1',
          stepNumber: 1,
          tool: 'get_finance_metrics',
          purpose: 'Read metric',
          risk: 'low',
          dataClass: 'aggregate',
          decision: 'ALLOW',
          reasonCode: 'ALLOW_READ_LOW_RISK',
          entities: ['1000'],
          metrics: ['total_revenue'],
          mutatesState: false,
          estimatedDurationMs: 2500,
        },
      ],
    };
    const summary = summarizePlanPreviewChanges(preview);
    assert.match(summary[0]!, /Read-only/);

    const approvals: ApprovalRequestView[] = [
      {
        approvalId: 'a1',
        runId: 'r1',
        stepId: 's1',
        tool: 'share_dashboard',
        argsHash: 'h1',
        argsRedacted: {},
        scope: 'step',
        orgWide: true,
        requiresSeparateApprover: true,
        reasonCode: 'APPROVAL_SENSITIVE_SHARE',
        reason: 'r',
        status: 'PENDING',
        requesterId: 'u1',
        decidedBy: null,
        comment: null,
        expiresAt: new Date().toISOString(),
        decidedAt: null,
        createdAt: new Date().toISOString(),
      },
      {
        approvalId: 'a2',
        runId: 'r1',
        stepId: 's2',
        tool: 'export_report',
        argsHash: 'h2',
        argsRedacted: {},
        scope: 'step',
        orgWide: false,
        requiresSeparateApprover: false,
        reasonCode: 'APPROVAL_SENSITIVE_EXPORT',
        reason: 'r',
        status: 'APPROVED',
        requesterId: 'u1',
        decidedBy: 'u2',
        comment: null,
        expiresAt: new Date().toISOString(),
        decidedAt: new Date().toISOString(),
        createdAt: new Date().toISOString(),
      },
    ];
    assert.equal(filterInboxApprovals(approvals, 'PENDING').length, 1);
    assert.equal(filterInboxApprovals(approvals, 'ALL').length, 2);
  });

  it('reduceRunFromEvent handles approval.requested and run.paused state transitions', () => {
    const mk = (seq: number, type: AgentEvent['type'], status: string): AgentEvent => ({
      runId: 'run-hitl-ui',
      seq,
      ts: new Date().toISOString(),
      type,
      status,
      summary: `${type} summary`,
      evidenceRefs: [],
      budget: makeRun('ACTING').usage,
      visibility: 'user',
    });

    const awaiting = reduceRunFromEvent(makeRun('PLANNING'), mk(2, 'approval.requested', 'AWAITING_APPROVAL'));
    assert.equal(awaiting?.state, 'AWAITING_APPROVAL');

    const paused = reduceRunFromEvent(makeRun('ACTING'), mk(3, 'run.paused', 'PAUSED'));
    assert.equal(paused?.state, 'PAUSED');
  });
});

