/**
 * Agent Plan, Step, and Observation Verdict Contracts (G2-05).
 *
 * A model-proposed plan is NEVER trusted directly: it is parsed against
 * AgentPlanSchema and checked by the backend PlanValidator against tool
 * manifests, user/tenant authorization, DAG acyclicity, and budgets.
 */
import { z } from 'zod';

export const ExpectedOutputSchema = z.object({
  minRecords: z.number().int().nonnegative().nullable(),
  requireEntities: z.array(z.string().max(20)).max(10).nullable(),
  requireMetrics: z.array(z.string().max(50)).max(20).nullable(),
  allowEmpty: z.boolean().nullable()
}).strict();
export type ExpectedOutput = z.infer<typeof ExpectedOutputSchema>;

export const PlanStepSchema = z.object({
  stepId: z.string().min(1).max(64),
  stepNumber: z.number().int().positive(),
  tool: z.string().min(1).max(80),
  args: z.record(z.string(), z.unknown()),
  purpose: z.string().min(1).max(300),
  dependsOn: z.array(z.string().min(1).max(64)).max(10),
  expectedOutput: ExpectedOutputSchema
}).strict();
export type PlanStep = z.infer<typeof PlanStepSchema>;

export const AgentPlanSchema = z.object({
  planVersion: z.literal('1.0'),
  planId: z.string().min(1).max(64),
  goalSummary: z.string().min(1).max(400),
  steps: z.array(PlanStepSchema).min(1).max(20),
  createdBy: z.enum(['template', 'llm']),
  revision: z.number().int().nonnegative()
}).strict();
export type AgentPlan = z.infer<typeof AgentPlanSchema>;

export const ObserverVerdictEnum = z.enum([
  'CONTINUE',
  'RETRY',
  'REPLAN',
  'ASK_USER',
  'FINISH',
  'FAIL'
]);
export type ObserverVerdict = z.infer<typeof ObserverVerdictEnum>;

export const ObservationOutcomeSchema = z.object({
  verdict: ObserverVerdictEnum,
  reason: z.string().min(1).max(400),
  reasonCode: z.string().min(1).max(64),
  retryable: z.boolean().optional(),
  qualityWarnings: z.array(z.string()).default([]),
  matchedEntities: z.array(z.string()).default([]),
  matchedMetrics: z.array(z.string()).default([]),
  clarificationQuestion: z.object({
    parameter: z.string(),
    question: z.string(),
    options: z.array(z.string()).optional()
  }).optional()
}).strict();
export type ObservationOutcome = z.infer<typeof ObservationOutcomeSchema>;

export function agentPlanJsonSchema(): Record<string, unknown> {
  return z.toJSONSchema(AgentPlanSchema, { target: 'draft-7' }) as Record<string, unknown>;
}

