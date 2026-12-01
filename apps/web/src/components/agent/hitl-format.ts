import type {
  ApprovalRequestView,
  AgentRunView,
  PlanEditPatch,
  PlanPreviewView,
  RunApprovalStatus,
} from '@sria/contracts';

/**
 * Pure formatting and validation helpers for G2-08 Plan Preview,
 * Bound Approval Cards, Approval Inbox, and Accessible Run Controls.
 * Imported cleanly in Node tests without JSX transforms.
 */

export function formatCostUsd(costUsd: number): string {
  if (!Number.isFinite(costUsd) || costUsd <= 0) return '$0.00';
  if (costUsd < 0.01) return `<$0.01`;
  return `$${costUsd.toFixed(2)}`;
}

export function formatDurationEstimate(durationMs: number): string {
  if (!Number.isFinite(durationMs) || durationMs <= 0) return '<1s';
  if (durationMs < 1000) return `${Math.round(durationMs)}ms`;
  return `~${Math.max(1, Math.round(durationMs / 1000))}s`;
}

export function formatRemainingTtl(expiresAt: string, nowMs = Date.now()): {
  expired: boolean;
  label: string;
} {
  const exp = Date.parse(expiresAt);
  if (!Number.isFinite(exp)) return { expired: true, label: 'Invalid expiry' };
  const diff = exp - nowMs;
  if (diff <= 0) return { expired: true, label: 'Expired (fail-safe cancel)' };
  const mins = Math.floor(diff / 60_000);
  const secs = Math.floor((diff % 60_000) / 1000);
  if (mins > 0) return { expired: false, label: `${mins}m ${secs}s left` };
  return { expired: false, label: `${secs}s left` };
}

export function approvalStatusLabel(status: RunApprovalStatus): string {
  switch (status) {
    case 'PENDING':
      return 'Pending Review';
    case 'APPROVED':
      return 'Approved';
    case 'REJECTED':
      return 'Rejected';
    case 'EXPIRED':
      return 'Expired';
    case 'CANCELLED':
      return 'Cancelled';
  }
}

export function buildWaitingAnnouncement(
  run: Pick<AgentRunView, 'state' | 'pausedReason' | 'pendingApprovals'>
): string {
  if (run.state === 'AWAITING_APPROVAL') {
    const count = run.pendingApprovals?.length ?? 1;
    const first = run.pendingApprovals?.[0];
    if (first) {
      return `Run paused waiting for human approval (${count} pending): ${first.tool} — ${first.reason}`;
    }
    return 'Run paused waiting for human approval before executing restricted steps.';
  }
  if (run.state === 'AWAITING_USER') {
    return 'Run paused waiting for your clarification before planning continues.';
  }
  if (run.state === 'PAUSED') {
    return `Run paused cleanly at step boundary.${run.pausedReason ? ` ${run.pausedReason}` : ''}`;
  }
  return '';
}

export function summarizePlanPreviewChanges(preview: PlanPreviewView): string[] {
  if (preview.whatChanges && preview.whatChanges.length > 0) {
    return preview.whatChanges;
  }
  const gatedOrWrite = preview.steps.filter((s) => s.decision === 'REQUIRE_APPROVAL' || s.mutatesState);
  if (gatedOrWrite.length === 0) {
    return ['Read-only data & analytics queries; no dashboards or SAP records modified.'];
  }
  return gatedOrWrite.map((s) => `${s.tool}: ${s.purpose}`);
}

export function buildSingleStepEditPatch(
  stepId: string,
  companyCode: string,
  fiscalYear: number,
  reason = 'Edited parameters in Plan Preview'
): PlanEditPatch {
  return {
    stepEdits: [
      {
        stepId,
        args: {
          ...(companyCode.trim() ? { companyCode: companyCode.trim() } : {}),
          ...(Number.isInteger(fiscalYear) ? { fiscalYear } : {}),
        },
      },
    ],
    reason,
  };
}

export function filterInboxApprovals(
  approvals: readonly ApprovalRequestView[],
  filter: 'PENDING' | 'ALL'
): ApprovalRequestView[] {
  if (filter === 'PENDING') {
    return approvals.filter((a) => a.status === 'PENDING');
  }
  return [...approvals];
}
