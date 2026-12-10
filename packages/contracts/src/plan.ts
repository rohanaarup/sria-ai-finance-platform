/**
 * Agent Plan, Step, and Observation Verdict Contracts (G2-05).
 *
 * A model-proposed plan is NEVER trusted directly: it is parsed against
 * AgentPlanSchema and checked by the backend PlanValidator against tool
 * manifests, user/tenant authorization, DAG acyclicity, and budgets.
 */
import { z } from 'zod';
import { RATIONALE_MAX_LENGTH } from './rationale.js';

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
  expectedOutput: ExpectedOutputSchema,
  /**
   * G2-16: a one-sentence, plain-language, REDACTED "why" for this step (display only).
   * Optional so template-planner plans and older recordings keep parsing. It is NEVER used for
   * decisions (validator, policy, budgets ignore it) and must pass sanitizeRationale() before it is
   * stored or shown. The JSON schema sent to providers lists it as required (see agentPlanJsonSchema).
   */
  rationale: z.string().max(RATIONALE_MAX_LENGTH).optional()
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

/**
 * JSON Schema for provider structured-output mode (strict mode wants every property listed in
 * `required`). The Zod schema keeps `rationale` optional (old plans parse), but the schema we SEND
 * makes it required so a strict provider always returns it; an empty string is allowed.
 */
export function agentPlanJsonSchema(): Record<string, unknown> {
  const schema = z.toJSONSchema(AgentPlanSchema, { target: 'draft-7' }) as Record<string, unknown>;
  const steps = (schema['properties'] as Record<string, any> | undefined)?.['steps'];
  const item = steps?.items as { properties?: Record<string, unknown>; required?: string[] } | undefined;
  if (item?.properties && 'rationale' in item.properties) {
    const required = new Set(item.required ?? []);
    required.add('rationale');
    item.required = [...required];
  }
  return schema;
}
