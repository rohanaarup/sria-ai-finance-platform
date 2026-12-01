/**
 * Persisted Approval Service (G2-08, Decisions D-14 & D-15).
 *
 * Manages lifecycle of bound `ApprovalRequests`:
 *  - Creation bound to `(tenantId, runId, stepId, tool, argsHash, requesterId, expiresAt)`
 *  - Expiry enforcement (marks `EXPIRED` fail-safe; NEVER auto-approves)
 *  - Approval / Rejection with comment, D-15 separation of duties, and AuditEvents
 *  - Verification for StepExecutor & RunEngine prior to sensitive step execution
 */
import { randomUUID } from 'node:crypto';
import type {
  ApprovalRequestView,
  ApprovalScope,
  PolicyReasonCode,
  RunApprovalStatus
} from '@sria/contracts';
import { ApprovalRequestViewSchema } from '@sria/contracts';
import { loadConfig } from '../../lib/config/app-config.ts';
import { runDb } from '../runtime/db-helper.ts';
import { redactUnknown } from '../events/event-bus.ts';
import {
  PLAN_PREVIEW_STEP_ID,
  PLAN_PREVIEW_TOOL,
  computeArgsHash,
  verifyApprovalBinding,
  type BindingVerificationResult,
  type StoredApprovalRecord
} from './binding.ts';

export class ApprovalError extends Error {
  readonly code: string;
  readonly statusCode: number;
  constructor(code: string, message: string, statusCode = 400) {
    super(message);
    this.name = 'ApprovalError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export interface ApprovalActorContext {
  organizationId: string;
  userId: string;
  userRoles: readonly string[];
}

const APPROVER_ROLES = new Set(['FinanceManager', 'RunApprover', 'TenantAdmin']);

export class ApprovalService {
  private readonly _inMem = new Map<string, StoredApprovalRecord>();

  async requestApproval(input: {
    tenantId: string;
    requesterId: string;
    runId: string;
    stepId: string;
    tool: string;
    args: unknown;
    scope: ApprovalScope;
    orgWide: boolean;
    requiresSeparateApprover: boolean;
    reasonCode: PolicyReasonCode;
    reason: string;
    ttlMs?: number;
    nowMs?: number;
  }): Promise<StoredApprovalRecord> {
    const cfg = loadConfig();
    const now = input.nowMs ?? Date.now();
    const ttl = Math.max(1000, input.ttlMs ?? cfg.policy.approvalTtlMs);
    const argsHash = computeArgsHash(input.args);

    // Reuse an existing non-expired PENDING approval with identical cryptographic binding
    const existingForRun = await this._loadRunApprovals(input.runId, input.tenantId);
    const dup = existingForRun.find(
      (a) =>
        a.status === 'PENDING' &&
        a.stepId === input.stepId &&
        a.tool === input.tool &&
        a.argsHash === argsHash &&
        a.requesterId === input.requesterId &&
        Date.parse(a.expiresAt) > now
    );
    if (dup) return dup;

    const createdAt = new Date(now).toISOString();
    const expiresAt = new Date(now + ttl).toISOString();
    const approvalId = randomUUID();
    const redactedArgs = redactUnknown(input.args) as Record<string, unknown>;

    const record: StoredApprovalRecord = {
      approvalId,
      tenantId: input.tenantId,
      requesterId: input.requesterId,
      runId: input.runId,
      stepId: input.stepId,
      tool: input.tool,
      argsHash,
      argsRedacted: redactedArgs,
      scope: input.scope,
      orgWide: input.orgWide,
      requiresSeparateApprover: input.requiresSeparateApprover,
      reasonCode: input.reasonCode,
      reason: input.reason.slice(0, 480),
      status: 'PENDING',
      decidedBy: null,
      deciderRoles: null,
      comment: null,
      expiresAt,
      decidedAt: null,
      consumedAt: null,
      createdAt
    };

    this._inMem.set(approvalId, record);

    await runDb(async (db) => {
      await db.run(
        INSERT.into('sria.finance.ApprovalRequests').entries({
          ID: approvalId,
          tenantId: record.tenantId,
          requesterId: record.requesterId,
          runId: record.runId,
          stepId: record.stepId,
          tool: record.tool,
          argsHash: record.argsHash,
          argsRedactedJson: JSON.stringify(record.argsRedacted),
          scope: record.scope,
          orgWide: record.orgWide,
          requiresSeparateApprover: record.requiresSeparateApprover,
          reasonCode: record.reasonCode,
          reason: record.reason,
          status: record.status,
          expiresAt: record.expiresAt
        })
      );
      await db.run(
        INSERT.into('sria.finance.AuditEvents').entries({
          ID: randomUUID(),
          organizationId: record.tenantId,
          workspaceId: 'policy-approvals',
          userId: record.requesterId,
          action: 'APPROVAL_REQUESTED',
          targetId: approvalId,
          sourceSystem: 'ApprovalService',
          metricVersion: 'g2-08',
          details: JSON.stringify({
            runId: record.runId,
            stepId: record.stepId,
            tool: record.tool,
            reasonCode: record.reasonCode,
            orgWide: record.orgWide,
            expiresAt: record.expiresAt
          })
        })
      );
    });

    return record;
  }

  async decideApproval(input: {
    approvalId: string;
    decision: 'APPROVED' | 'REJECTED';
    ctx: ApprovalActorContext;
    comment?: string;
    nowMs?: number;
  }): Promise<StoredApprovalRecord> {
    const rec = await this._loadById(input.approvalId, input.ctx.organizationId);
    if (!rec) {
      throw new ApprovalError('NOT_FOUND', `Approval '${input.approvalId}' not found.`, 404);
    }

    const now = input.nowMs ?? Date.now();
    if (Date.parse(rec.expiresAt) <= now) {
      await this._updateStatus(rec, 'EXPIRED', rec.decidedBy, rec.comment, rec.decidedAt);
      throw new ApprovalError(
        'APPROVAL_EXPIRED',
        `Approval '${input.approvalId}' expired at ${rec.expiresAt} and failed closed.`,
        409
      );
    }

    if (rec.status !== 'PENDING') {
      throw new ApprovalError(
        'INVALID_STATUS',
        `Approval '${input.approvalId}' is already "${rec.status}".`,
        409
      );
    }

    const hasApproverRole = input.ctx.userRoles.some((r) => APPROVER_ROLES.has(r));
    const isRequesterPrivate =
      !rec.orgWide && !rec.requiresSeparateApprover && input.ctx.userId === rec.requesterId;

    if (!hasApproverRole && !(isRequesterPrivate || input.decision === 'REJECTED' && input.ctx.userId === rec.requesterId)) {
      throw new ApprovalError(
        'AUTHZ_DENIED',
        'Insufficient role to approve this action (requires FinanceManager, RunApprover, or TenantAdmin).',
        403
      );
    }

    // Decision D-15: organization-wide / sharing / deletion require requester !== approver
    if (
      input.decision === 'APPROVED' &&
      (rec.orgWide || rec.requiresSeparateApprover) &&
      input.ctx.userId === rec.requesterId
    ) {
      throw new ApprovalError(
        'SEPARATE_APPROVER_REQUIRED',
        'Organization-wide sensitive actions cannot be self-approved (Decision D-15: requester and approver must differ).',
        403
      );
    }

    const decidedAt = new Date(now).toISOString();
    const cleanComment = input.comment ? input.comment.replace(/[<>]/g, '').trim().slice(0, 480) : null;
    await this._updateStatus(
      rec,
      input.decision,
      input.ctx.userId,
      cleanComment,
      decidedAt,
      input.ctx.userRoles.join(',')
    );

    await runDb(async (db) => {
      await db.run(
        INSERT.into('sria.finance.AuditEvents').entries({
          ID: randomUUID(),
          organizationId: rec.tenantId,
          workspaceId: 'policy-approvals',
          userId: input.ctx.userId,
          action: input.decision === 'APPROVED' ? 'APPROVAL_GRANTED' : 'APPROVAL_REJECTED',
          targetId: rec.approvalId,
          sourceSystem: 'ApprovalService',
          metricVersion: 'g2-08',
          details: JSON.stringify({
            runId: rec.runId,
            stepId: rec.stepId,
            tool: rec.tool,
            requesterId: rec.requesterId,
            decidedBy: input.ctx.userId,
            reasonCode: rec.reasonCode
          })
        })
      );
    });

    return { ...rec };
  }

  async verifyForExecution(params: {
    tenantId: string;
    runId: string;
    stepId: string;
    tool: string;
    args: unknown;
    requesterId: string;
    nowMs?: number;
  }): Promise<{ valid: boolean; approval?: StoredApprovalRecord; check: BindingVerificationResult }> {
    const now = params.nowMs ?? Date.now();
    const runApprovals = await this._loadRunApprovals(params.runId, params.tenantId);

    // Look for step-specific approvals matching this stepId (or tool)
    const candidates = runApprovals.filter(
      (a) => a.stepId === params.stepId || (a.scope === 'step' && a.tool === params.tool && a.stepId === params.stepId)
    );

    if (candidates.length === 0) {
      return {
        valid: false,
        check: {
          valid: false,
          reasonCode: 'NOT_APPROVED',
          reason: `No approval record found for step "${params.stepId}" (${params.tool}).`
        }
      };
    }

    // Prefer APPROVED records first, newest first
    const ordered = [...candidates].sort((a, b) => {
      if (a.status === 'APPROVED' && b.status !== 'APPROVED') return -1;
      if (b.status === 'APPROVED' && a.status !== 'APPROVED') return 1;
      return b.createdAt.localeCompare(a.createdAt);
    });

    let lastCheck: BindingVerificationResult = {
      valid: false,
      reasonCode: 'NOT_APPROVED',
      reason: 'No valid approval binding.'
    };

    for (const candidate of ordered) {
      // Auto-mark expired records fail-closed
      if (candidate.status === 'PENDING' && Date.parse(candidate.expiresAt) <= now) {
        await this._updateStatus(candidate, 'EXPIRED', candidate.decidedBy, candidate.comment, candidate.decidedAt);
      }

      const check = verifyApprovalBinding(candidate, {
        tenantId: params.tenantId,
        runId: params.runId,
        stepId: params.stepId,
        tool: params.tool,
        args: params.args,
        requesterId: params.requesterId,
        nowMs: now
      });

      if (check.valid) {
        return { valid: true, approval: candidate, check };
      }
      lastCheck = check;
    }

    return { valid: false, check: lastCheck };
  }

  async verifyPlanPreviewApproval(params: {
    tenantId: string;
    runId: string;
    planSignaturePayload: unknown;
    requesterId: string;
    nowMs?: number;
  }): Promise<{ valid: boolean; approval?: StoredApprovalRecord; check: BindingVerificationResult }> {
    return this.verifyForExecution({
      tenantId: params.tenantId,
      runId: params.runId,
      stepId: PLAN_PREVIEW_STEP_ID,
      tool: PLAN_PREVIEW_TOOL,
      args: params.planSignaturePayload,
      requesterId: params.requesterId,
      nowMs: params.nowMs
    });
  }

  async listApprovals(
    ctx: ApprovalActorContext,
    filter: { runId?: string; status?: RunApprovalStatus; limit?: number } = {}
  ): Promise<ApprovalRequestView[]> {
    const canSeeAllTenantApprovals = ctx.userRoles.some((r) => APPROVER_ROLES.has(r));
    const now = Date.now();
    let rows: StoredApprovalRecord[] = [];

    const dbRows = await runDb(async (db) => {
      const where: Record<string, unknown> = { tenantId: ctx.organizationId };
      if (!canSeeAllTenantApprovals) {
        where.requesterId = ctx.userId;
      }
      if (filter.runId) where.runId = filter.runId;
      if (filter.status) where.status = filter.status;

      return db.run(
        SELECT.from('sria.finance.ApprovalRequests')
          .where(where)
          .orderBy('createdAt desc')
          .limit(Math.max(1, Math.min(100, filter.limit ?? 50)))
      );
    });

    if (dbRows !== null) {
      rows = dbRows.map((r: any) => this._dbRowToRecord(r));
    } else {
      rows = [...this._inMem.values()]
        .filter((r) => {
          if (r.tenantId !== ctx.organizationId) return false;
          if (!canSeeAllTenantApprovals && r.requesterId !== ctx.userId) return false;
          if (filter.runId && r.runId !== filter.runId) return false;
          if (filter.status && r.status !== filter.status) return false;
          return true;
        })
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, filter.limit ?? 50);
    }

    // Expire any stale PENDING rows lazily on read (fail safe!)
    for (const r of rows) {
      if (r.status === 'PENDING' && Date.parse(r.expiresAt) <= now) {
        await this._updateStatus(r, 'EXPIRED', r.decidedBy, r.comment, r.decidedAt);
      }
    }

    if (filter.status) {
      rows = rows.filter((r) => r.status === filter.status);
    }

    return rows.map((r) => this._toView(r));
  }

  async getRunApprovalViews(runId: string, tenantId: string, nowMs?: number): Promise<ApprovalRequestView[]> {
    const now = nowMs ?? Date.now();
    const list = await this._loadRunApprovals(runId, tenantId);
    for (const r of list) {
      if (r.status === 'PENDING' && Date.parse(r.expiresAt) <= now) {
        await this._updateStatus(r, 'EXPIRED', r.decidedBy, r.comment, r.decidedAt);
      }
    }
    return list.map((r) => this._toView(r));
  }

  async cancelPendingForRun(
    runId: string,
    tenantId: string,
    nextStatus: 'CANCELLED' | 'EXPIRED' = 'CANCELLED'
  ): Promise<number> {
    const list = await this._loadRunApprovals(runId, tenantId);
    let count = 0;
    for (const r of list) {
      if (r.status === 'PENDING' || (nextStatus === 'CANCELLED' && r.status === 'APPROVED')) {
        await this._updateStatus(r, nextStatus, r.decidedBy, r.comment ?? `Run ${nextStatus.toLowerCase()}.`, r.decidedAt);
        count += 1;
      }
    }
    return count;
  }

  async invalidateApprovalsForSteps(
    runId: string,
    tenantId: string,
    stepIds: readonly string[],
    reason = 'Plan parameters edited; prior approval invalidated.'
  ): Promise<number> {
    const stepSet = new Set(stepIds);
    const list = await this._loadRunApprovals(runId, tenantId);
    let count = 0;
    for (const r of list) {
      if (
        (r.status === 'PENDING' || r.status === 'APPROVED') &&
        (stepSet.has(r.stepId) || r.stepId === PLAN_PREVIEW_STEP_ID)
      ) {
        await this._updateStatus(r, 'CANCELLED', r.decidedBy, reason, r.decidedAt);
        count += 1;
      }
    }
    return count;
  }

  async expireAllPending(nowMs = Date.now()): Promise<number> {
    let expired = 0;
    const dbRows = await runDb(async (db) => {
      return db.run(
        SELECT.from('sria.finance.ApprovalRequests').where({ status: 'PENDING' })
      );
    });
    const list = dbRows !== null
      ? dbRows.map((r: any) => this._dbRowToRecord(r))
      : [...this._inMem.values()].filter((r) => r.status === 'PENDING');

    for (const r of list) {
      if (Date.parse(r.expiresAt) <= nowMs) {
        await this._updateStatus(r, 'EXPIRED', r.decidedBy, 'Expired automatically (fail closed).', r.decidedAt);
        expired += 1;
      }
    }
    return expired;
  }

  private async _loadById(approvalId: string, tenantId: string): Promise<StoredApprovalRecord | null> {
    const row = await runDb(async (db) => {
      const rows = await db.run(
        SELECT.from('sria.finance.ApprovalRequests')
          .where({ ID: approvalId, tenantId })
          .limit(1)
      );
      return rows?.[0] ?? null;
    });
    if (row) {
      const rec = this._dbRowToRecord(row);
      this._inMem.set(rec.approvalId, rec);
      return rec;
    }
    const mem = this._inMem.get(approvalId);
    if (mem && mem.tenantId === tenantId) return mem;
    return null;
  }

  private async _loadRunApprovals(runId: string, tenantId: string): Promise<StoredApprovalRecord[]> {
    const dbRows = await runDb(async (db) => {
      return db.run(
        SELECT.from('sria.finance.ApprovalRequests')
          .where({ runId, tenantId })
          .orderBy('createdAt asc')
      );
    });
    if (dbRows !== null) {
      const recs = dbRows.map((r: any) => this._dbRowToRecord(r));
      for (const r of recs) this._inMem.set(r.approvalId, r);
      return recs;
    }
    return [...this._inMem.values()]
      .filter((r) => r.runId === runId && r.tenantId === tenantId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  private async _updateStatus(
    rec: StoredApprovalRecord,
    status: RunApprovalStatus,
    decidedBy: string | null,
    comment: string | null,
    decidedAt: string | null,
    deciderRoles?: string | null
  ): Promise<void> {
    rec.status = status;
    rec.decidedBy = decidedBy;
    rec.comment = comment;
    rec.decidedAt = decidedAt;
    if (deciderRoles !== undefined) rec.deciderRoles = deciderRoles;
    this._inMem.set(rec.approvalId, rec);

    await runDb(async (db) => {
      await db.run(
        UPDATE('sria.finance.ApprovalRequests')
          .set({
            status,
            decidedBy,
            comment,
            decidedAt,
            ...(deciderRoles !== undefined ? { deciderRoles } : {})
          })
          .where({ ID: rec.approvalId, tenantId: rec.tenantId })
      );
    });
  }

  private _dbRowToRecord(r: any): StoredApprovalRecord {
    return {
      approvalId: String(r.ID),
      tenantId: String(r.tenantId),
      requesterId: String(r.requesterId),
      runId: String(r.runId),
      stepId: String(r.stepId),
      tool: String(r.tool),
      argsHash: String(r.argsHash),
      argsRedacted: r.argsRedactedJson ? JSON.parse(r.argsRedactedJson) : {},
      scope: r.scope,
      orgWide: Boolean(r.orgWide),
      requiresSeparateApprover: Boolean(r.requiresSeparateApprover),
      reasonCode: r.reasonCode,
      reason: String(r.reason),
      status: r.status,
      decidedBy: r.decidedBy ?? null,
      deciderRoles: r.deciderRoles ?? null,
      comment: r.comment ?? null,
      expiresAt: r.expiresAt ? new Date(r.expiresAt).toISOString() : new Date(0).toISOString(),
      decidedAt: r.decidedAt ? new Date(r.decidedAt).toISOString() : null,
      consumedAt: r.consumedAt ? new Date(r.consumedAt).toISOString() : null,
      createdAt: r.createdAt ? new Date(r.createdAt).toISOString() : new Date().toISOString()
    };
  }

  toView(r: StoredApprovalRecord): ApprovalRequestView {
    return this._toView(r);
  }

  private _toView(r: StoredApprovalRecord): ApprovalRequestView {
    return ApprovalRequestViewSchema.parse({
      approvalId: r.approvalId,
      runId: r.runId,
      stepId: r.stepId,
      tool: r.tool,
      argsHash: r.argsHash,
      argsRedacted: r.argsRedacted,
      scope: r.scope,
      orgWide: r.orgWide,
      requiresSeparateApprover: r.requiresSeparateApprover,
      reasonCode: r.reasonCode,
      reason: r.reason,
      status: r.status,
      requesterId: r.requesterId,
      decidedBy: r.decidedBy,
      comment: r.comment,
      expiresAt: r.expiresAt,
      decidedAt: r.decidedAt,
      createdAt: r.createdAt
    });
  }
}

let sharedApprovalService: ApprovalService | undefined;

export function getApprovalService(): ApprovalService {
  if (!sharedApprovalService) {
    sharedApprovalService = new ApprovalService();
  }
  return sharedApprovalService;
}

export function resetApprovalService(): void {
  sharedApprovalService = undefined;
}

