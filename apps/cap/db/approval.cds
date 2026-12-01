namespace sria.finance;

using { cuid, managed } from '@sap/cds/common';

/**
 * G2-08 Bound Approval Requests & Policy Decision Audit Trail (Decisions D-14 & D-15).
 *
 * Security invariants:
 *  - Every ApprovalRequest is cryptographically bound to:
 *      (tenantId, runId, stepId, tool, argsHash, requesterId, expiresAt)
 *  - Expiry always fails closed (EXPIRED / CANCELLED, never auto-approved).
 *  - Organization-wide actions (`orgWide = true`) enforce separation of duties
 *    between `requesterId` and `decidedBy` (Decision D-15).
 */
entity ApprovalRequests : cuid, managed {
  tenantId                 : String(100) not null;
  requesterId              : String(100) not null;
  runId                    : String(64) not null;
  stepId                   : String(64) not null;
  tool                     : String(80) not null;
  argsHash                 : String(64) not null;
  argsRedactedJson         : LargeString not null;
  scope                    : String(24) not null; // step | plan_preview | replan
  orgWide                  : Boolean not null default false;
  requiresSeparateApprover : Boolean not null default false;
  reasonCode               : String(60) not null;
  reason                   : String(500) not null;
  status                   : String(20) not null default 'PENDING'; // PENDING | APPROVED | REJECTED | EXPIRED | CANCELLED
  decidedBy                : String(100);
  deciderRoles             : String(200);
  comment                  : String(500);
  expiresAt                : Timestamp not null;
  decidedAt                : Timestamp;
  consumedAt               : Timestamp;
}

/**
 * Append-only audit log recording EVERY policy evaluation (ALLOW, REQUIRE_APPROVAL, DENY)
 * with its deterministic reasonCode and ruleId.
 */
entity PolicyAuditLogs : cuid {
  tenantId        : String(100) not null;
  userId          : String(100) not null;
  runId           : String(64);
  stepId          : String(64) not null;
  tool            : String(80) not null;
  environmentTier : String(20) not null;
  decision        : String(24) not null; // ALLOW | REQUIRE_APPROVAL | DENY
  reasonCode      : String(60) not null;
  reason          : String(500) not null;
  policyRuleId    : String(80) not null;
  ts              : Timestamp not null;
}

