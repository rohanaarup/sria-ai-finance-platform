/**
 * Bounded Replanner (G2-05).
 *
 * Revises remaining steps in an AgentPlan after an unexpected Observer verdict
 * (EMPTY_DATA_REPLAN, AUTHZ_SCOPE_REPLAN, RETRIES_EXHAUSTED_REPLAN, etc.).
 * Enforces maxReplans (default 2), records a structured diff, and validates
 * every revision through PlanValidator (including policy hook for scope expansion).
 */
import { randomUUID } from 'node:crypto';
import type {
  AgentPlan,
  ObservationOutcome,
  PlanPreviewView,
  PlanRevisionView,
  PlanStep,
  PolicyDecisionRecord
} from '@sria/contracts';
import type { ExecutionContext } from '../../ai/tool-registry.ts';
import { BudgetTracker } from './budgets.ts';
import { PlanValidator } from './plan-validator.ts';
import { canonicalJson } from './idempotency.ts';
import { detectScopeExpansion, type ScopeExpansionReport } from '../policy/decision-point.ts';

export interface ReplanResult {
  plan: AgentPlan;
  revisionRecord: PlanRevisionView;
  requiresApproval: boolean;
  approvalReasons: string[];
  planPreview: PlanPreviewView;
  policyDecisionRecords: PolicyDecisionRecord[];
  scopeExpansion: ScopeExpansionReport;
}

export type ReplanStrategy = (
  currentPlan: AgentPlan,
  failedStepIndex: number,
  observation: ObservationOutcome
) => AgentPlan | null;

export class Replanner {
  private readonly _validator: PlanValidator;
  private readonly _strategy?: ReplanStrategy;

  constructor(validator: PlanValidator, strategy?: ReplanStrategy) {
    this._validator = validator;
    this._strategy = strategy;
  }

  revise(params: {
    currentPlan: AgentPlan;
    failedStepIndex: number;
    observation: ObservationOutcome;
    budgets: BudgetTracker;
    ctx: ExecutionContext;
  }): ReplanResult {
    const { currentPlan, failedStepIndex, observation, budgets, ctx } = params;

    // Enforce bounded replanning (<= maxReplans)
    budgets.consumeReplan();

    const nextRevision = currentPlan.revision + 1;
    const failedStep = currentPlan.steps[failedStepIndex];
    if (!failedStep) {
      throw new Error(`[Replanner] Invalid step index ${failedStepIndex} for replan.`);
    }

    let proposed: AgentPlan | null = null;
    if (this._strategy) {
      proposed = this._strategy(currentPlan, failedStepIndex, observation);
    }
    if (!proposed) {
      proposed = this._defaultRecoveryPlan(currentPlan, failedStepIndex, observation, nextRevision);
    }

    if (!proposed) {
      throw new Error(`[Replanner] No safe recovery revision available for ${observation.reasonCode}.`);
    }

    // Detect scope expansion (added entities, widened periods, new tools) -> re-enters policy engine (G2-08.6)
    const scopeExpansion = detectScopeExpansion(currentPlan, proposed);

    // Re-validate revised plan through PlanValidator + PolicyDecisionPoint
    const validated = this._validator.validate(
      { ...proposed, revision: nextRevision, planId: randomUUID() },
      ctx,
      {
        scopeExpanded: scopeExpansion.expanded,
        scopeExpansionReason: scopeExpansion.reasons.join('; '),
        runId: ctx.runId
      }
    );

    const diff = computePlanDiff(currentPlan.steps, validated.plan.steps);
    const revisionRecord: PlanRevisionView = {
      revision: nextRevision,
      ts: new Date().toISOString(),
      reason: observation.reason,
      diff
    };

    return {
      plan: validated.plan,
      revisionRecord,
      requiresApproval: validated.requiresApproval,
      approvalReasons: validated.approvalReasons,
      planPreview: validated.planPreview,
      policyDecisionRecords: validated.policyDecisionRecords,
      scopeExpansion
    };
  }

  private _defaultRecoveryPlan(
    currentPlan: AgentPlan,
    failedStepIndex: number,
    observation: ObservationOutcome,
    nextRevision: number
  ): AgentPlan | null {
    const steps = currentPlan.steps.map((s) => structuredClone(s));
    const target = steps[failedStepIndex]!;

    // Case 1: Empty data on a narrow fiscalPeriod -> broaden to full fiscal year
    if (observation.reasonCode === 'EMPTY_DATA_REPLAN' && target.args.fiscalPeriod) {
      const newArgs = { ...target.args };
      delete newArgs.fiscalPeriod;
      steps[failedStepIndex] = {
        ...target,
        stepId: `${target.stepId}-r${nextRevision}`,
        args: newArgs,
        purpose: `${target.purpose} (broadened to full fiscal year after empty period)`,
        expectedOutput: { ...target.expectedOutput, allowEmpty: true }
      };
      return { ...currentPlan, steps, revision: nextRevision };
    }

    // Case 2: Multi-step authorization denial on one entity -> drop denied step and continue permitted ones
    if (observation.reasonCode === 'AUTHZ_SCOPE_REPLAN' && steps.length > 1) {
      const removedId = target.stepId;
      const filtered = steps
        .filter((_, i) => i !== failedStepIndex)
        .map((s, idx) => ({
          ...s,
          stepNumber: idx + 1,
          dependsOn: s.dependsOn.filter((d) => d !== removedId)
        }));
      if (filtered.length > 0) {
        return { ...currentPlan, steps: filtered, revision: nextRevision };
      }
    }

    // Case 3: Transient retries exhausted or malformed output -> re-emit step with fresh stepId (no cache)
    if (
      observation.reasonCode === 'RETRIES_EXHAUSTED_REPLAN' ||
      observation.reasonCode === 'MALFORMED_OUTPUT' ||
      observation.reasonCode === 'ENTITY_MISMATCH' ||
      observation.reasonCode === 'METRIC_MISMATCH'
    ) {
      steps[failedStepIndex] = {
        ...target,
        stepId: `${target.stepId}-r${nextRevision}`,
        purpose: `${target.purpose} (retry revision ${nextRevision})`
      };
      return { ...currentPlan, steps, revision: nextRevision };
    }

    return null;
  }
}

export function computePlanDiff(
  before: readonly PlanStep[],
  after: readonly PlanStep[]
): { added: string[]; removed: string[]; modified: string[] } {
  const beforeMap = new Map(before.map((s) => [s.stepId, s]));
  const afterMap = new Map(after.map((s) => [s.stepId, s]));

  const added: string[] = [];
  const removed: string[] = [];
  const modified: string[] = [];

  for (const s of after) {
    const prev = beforeMap.get(s.stepId);
    if (!prev) {
      added.push(s.stepId);
    } else if (canonicalJson(prev) !== canonicalJson(s)) {
      modified.push(s.stepId);
    }
  }
  for (const s of before) {
    if (!afterMap.has(s.stepId)) {
      removed.push(s.stepId);
    }
  }

  return { added, removed, modified };
}

