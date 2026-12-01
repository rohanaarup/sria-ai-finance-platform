/**
 * Bound Approval Verification (G2-08.3, Decisions D-14 & D-15).
 *
 * Every ApprovalRequest is cryptographically bound to:
 *  - tenantId
 *  - runId
 *  - stepId (or '__PLAN_PREVIEW__' for whole-plan preview approvals)
 *  - tool
 *  - canonicalArgsHash = sha256(canonicalJson(args))
 *  - requesterId
 *  - expiresAt (always fails closed on expiry)
 *  - D-15 separation of duties: orgWide actions enforce decidedBy !== requesterId
 */
import { createHash } from 'node:crypto';
import type { ApprovalRequestView } from '@sria/contracts';
import { canonicalJson } from '../runtime/idempotency.ts';

export const PLAN_PREVIEW_STEP_ID = '__PLAN_PREVIEW__';
export const PLAN_PREVIEW_TOOL = '__plan_preview__';

export function computeArgsHash(args: unknown): string {
  return createHash('sha256').update(canonicalJson(args)).digest('hex');
}

export interface StoredApprovalRecord extends ApprovalRequestView {
  tenantId: string;
  deciderRoles: string | null;
  consumedAt: string | null;
}

export interface ExpectedApprovalBinding {
  tenantId: string;
  runId: string;
  stepId: string;
  tool: string;
  args: unknown;
  requesterId: string;
  nowMs?: number;
}

export interface BindingVerificationResult {
  valid: boolean;
  reasonCode:
    | 'OK'
    | 'TENANT_MISMATCH'
    | 'NOT_APPROVED'
    | 'EXPIRED'
    | 'RUN_MISMATCH'
    | 'STEP_MISMATCH'
    | 'TOOL_MISMATCH'
    | 'ARGS_HASH_MISMATCH'
    | 'REQUESTER_MISMATCH'
    | 'SEPARATE_APPROVER_REQUIRED';
  reason: string;
}

export function verifyApprovalBinding(
  approval: StoredApprovalRecord,
  expected: ExpectedApprovalBinding
): BindingVerificationResult {
  if (approval.tenantId !== expected.tenantId) {
    return {
      valid: false,
      reasonCode: 'TENANT_MISMATCH',
      reason: 'Approval belongs to a different tenant.'
    };
  }

  const nowMs = expected.nowMs ?? Date.now();
  const expiresMs = Date.parse(approval.expiresAt);
  if (!Number.isFinite(expiresMs) || nowMs >= expiresMs) {
    return {
      valid: false,
      reasonCode: 'EXPIRED',
      reason: 'Approval has expired and cannot be executed (fail closed).'
    };
  }

  if (approval.status !== 'APPROVED') {
    return {
      valid: false,
      reasonCode: 'NOT_APPROVED',
      reason: `Approval status is "${approval.status}", not APPROVED.`
    };
  }

  if (approval.runId !== expected.runId) {
    return {
      valid: false,
      reasonCode: 'RUN_MISMATCH',
      reason: 'Approval replay across runs is forbidden.'
    };
  }

  if (approval.stepId !== expected.stepId) {
    return {
      valid: false,
      reasonCode: 'STEP_MISMATCH',
      reason: 'Approval is bound to a different stepId.'
    };
  }

  if (approval.tool !== expected.tool) {
    return {
      valid: false,
      reasonCode: 'TOOL_MISMATCH',
      reason: `Approval is bound to tool "${approval.tool}", not "${expected.tool}".`
    };
  }

  const expectedHash = computeArgsHash(expected.args);
  if (approval.argsHash !== expectedHash) {
    return {
      valid: false,
      reasonCode: 'ARGS_HASH_MISMATCH',
      reason: 'Tool arguments changed after approval; re-approval is required.'
    };
  }

  if (approval.requesterId !== expected.requesterId) {
    return {
      valid: false,
      reasonCode: 'REQUESTER_MISMATCH',
      reason: 'Approval cannot be replayed by another requester.'
    };
  }

  if (approval.requiresSeparateApprover || approval.orgWide) {
    if (!approval.decidedBy || approval.decidedBy === approval.requesterId) {
      return {
        valid: false,
        reasonCode: 'SEPARATE_APPROVER_REQUIRED',
        reason: 'Organization-wide sensitive actions require an independent approver (Decision D-15).'
      };
    }
  }

  return {
    valid: true,
    reasonCode: 'OK',
    reason: 'Approval binding verified.'
  };
}

