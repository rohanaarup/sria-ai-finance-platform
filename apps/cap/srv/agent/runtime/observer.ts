/**
 * Deterministic Observer / Evaluator (G2-05, ADR-017).
 *
 * Never trusts a tool result blindly. Inspects each step attempt outcome
 * against result integrity, plan expectedOutput, quality flags, and remaining
 * budgets/steps, then issues one of 6 verdicts:
 *   CONTINUE | RETRY | REPLAN | ASK_USER | FINISH | FAIL
 */
import type { AgentGoal, AgentPlan, ObservationOutcome, PlanStep } from '@sria/contracts';
import type { StepAttemptResult } from './executor.ts';

export interface ObserveInput {
  step: PlanStep;
  stepIndex: number;
  plan: AgentPlan;
  goal?: AgentGoal | null;
  attempt: number;
  maxToolRetries: number;
  outcome: StepAttemptResult;
  replansUsed: number;
  maxReplans: number;
  priorResults: unknown[];
}

export class Observer {
  evaluate(input: ObserveInput): ObservationOutcome {
    const { step, stepIndex, plan, attempt, maxToolRetries, outcome, replansUsed, maxReplans, priorResults } = input;
    const isLastStep = stepIndex >= plan.steps.length - 1;

    // 1. Cancelled by user
    if (outcome.status === 'CANCELLED' || outcome.errorClass === 'ABORTED') {
      return {
        verdict: 'FAIL',
        reason: outcome.errorMessage || 'Run cancelled by user.',
        reasonCode: 'CANCELLED',
        retryable: false,
        qualityWarnings: [],
        matchedEntities: [],
        matchedMetrics: []
      };
    }

    // 2. Step failed with an error
    if (outcome.status === 'FAILED') {
      if (outcome.retryable && attempt <= maxToolRetries) {
        return {
          verdict: 'RETRY',
          reason: `Transient failure (${outcome.errorCode}); retrying step ${step.stepId} (attempt ${attempt + 1}).`,
          reasonCode: outcome.errorCode || 'TRANSIENT_RETRY',
          retryable: true,
          qualityWarnings: [],
          matchedEntities: [],
          matchedMetrics: []
        };
      }

      // Authorization / policy failure: if multi-step and replanning can isolate remaining permitted steps, allow replan;
      // for single entity or no replan budget, fail clearly (never retry authz!).
      if (outcome.errorClass === 'AUTHZ_DENIED') {
        if (plan.steps.length > 1 && replansUsed < maxReplans) {
          return {
            verdict: 'REPLAN',
            reason: `Access denied for step ${step.stepId}; replanning around unauthorized entity.`,
            reasonCode: 'AUTHZ_SCOPE_REPLAN',
            retryable: false,
            qualityWarnings: [],
            matchedEntities: [],
            matchedMetrics: []
          };
        }
        return {
          verdict: 'FAIL',
          reason: outcome.errorMessage || 'Authorization denied.',
          reasonCode: outcome.errorCode || 'AUTHZ_DENIED',
          retryable: false,
          qualityWarnings: [],
          matchedEntities: [],
          matchedMetrics: []
        };
      }

      if (outcome.errorClass === 'VALIDATION_ERROR') {
        return {
          verdict: 'FAIL',
          reason: outcome.errorMessage || 'Tool argument or semantic validation failed.',
          reasonCode: outcome.errorCode || 'VALIDATION_ERROR',
          retryable: false,
          qualityWarnings: [],
          matchedEntities: [],
          matchedMetrics: []
        };
      }

      // Transient retries exhausted: try replan if available, else fail
      if (replansUsed < maxReplans && (outcome.errorClass === 'TOOL_TIMEOUT' || outcome.errorClass === 'TRANSIENT')) {
        return {
          verdict: 'REPLAN',
          reason: `Step ${step.stepId} failed after ${attempt} attempt(s) (${outcome.errorCode}); attempting plan revision.`,
          reasonCode: 'RETRIES_EXHAUSTED_REPLAN',
          retryable: false,
          qualityWarnings: [],
          matchedEntities: [],
          matchedMetrics: []
        };
      }

      return {
        verdict: 'FAIL',
        reason: outcome.errorMessage || 'Step execution failed.',
        reasonCode: outcome.errorCode || 'TOOL_ERROR',
        retryable: false,
        qualityWarnings: [],
        matchedEntities: [],
        matchedMetrics: []
      };
    }

    // 3. Step succeeded -> inspect actual result structure & bounds
    const res = outcome.result as Record<string, unknown> | null | undefined;
    if (!res || typeof res !== 'object') {
      if (replansUsed < maxReplans) {
        return {
          verdict: 'REPLAN',
          reason: `Step ${step.stepId} returned malformed (non-object) output.`,
          reasonCode: 'MALFORMED_OUTPUT',
          qualityWarnings: ['MALFORMED_OUTPUT'],
          matchedEntities: [],
          matchedMetrics: []
        };
      }
      return {
        verdict: 'FAIL',
        reason: `Step ${step.stepId} returned malformed output.`,
        reasonCode: 'MALFORMED_OUTPUT',
        qualityWarnings: ['MALFORMED_OUTPUT'],
        matchedEntities: [],
        matchedMetrics: []
      };
    }

    // Check non-get_finance_metrics governed tool outputs cleanly (analytic, dashboard, platform)
    const isAnalyticOrPlatformOutput =
      step.tool !== 'get_finance_metrics' &&
      (Array.isArray(res.rows) ||
        Array.isArray(res.drivers) ||
        Array.isArray(res.points) ||
        Array.isArray(res.slices) ||
        Array.isArray(res.anomalies) ||
        typeof res.found === 'boolean' ||
        typeof res.query === 'string' ||
        typeof res.citation === 'string' ||
        typeof res.reportId === 'string' ||
        res.dashboardSpec !== undefined ||
        res.spec !== undefined);

    if (isAnalyticOrPlatformOutput) {
      return {
        verdict: isLastStep ? 'FINISH' : 'CONTINUE',
        reason: isLastStep
          ? `Completed ${step.tool} and verified output schema.`
          : `${step.tool} verified; advancing to next step.`,
        reasonCode: isLastStep ? 'ALL_STEPS_COMPLETE' : 'STEP_VERIFIED',
        qualityWarnings: [],
        matchedEntities: [],
        matchedMetrics: []
      };
    }

    const metrics = Array.isArray(res.metrics) ? (res.metrics as Array<Record<string, unknown>>) : [];
    for (const m of metrics) {
      if (typeof m.value !== 'number' || Number.isNaN(m.value) || !Number.isFinite(m.value)) {
        return {
          verdict: 'FAIL',
          reason: `Metric "${String(m.metricId)}" returned a non-finite value.`,
          reasonCode: 'NON_FINITE_METRIC',
          qualityWarnings: ['NON_FINITE_METRIC'],
          matchedEntities: [],
          matchedMetrics: []
        };
      }
    }

    const recordCount = typeof res.recordCount === 'number' ? res.recordCount : 0;
    const companyCode = typeof res.companyCode === 'string' ? res.companyCode : undefined;
    const matchedEntities = companyCode ? [companyCode] : [];
    const matchedMetrics = metrics.map((m) => String(m.metricId)).filter(Boolean);

    // Collect quality warnings from provenance v2 or dataQuality
    const qualityWarnings: string[] = [];
    const prov = res.provenance as { qualityFlags?: Array<{ code: string; severity: string; message: string }> } | undefined;
    if (prov?.qualityFlags) {
      for (const f of prov.qualityFlags) {
        if (f.code === 'MISSING_PERIOD' || f.code === 'DUPLICATE_POSTING_KEY' || f.code === 'ZERO_DENOMINATOR' || f.code === 'UNMAPPED_ACCOUNT' || f.code === 'CURRENCY_MIX' || f.code === 'UNBALANCED_DOCUMENT' || f.code === 'MISSING_CURRENCY' || f.code === 'INVALID_PERIOD') {
          qualityWarnings.push(`${f.code}: ${f.message}`);
        }
      }
    }

    // 4. Empty data check against plan expectation
    const minRecords = step.expectedOutput.minRecords ?? (step.expectedOutput.allowEmpty ? 0 : 1);
    const allMissing = metrics.length > 0 && metrics.every((m) => m.dataState === 'MISSING_DATA');
    if ((recordCount < minRecords || allMissing) && !step.expectedOutput.allowEmpty) {
      const hasNarrowPeriod = Boolean(step.args?.fiscalPeriod);
      if (hasNarrowPeriod && replansUsed < maxReplans) {
        return {
          verdict: 'REPLAN',
          reason: `No records found for ${companyCode ?? 'entity'} in period ${String(step.args.fiscalPeriod)}; broadening to full fiscal year.`,
          reasonCode: 'EMPTY_DATA_REPLAN',
          qualityWarnings: [...qualityWarnings, 'MISSING_DATA'],
          matchedEntities,
          matchedMetrics
        };
      }
      return {
        verdict: 'ASK_USER',
        reason: `No financial records were found for ${companyCode ?? 'the requested scope'} in FY ${String(step.args?.fiscalYear ?? '')}.`,
        reasonCode: 'EMPTY_DATA_ASK_USER',
        qualityWarnings: [...qualityWarnings, 'MISSING_DATA'],
        matchedEntities,
        matchedMetrics,
        clarificationQuestion: {
          parameter: hasNarrowPeriod ? 'period' : 'fiscalYear',
          question: `No postings were found for company ${companyCode ?? 'requested'} in that period. Would you like to check a different fiscal year or period?`,
          options: ['2025', '2026']
        }
      };
    }

    // 5. Check entity/metric expectations
    if (step.expectedOutput.requireEntities?.length) {
      const missingEnt = step.expectedOutput.requireEntities.filter((e) => !matchedEntities.includes(e));
      if (missingEnt.length > 0) {
        if (replansUsed < maxReplans) {
          return {
            verdict: 'REPLAN',
            reason: `Expected entity ${missingEnt.join(', ')} missing from tool output.`,
            reasonCode: 'ENTITY_MISMATCH',
            qualityWarnings,
            matchedEntities,
            matchedMetrics
          };
        }
        return {
          verdict: 'FAIL',
          reason: `Expected entity ${missingEnt.join(', ')} missing from tool output.`,
          reasonCode: 'ENTITY_MISMATCH',
          qualityWarnings,
          matchedEntities,
          matchedMetrics
        };
      }
    }

    if (step.expectedOutput.requireMetrics?.length) {
      const missingMet = step.expectedOutput.requireMetrics.filter((m) => !matchedMetrics.includes(m));
      if (missingMet.length > 0) {
        if (replansUsed < maxReplans) {
          return {
            verdict: 'REPLAN',
            reason: `Expected metric(s) ${missingMet.join(', ')} missing from tool output.`,
            reasonCode: 'METRIC_MISMATCH',
            qualityWarnings,
            matchedEntities,
            matchedMetrics
          };
        }
        return {
          verdict: 'FAIL',
          reason: `Expected metric(s) ${missingMet.join(', ')} missing from tool output.`,
          reasonCode: 'METRIC_MISMATCH',
          qualityWarnings,
          matchedEntities,
          matchedMetrics
        };
      }
    }

    // 6. Early finish check: only skip redundant remaining steps of the SAME data tool (never skip complementary tools like get_data_provenance)
    const remainingTools = plan.steps.slice(stepIndex + 1).map((s) => s.tool);
    const hasDistinctDownstreamTool = remainingTools.some((t) => t !== step.tool);
    if (!isLastStep && !hasDistinctDownstreamTool && input.goal) {
      const accumulated = [...priorResults, res] as Array<Record<string, unknown>>;
      const allEntities = new Set(accumulated.map((r) => String(r.companyCode ?? '')).filter(Boolean));
      const allMetrics = new Set(
        accumulated.flatMap((r) => (Array.isArray(r.metrics) ? r.metrics.map((m: any) => String(m.metricId)) : []))
      );
      const goalEntitiesMet =
        input.goal.entities.length > 0 && input.goal.entities.every((e) => allEntities.has(e));
      const goalMetricsMet =
        input.goal.metrics.length > 0 && input.goal.metrics.every((m) => allMetrics.has(m));
      if (goalEntitiesMet && goalMetricsMet) {
        return {
          verdict: 'FINISH',
          reason: 'All goal entities and metrics are already satisfied; finishing early.',
          reasonCode: 'EARLY_FINISH_GOAL_SATISFIED',
          qualityWarnings,
          matchedEntities,
          matchedMetrics
        };
      }
    }

    if (isLastStep) {
      return {
        verdict: 'FINISH',
        reason: qualityWarnings.length
          ? `Completed with ${qualityWarnings.length} data-quality caveat(s).`
          : 'All planned steps completed and verified.',
        reasonCode: qualityWarnings.length ? 'FINISH_WITH_CAVEATS' : 'ALL_STEPS_COMPLETE',
        qualityWarnings,
        matchedEntities,
        matchedMetrics
      };
    }

    return {
      verdict: 'CONTINUE',
      reason: `Step ${step.stepId} verified; advancing to next step.`,
      reasonCode: 'STEP_VERIFIED',
      qualityWarnings,
      matchedEntities,
      matchedMetrics
    };
  }
}

