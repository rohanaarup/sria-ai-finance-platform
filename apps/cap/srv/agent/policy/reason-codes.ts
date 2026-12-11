/**
 * Policy Reason Codes (G2-08, Decisions D-14 & D-15).
 *
 * Every ALLOW, REQUIRE_APPROVAL, and DENY emitted by PolicyDecisionPoint carries
 * a deterministic, auditable reasonCode from this catalog.
 */
import type { PolicyDecision, PolicyReasonCode } from '@sria/contracts';

export interface ReasonCodeMeta {
  code: PolicyReasonCode;
  decision: PolicyDecision;
  description: string;
}

export const REASON_CODE_CATALOG: Record<PolicyReasonCode, ReasonCodeMeta> = {
  ALLOW_READ_LOW_RISK: {
    code: 'ALLOW_READ_LOW_RISK',
    decision: 'ALLOW',
    description: 'Read-only aggregated finance/metadata tool permitted for caller role and tier.'
  },
  ALLOW_ANALYTIC_LOW_RISK: {
    code: 'ALLOW_ANALYTIC_LOW_RISK',
    decision: 'ALLOW',
    description: 'Deterministic comparative/variance/trend analytical tool permitted for caller role and tier.'
  },
  ALLOW_PRESENTATION_LOCAL: {
    code: 'ALLOW_PRESENTATION_LOCAL',
    decision: 'ALLOW',
    description: 'Local presentation transformation without external sharing or SAP mutation.'
  },
  ALLOW_PERSIST_WORKSPACE: {
    code: 'ALLOW_PERSIST_WORKSPACE',
    decision: 'ALLOW',
    description: 'Workspace dashboard save/refresh allowed in current non-production tier for authorized manager role.'
  },
  ALLOW_PROVISIONAL_READ: {
    code: 'ALLOW_PROVISIONAL_READ',
    decision: 'ALLOW',
    description: 'Provisional read-only analytics tool allowed in non-production tier (subject to Finance methodology sign-off D-11).'
  },
  ALLOW_CAPABILITY_ENABLED: {
    code: 'ALLOW_CAPABILITY_ENABLED',
    decision: 'ALLOW',
    description: 'G2-17 capability class is switched on for this tenant by a TenantAdmin and the caller holds a verified role.'
  },
  APPROVAL_CAPABILITY_EXTERNAL_WRITE: {
    code: 'APPROVAL_CAPABILITY_EXTERNAL_WRITE',
    decision: 'REQUIRE_APPROVAL',
    description: 'G2-17 draft action stages an external write; a second person must approve the exact content.'
  },
  DENY_CAPABILITY_OFF: {
    code: 'DENY_CAPABILITY_OFF',
    decision: 'DENY',
    description: 'G2-17 capability class is switched off for this tenant (default) or no switch table is available.'
  },
  APPROVAL_SENSITIVE_SHARE: {
    code: 'APPROVAL_SENSITIVE_SHARE',
    decision: 'REQUIRE_APPROVAL',
    description: 'Sharing a financial dashboard grants access to another user/audience and requires bound human approval (D-14/D-15).'
  },
  APPROVAL_SENSITIVE_DELETE: {
    code: 'APPROVAL_SENSITIVE_DELETE',
    decision: 'REQUIRE_APPROVAL',
    description: 'Archiving or deleting a persisted dashboard requires bound human approval (D-14/D-15).'
  },
  APPROVAL_SENSITIVE_EXPORT: {
    code: 'APPROVAL_SENSITIVE_EXPORT',
    decision: 'REQUIRE_APPROVAL',
    description: 'Exporting structured financial report artifacts requires bound human approval (D-14).'
  },
  APPROVAL_ORG_WIDE_PUBLISH: {
    code: 'APPROVAL_ORG_WIDE_PUBLISH',
    decision: 'REQUIRE_APPROVAL',
    description: 'Organization-wide action requires independent second-person approval (D-15).'
  },
  APPROVAL_PLAN_PREVIEW_THRESHOLD: {
    code: 'APPROVAL_PLAN_PREVIEW_THRESHOLD',
    decision: 'REQUIRE_APPROVAL',
    description: 'Execution plan exceeds D-14 complexity thresholds (>3 steps or >2 distinct entities) and requires Plan Preview approval.'
  },
  APPROVAL_SCOPE_EXPANSION: {
    code: 'APPROVAL_SCOPE_EXPANSION',
    decision: 'REQUIRE_APPROVAL',
    description: 'Replan expands scope (new entities, periods, or tools) and requires fresh human approval before continuing.'
  },
  APPROVAL_HIGH_RISK_TOOL: {
    code: 'APPROVAL_HIGH_RISK_TOOL',
    decision: 'REQUIRE_APPROVAL',
    description: 'Tool manifest declares high risk or mandatory approval.'
  },
  APPROVAL_ELEVATED_TIER: {
    code: 'APPROVAL_ELEVATED_TIER',
    decision: 'REQUIRE_APPROVAL',
    description: 'Action requires explicit human approval in elevated pilot/production environment tier.'
  },
  DENY_SAP_WRITE_BACK: {
    code: 'DENY_SAP_WRITE_BACK',
    decision: 'DENY',
    description: 'SAP S/4HANA ledger write-back is prohibited and unregistered in Phase 2.'
  },
  DENY_EXTERNAL_EXFILTRATION: {
    code: 'DENY_EXTERNAL_EXFILTRATION',
    decision: 'DENY',
    description: 'Unapproved outward email, webhook, or external export tools are blocked by policy.'
  },
  DENY_UNREGISTERED_TOOL: {
    code: 'DENY_UNREGISTERED_TOOL',
    decision: 'DENY',
    description: 'Tool is not registered in the governed §11 ToolRegistry.'
  },
  DENY_ROLE_INSUFFICIENT: {
    code: 'DENY_ROLE_INSUFFICIENT',
    decision: 'DENY',
    description: 'Caller verified token lacks a required role for this tool.'
  },
  DENY_ENTITY_UNAUTHORIZED: {
    code: 'DENY_ENTITY_UNAUTHORIZED',
    decision: 'DENY',
    description: 'Caller is not authorized to access one or more requested company codes (EntityAccess D-17).'
  },
  DENY_COST_CEILING: {
    code: 'DENY_COST_CEILING',
    decision: 'DENY',
    description: 'Estimated run cost exceeds configured policy ceiling.'
  },
  DENY_POLICY_DEFAULT: {
    code: 'DENY_POLICY_DEFAULT',
    decision: 'DENY',
    description: 'Fail-closed default deny: no matching allow/approval rule in typed policy table.'
  }
};

