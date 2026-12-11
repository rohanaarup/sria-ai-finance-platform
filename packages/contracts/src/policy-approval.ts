/**
 * Policy Engine & Human-in-the-Loop Approval Contracts (G2-08, Decisions D-14 & D-15).
 *
 * Defines strict shared schemas for:
 *  - Typed policy decisions (`ALLOW` | `REQUIRE_APPROVAL` | `DENY`) & reason codes
 *  - Plan preview summary (steps, tools, entities/data touched, estimated duration/cost, changes)
 *  - Persisted ApprovalRequests bound to `(runId, stepId, canonicalArgsHash, requesterId, expiresAt)`
 *  - Plan edit payload & policy audit records
 */
import { z } from 'zod';
import { ToolApprovalEnum, ToolDataClassEnum, ToolRiskEnum } from './tool-manifest.js';

export const PolicyDecisionEnum = z.enum(['ALLOW', 'REQUIRE_APPROVAL', 'DENY']);
export type PolicyDecision = z.infer<typeof PolicyDecisionEnum>;

export const POLICY_REASON_CODES = [
  'ALLOW_READ_LOW_RISK',
  'ALLOW_ANALYTIC_LOW_RISK',
  'ALLOW_PRESENTATION_LOCAL',
  'ALLOW_PERSIST_WORKSPACE',
  'ALLOW_PROVISIONAL_READ',
  'ALLOW_CAPABILITY_ENABLED',
  'APPROVAL_SENSITIVE_SHARE',
  'APPROVAL_SENSITIVE_DELETE',
  'APPROVAL_SENSITIVE_EXPORT',
  'APPROVAL_ORG_WIDE_PUBLISH',
  'APPROVAL_PLAN_PREVIEW_THRESHOLD',
  'APPROVAL_SCOPE_EXPANSION',
  'APPROVAL_HIGH_RISK_TOOL',
  'APPROVAL_ELEVATED_TIER',
  'APPROVAL_CAPABILITY_EXTERNAL_WRITE',
  'DENY_SAP_WRITE_BACK',
  'DENY_EXTERNAL_EXFILTRATION',
  'DENY_UNREGISTERED_TOOL',
  'DENY_ROLE_INSUFFICIENT',
  'DENY_ENTITY_UNAUTHORIZED',
  'DENY_COST_CEILING',
  'DENY_CAPABILITY_OFF',
  'DENY_POLICY_DEFAULT'
] as const;

export const PolicyReasonCodeEnum = z.enum(POLICY_REASON_CODES);
export type PolicyReasonCode = z.infer<typeof PolicyReasonCodeEnum>;

export const PolicyDecisionRecordSchema = z.object({
  ruleId: z.string(),
  runId: z.string().optional(),
  stepId: z.string(),
  tool: z.string(),
  decision: PolicyDecisionEnum,
  reasonCode: PolicyReasonCodeEnum,
  reason: z.string(),
  orgWide: z.boolean().default(false),
  requiresSeparateApprover: z.boolean().default(false),
  environmentTier: z.enum(['mock', 'local', 'pilot', 'production']),
  risk: ToolRiskEnum.optional(),
  dataClass: ToolDataClassEnum.optional(),
  approvalRequirement: ToolApprovalEnum.optional(),
  ts: z.string()
}).strict();
export type PolicyDecisionRecord = z.infer<typeof PolicyDecisionRecordSchema>;

export const RunApprovalStatusEnum = z.enum(['PENDING', 'APPROVED', 'REJECTED', 'EXPIRED', 'CANCELLED']);
export type RunApprovalStatus = z.infer<typeof RunApprovalStatusEnum>;

export const ApprovalScopeEnum = z.enum(['step', 'plan_preview', 'replan']);
export type ApprovalScope = z.infer<typeof ApprovalScopeEnum>;

export const ApprovalRequestViewSchema = z.object({
  approvalId: z.string(),
  runId: z.string(),
  stepId: z.string(),
  tool: z.string(),
  argsHash: z.string(),
  argsRedacted: z.record(z.string(), z.unknown()).default({}),
  scope: ApprovalScopeEnum,
  orgWide: z.boolean(),
  requiresSeparateApprover: z.boolean(),
  reasonCode: PolicyReasonCodeEnum,
  reason: z.string(),
  status: RunApprovalStatusEnum,
  requesterId: z.string(),
  decidedBy: z.string().nullable(),
  comment: z.string().nullable(),
  expiresAt: z.string(),
  decidedAt: z.string().nullable(),
  createdAt: z.string()
}).strict();
export type ApprovalRequestView = z.infer<typeof ApprovalRequestViewSchema>;

export const PlanPreviewStepSchema = z.object({
  stepId: z.string(),
  stepNumber: z.number().int().positive(),
  tool: z.string(),
  purpose: z.string(),
  risk: ToolRiskEnum,
  dataClass: ToolDataClassEnum,
  decision: PolicyDecisionEnum,
  reasonCode: PolicyReasonCodeEnum,
  entities: z.array(z.string()),
  metrics: z.array(z.string()),
  mutatesState: z.boolean(),
  estimatedDurationMs: z.number().int().nonnegative()
}).strict();
export type PlanPreviewStep = z.infer<typeof PlanPreviewStepSchema>;

export const PlanPreviewViewSchema = z.object({
  required: z.boolean(),
  reasonCode: PolicyReasonCodeEnum.nullable(),
  reason: z.string(),
  stepCount: z.number().int().nonnegative(),
  distinctEntities: z.array(z.string()),
  metricsTouched: z.array(z.string()),
  estimatedDurationMs: z.number().int().nonnegative(),
  estimatedCostUsd: z.number().nonnegative(),
  whatChanges: z.array(z.string()),
  steps: z.array(PlanPreviewStepSchema)
}).strict();
export type PlanPreviewView = z.infer<typeof PlanPreviewViewSchema>;

export const PlanEditPatchSchema = z.object({
  stepEdits: z.array(z.object({
    stepId: z.string().min(1),
    args: z.record(z.string(), z.unknown())
  }).strict()).min(1).max(20),
  reason: z.string().max(300).optional()
}).strict();
export type PlanEditPatch = z.infer<typeof PlanEditPatchSchema>;
