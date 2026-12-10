/**
 * Agent Run, Budget, and State Machine Contracts (G2-05, ADR-008/009).
 *
 * Metadata and digests only: raw financial rows and chain-of-thought are NEVER
 * persisted or serialized into run records.
 */
import { z } from 'zod';
import { ContextUsedDisclosureSchema } from './context-memory.js';
import {
  ApprovalRequestViewSchema,
  PlanPreviewViewSchema,
  PolicyDecisionRecordSchema
} from './policy-approval.js';

export const RunStateEnum = z.enum([
  'CREATED',
  'UNDERSTANDING',
  'AWAITING_USER',
  'PLANNING',
  'AWAITING_APPROVAL',
  'ACTING',
  'OBSERVING',
  'REPLANNING',
  'PAUSED',
  'RESPONDING',
  'COMPLETED',
  'FAILED',
  'CANCELLED'
]);
export type RunState = z.infer<typeof RunStateEnum>;

export const TERMINAL_RUN_STATES: ReadonlySet<RunState> = new Set([
  'COMPLETED',
  'FAILED',
  'CANCELLED'
]);

export const RunFailureCodeEnum = z.enum([
  'BUDGET_STEPS',
  'BUDGET_TOOL_CALLS',
  'BUDGET_REPLANS',
  'BUDGET_TIME',
  'BUDGET_MODEL_CALLS',
  'BUDGET_TOKENS',
  'BUDGET_COST',
  'TOOL_TIMEOUT',
  'TOOL_ERROR',
  'AUTHZ_DENIED',
  'POLICY_DENIED',
  'VALIDATION_ERROR',
  'UNRECOVERABLE',
  'INTERRUPTED',
  'MODEL_ERROR'
]);
export type RunFailureCode = z.infer<typeof RunFailureCodeEnum>;

export const CompletionQualityEnum = z.enum(['FULL', 'WITH_CAVEATS', 'DECLINED', 'CONVERSATION']);
export type CompletionQuality = z.infer<typeof CompletionQualityEnum>;

export const RunBudgetSchema = z.object({
  maxSteps: z.number().int().min(1).max(20).default(8),
  maxToolCalls: z.number().int().min(1).max(50).default(12),
  maxReplans: z.number().int().min(0).max(5).default(2),
  toolTimeoutMs: z.number().int().min(100).max(120_000).default(15_000),
  runTimeoutMs: z.number().int().min(500).max(600_000).default(120_000),
  maxModelCalls: z.number().int().min(1).max(30).default(10),
  maxTokens: z.number().int().min(100).max(500_000).default(60_000)
}).strict();
export type RunBudget = z.infer<typeof RunBudgetSchema>;

export const RunBudgetUsageSchema = z.object({
  steps: z.number().int().nonnegative().default(0),
  toolCalls: z.number().int().nonnegative().default(0),
  replans: z.number().int().nonnegative().default(0),
  modelCalls: z.number().int().nonnegative().default(0),
  tokens: z.number().int().nonnegative().default(0),
  elapsedMs: z.number().int().nonnegative().default(0)
}).strict();
export type RunBudgetUsage = z.infer<typeof RunBudgetUsageSchema>;

export const StepStatusEnum = z.enum([
  'PENDING',
  'RUNNING',
  'COMPLETED',
  'FAILED',
  'CANCELLED',
  'SKIPPED'
]);
export type StepStatus = z.infer<typeof StepStatusEnum>;

export const AgentStepViewSchema = z.object({
  stepId: z.string(),
  stepNumber: z.number().int().positive(),
  revision: z.number().int().nonnegative(),
  tool: z.string(),
  family: z.enum(['finance', 'analytic', 'dashboard', 'platform']).optional(),
  priority: z.enum(['P0', 'P1', 'P2']).optional(),
  risk: z.enum(['low', 'medium', 'high']).optional(),
  dataClass: z.enum(['metadata', 'aggregate', 'sensitive']).optional(),
  purpose: z.string(),
  status: StepStatusEnum,
  attempt: z.number().int().nonnegative(),
  durationMs: z.number().int().nonnegative().nullable(),
  errorCode: z.string().nullable(),
  errorMessage: z.string().nullable(),
  verdict: z.string().nullable(),
  verdictReason: z.string().nullable(),
  outputDigest: z.record(z.string(), z.unknown()).nullable()
}).strict();
export type AgentStepView = z.infer<typeof AgentStepViewSchema>;

export const PlanRevisionViewSchema = z.object({
  revision: z.number().int().nonnegative(),
  ts: z.string(),
  reason: z.string(),
  diff: z.object({
    added: z.array(z.string()),
    removed: z.array(z.string()),
    modified: z.array(z.string())
  })
}).strict();
export type PlanRevisionView = z.infer<typeof PlanRevisionViewSchema>;

/**
 * G2-16: which brain produced this run, so mock / replay / live are always distinguishable in the UI.
 * Aggregates only: no prompts, no answers, no keys. costUsd/tokens come from the deterministic usage meter.
 */
export const ModelInfoSchema = z.object({
  mode: z.enum(['mock', 'replay', 'live']),
  provider: z.string().max(64),
  goalModel: z.string().max(100).optional(),
  plannerModel: z.string().max(100).optional(),
  costUsd: z.number().nonnegative(),
  tokens: z.number().int().nonnegative(),
  safeMode: z.boolean(),
  safeModeReason: z.string().max(300).optional(),
  /** G2-16b: for a CONVERSATION run, whether the reply came from a fixed template or was written by the language model */
  conversationBy: z.enum(['template', 'model']).optional()
}).strict();
export type ModelInfo = z.infer<typeof ModelInfoSchema>;

export const AgentRunViewSchema = z.object({
  runId: z.string(),
  conversationId: z.string().nullable().optional(),
  taskTitle: z.string().nullable().optional(),
  visibilityLevel: z.enum(['user', 'details', 'admin']).optional(),
  state: RunStateEnum,
  promptDigest: z.string().nullable(),
  goal: z.record(z.string(), z.unknown()).nullable(),
  plan: z.record(z.string(), z.unknown()).nullable(),
  budget: RunBudgetSchema,
  usage: RunBudgetUsageSchema,
  completionQuality: CompletionQualityEnum.nullable(),
  failureCode: RunFailureCodeEnum.nullable(),
  failureReason: z.string().nullable(),
  finalAnswer: z.string().nullable(),
  dashboardSpec: z.record(z.string(), z.unknown()).nullable(),
  artifacts: z.record(z.string(), z.unknown()).optional(),
  contextUsed: ContextUsedDisclosureSchema.nullable().optional(),
  planPreview: PlanPreviewViewSchema.nullable().optional(),
  pendingApprovals: z.array(ApprovalRequestViewSchema).optional(),
  approvalHistory: z.array(ApprovalRequestViewSchema).optional(),
  policyDecisions: z.array(PolicyDecisionRecordSchema).optional(),
  pausedReason: z.string().nullable().optional(),
  modelInfo: ModelInfoSchema.optional(),
  steps: z.array(AgentStepViewSchema),
  revisions: z.array(PlanRevisionViewSchema),
  traceId: z.string().nullable(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable()
}).strict();
export type AgentRunView = z.infer<typeof AgentRunViewSchema>;

