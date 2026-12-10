/**
 * Structured AgentEvent Contract (G2-05, ADR-009).
 *
 * Drives the SSE event stream and Run Inspector v1 UI.
 * Chain-of-thought is NEVER included; only structured summaries, validated
 * purposes, redacted tool metadata, digests, and evidence references.
 */
import { z } from 'zod';
import { RunBudgetUsageSchema } from './agent-run.js';
import { RATIONALE_MAX_LENGTH } from './rationale.js';

export const AgentEventTypeEnum = z.enum([
  'run.started',
  'goal.understood',
  'plan.created',
  'step.started',
  'tool.selected',
  'tool.result',
  'observation.evaluated',
  'plan.revised',
  'approval.requested',
  'approval.resolved',
  'clarification.requested',
  'run.paused',
  'run.cancelled',
  'response.composed',
  'run.completed',
  'run.failed'
]);
export type AgentEventType = z.infer<typeof AgentEventTypeEnum>;

export const EventVisibilityEnum = z.enum(['user', 'details', 'admin']);
export type EventVisibility = z.infer<typeof EventVisibilityEnum>;

export const EventToolMetaSchema = z.object({
  name: z.string(),
  version: z.string().default('1.0'),
  argsRedacted: z.record(z.string(), z.unknown()),
  durationMs: z.number().int().nonnegative().optional(),
  attempt: z.number().int().nonnegative().optional()
}).strict();

export const AgentEventSchema = z.object({
  runId: z.string(),
  seq: z.number().int().positive(),
  ts: z.string(),
  type: AgentEventTypeEnum,
  stepId: z.string().optional(),
  status: z.string(),
  summary: z.string().max(500),
  purpose: z.string().max(300).optional(),
  /** G2-16: redacted one-sentence 'why' (display only, never used for decisions, never chain-of-thought). */
  rationale: z.string().max(RATIONALE_MAX_LENGTH).optional(),
  tool: EventToolMetaSchema.optional(),
  outputDigest: z.record(z.string(), z.unknown()).optional(),
  evidenceRefs: z.array(z.string()).default([]),
  budget: RunBudgetUsageSchema,
  visibility: EventVisibilityEnum.default('user')
}).strict();
export type AgentEvent = z.infer<typeof AgentEventSchema>;

