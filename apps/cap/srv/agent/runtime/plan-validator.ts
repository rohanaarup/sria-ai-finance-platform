/**
 * Backend Plan Validator (G2-05).
 *
 * A model-proposed plan is NEVER trusted directly. Before a single step runs,
 * the PlanValidator verifies:
 *  1. Schema validity (AgentPlanSchema)
 *  2. Budget fit (steps <= maxSteps)
 *  3. Tool exists in ToolRegistry and caller holds required role permissions
 *  4. Step arguments pass the tool's Zod paramSchema AND semantic checks
 *     (executable metrics in current tier, permitted company codes)
 *  5. Dependencies (dependsOn) reference existing stepIds and form a DAG (acyclic)
 *  6. No duplicate (tool, canonicalArgs) within the same plan
 *  7. Policy hook (G2-05 default read-only check; full policy engine in G2-08)
 */
import type {
  AgentPlan,
  PlanPreviewView,
  PlanStep,
  PolicyDecisionRecord,
  RunFailureCode
} from '@sria/contracts';
import { AgentPlanSchema } from '@sria/contracts';
import type { ToolRegistry, ExecutionContext } from '../../ai/tool-registry.ts';
import type { EnvironmentTier } from '../../lib/config/app-config.ts';
import { loadConfig } from '../../lib/config/app-config.ts';
import { defaultGate } from '../../semantic/gate.ts';
import type { MetricGate } from '../../semantic/gate.ts';
import { permittedEntities } from '../../dataproduct/access.ts';
import { canonicalJson } from './idempotency.ts';
import {
  PolicyDecisionPoint,
  getPolicyDecisionPoint,
  type StepPolicyEvaluation
} from '../policy/decision-point.ts';
import { PLAN_PREVIEW_STEP_ID, PLAN_PREVIEW_TOOL } from '../approvals/binding.ts';

export type PolicyDecision = 'ALLOW' | 'REQUIRE_APPROVAL' | 'DENY';

export interface PolicyHookResult {
  decision: PolicyDecision;
  reasonCode: string;
  reason: string;
}

export type PolicyHook = (step: PlanStep, ctx: ExecutionContext, tier: EnvironmentTier) => PolicyHookResult;

export const defaultG205PolicyHook: PolicyHook = (step, ctx) => {
  const allowedRoles = ['FinanceAnalyst', 'FinanceManager', 'TenantAdmin'];
  const hasRole = ctx.userRoles?.some((r) => allowedRoles.includes(r));
  if (!hasRole) {
    return { decision: 'DENY', reasonCode: 'AUTHZ_ROLE_MISSING', reason: 'User lacks required Finance permissions.' };
  }
  if (step.tool !== 'get_finance_metrics') {
    // Only read-only registered tools are auto-allowed in G2-05; sensitive tools require G2-08 approvals.
    return { decision: 'ALLOW', reasonCode: 'READ_ONLY_REGISTERED', reason: 'Registered read-only tool.' };
  }
  return { decision: 'ALLOW', reasonCode: 'READ_ONLY_LOW_RISK', reason: 'Read-only aggregated finance tool.' };
};

export class PlanValidationError extends Error {
  readonly failureCode: RunFailureCode;
  readonly problems: string[];
  constructor(failureCode: RunFailureCode, problems: string[]) {
    super(`Plan validation failed: ${problems.join('; ')}`);
    this.name = 'PlanValidationError';
    this.failureCode = failureCode;
    this.problems = problems;
  }
}

export interface PlanValidatorOptions {
  maxSteps?: number;
  tier?: EnvironmentTier;
  registry: ToolRegistry;
  metricGate?: MetricGate;
  policyHook?: PolicyHook;
  policyDecisionPoint?: PolicyDecisionPoint;
  checkEntityAccess?: boolean;
}

export class PlanValidator {
  private readonly _maxSteps: number;
  private readonly _tier: EnvironmentTier;
  private readonly _registry: ToolRegistry;
  private readonly _metricGate: MetricGate;
  private readonly _policyHook?: PolicyHook;
  private readonly _pdp: PolicyDecisionPoint;
  private readonly _checkEntityAccess: boolean;

  constructor(opts: PlanValidatorOptions) {
    this._maxSteps = opts.maxSteps ?? 8;
    this._tier = opts.tier ?? loadConfig().tier;
    this._registry = opts.registry;
    this._metricGate = opts.metricGate ?? defaultGate();
    this._policyHook = opts.policyHook;
    this._pdp = opts.policyDecisionPoint ?? getPolicyDecisionPoint();
    this._checkEntityAccess = opts.checkEntityAccess ?? true;
  }

  validate(
    rawPlan: unknown,
    ctx: ExecutionContext,
    policyOpts: {
      scopeExpanded?: boolean;
      scopeExpansionReason?: string;
      estimatedRunCostUsd?: number;
      runId?: string;
    } = {}
  ): {
    plan: AgentPlan;
    requiresApproval: boolean;
    approvalReasons: string[];
    planPreview: PlanPreviewView;
    stepDecisions: StepPolicyEvaluation[];
    policyDecisionRecords: PolicyDecisionRecord[];
  } {
    const parsed = AgentPlanSchema.safeParse(rawPlan);
    if (!parsed.success) {
      throw new PlanValidationError(
        'VALIDATION_ERROR',
        parsed.error.issues.map((i) => `${i.path.join('.') || 'plan'}: ${i.message}`)
      );
    }
    const plan = parsed.data;

    if (plan.steps.length > this._maxSteps) {
      throw new PlanValidationError(
        'BUDGET_STEPS',
        [`Plan has ${plan.steps.length} steps, exceeding budget of ${this._maxSteps}.`]
      );
    }

    const problems: string[] = [];
    let authFailure = false;
    let policyDenied = false;
    let requiresApproval = false;
    const approvalReasons: string[] = [];

    // Context verification
    if (!ctx.organizationId?.trim() || !ctx.userId?.trim()) {
      throw new PlanValidationError('AUTHZ_DENIED', ['Missing trusted tenant or user context.']);
    }

    const stepIds = new Set<string>();
    for (const s of plan.steps) {
      if (stepIds.has(s.stepId)) {
        problems.push(`Duplicate stepId "${s.stepId}".`);
      }
      stepIds.add(s.stepId);
    }

    const seenCalls = new Set<string>();
    const allowedEntities = this._checkEntityAccess
      ? permittedEntities({ tenant: ctx.organizationId, userId: ctx.userId, roles: ctx.userRoles }, this._tier)
      : null;

    for (const step of plan.steps) {
      // 1. Tool existence
      const toolDef = this._registry.get(step.tool);
      if (!toolDef) {
        problems.push(`Step ${step.stepId}: disallowed or unknown tool "${step.tool}".`);
        continue;
      }

      // 2. Role permission check
      const requiredPerms = toolDef.permissions ?? ['FinanceAnalyst', 'FinanceManager', 'TenantAdmin'];
      const hasPerm = ctx.userRoles?.some(
        (r) => (requiredPerms as readonly string[]).includes(r) || r === 'TenantAdmin'
      );
      if (!hasPerm) {
        authFailure = true;
        problems.push(`Step ${step.stepId}: user lacks permission for tool "${step.tool}".`);
      }

      // 3. Tool parameter Zod validation + size/prototype check + semantic/entity checks
      const argCheck = toolDef.paramSchema.safeParse(step.args);
      if (!argCheck.success) {
        problems.push(
          `Step ${step.stepId} (${step.tool}) invalid args: ${argCheck.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join(', ')}`
        );
      } else {
        const a = argCheck.data as Record<string, unknown>;
        const metricsToGate: string[] = [];
        if (Array.isArray(a.metrics)) metricsToGate.push(...(a.metrics as string[]));
        if (typeof a.metric === 'string') metricsToGate.push(a.metric);
        if (Array.isArray(a.operations)) {
          for (const op of a.operations as Array<Record<string, unknown>>) {
            if (Array.isArray(op.addMetrics)) metricsToGate.push(...(op.addMetrics as string[]));
            if (Array.isArray(op.metricIds)) metricsToGate.push(...(op.metricIds as string[]));
            if (typeof op.companyCode === 'string' && allowedEntities && !allowedEntities.has(op.companyCode)) {
              authFailure = true;
              problems.push(`Step ${step.stepId}: Not permitted to query company code(s): ${op.companyCode}.`);
            }
          }
        }
        if (metricsToGate.length > 0) {
          try {
            this._metricGate.assertExecutable(metricsToGate, this._tier, ctx.organizationId);
          } catch (e) {
            problems.push(`Step ${step.stepId}: ${(e as Error).message}`);
          }
        }
        const entitiesToCheck = [a.companyCode, a.baselineEntity, a.targetEntity].filter(
          (v): v is string => typeof v === 'string' && v.length > 0
        );
        for (const co of entitiesToCheck) {
          if (allowedEntities && !allowedEntities.has(co)) {
            authFailure = true;
            problems.push(`Step ${step.stepId}: Not permitted to query company code(s): ${co}.`);
          }
        }
      }

      // 4. Approval policy from §11 manifest + policy hook
      if (toolDef.approval === 'always' || toolDef.approval === 'on-share') {
        requiresApproval = true;
        approvalReasons.push(`${step.stepId}: Tool "${step.tool}" requires human approval (${toolDef.approval}).`);
      }

      // 5. Duplicate action check within one plan
      const callKey = `${step.tool}:${canonicalJson(step.args)}`;
      if (seenCalls.has(callKey)) {
        problems.push(`Step ${step.stepId}: duplicate tool action (${step.tool}) in the same plan.`);
      }
      seenCalls.add(callKey);

      // 6. Dependency existence
      for (const dep of step.dependsOn) {
        if (!stepIds.has(dep)) {
          problems.push(`Step ${step.stepId}: depends on unknown stepId "${dep}".`);
        }
        if (dep === step.stepId) {
          problems.push(`Step ${step.stepId}: cannot depend on itself.`);
        }
      }

      // 7. Custom legacy policy hook (if explicitly injected by caller/tests)
      if (this._policyHook) {
        const pol = this._policyHook(step, ctx, this._tier);
        if (pol.decision === 'DENY') {
          policyDenied = true;
          problems.push(`Step ${step.stepId} denied by policy (${pol.reasonCode}): ${pol.reason}`);
        } else if (pol.decision === 'REQUIRE_APPROVAL') {
          requiresApproval = true;
          approvalReasons.push(`${step.stepId}: ${pol.reason}`);
        }
      }
    }

    // 8. Acyclic dependency graph (3-color DFS)
    if (this._hasCycle(plan.steps)) {
      problems.push('Plan contains a cyclic dependency between steps.');
    }

    // 9. Typed Policy Decision Point (G2-08): evaluates full matrix + plan preview thresholds + scope expansion
    const cfg = loadConfig();
    const pdpEval = cfg.policyEngine
      ? this._pdp.evaluatePlan(plan, this._registry, {
          organizationId: ctx.organizationId,
          userId: ctx.userId,
          userRoles: ctx.userRoles,
          tier: this._tier,
          permittedEntities: allowedEntities,
          runId: policyOpts.runId ?? ctx.runId,
          estimatedRunCostUsd: policyOpts.estimatedRunCostUsd,
          scopeExpanded: policyOpts.scopeExpanded,
          scopeExpansionReason: policyOpts.scopeExpansionReason
        })
      : {
          decision: 'ALLOW' as const,
          reasonCode: 'ALLOW_READ_LOW_RISK' as const,
          reason: 'Policy engine disabled via POLICY_ENGINE=off.',
          requiresApproval: false,
          planPreview: {
            required: false,
            reasonCode: 'ALLOW_READ_LOW_RISK' as const,
            reason: 'Policy engine disabled.',
            stepCount: plan.steps.length,
            distinctEntities: [],
            metricsTouched: [],
            estimatedDurationMs: plan.steps.length * 500,
            estimatedCostUsd: 0,
            whatChanges: [],
            steps: []
          },
          stepDecisions: [],
          deniedProblems: [],
          authDenied: false
        };

    if (pdpEval.decision === 'DENY') {
      // Preserve VALIDATION_ERROR precedence when step failed unknown tool / schema validation
      if (problems.length === 0) {
        if (pdpEval.authDenied) authFailure = true;
        else policyDenied = true;
        problems.push(...pdpEval.deniedProblems);
      }
    } else if (pdpEval.requiresApproval) {
      requiresApproval = true;
      if (!approvalReasons.includes(pdpEval.reason)) {
        approvalReasons.push(pdpEval.reason);
      }
      for (const sd of pdpEval.stepDecisions) {
        if (sd.decision === 'REQUIRE_APPROVAL') {
          const msg = `${sd.record.stepId}: [${sd.reasonCode}] ${sd.reason}`;
          if (!approvalReasons.includes(msg)) approvalReasons.push(msg);
        }
      }
    }

    if (problems.length > 0) {
      const code: RunFailureCode = authFailure
        ? 'AUTHZ_DENIED'
        : policyDenied
        ? 'POLICY_DENIED'
        : 'VALIDATION_ERROR';
      throw new PlanValidationError(code, problems);
    }

    const decisionRecords = pdpEval.stepDecisions.map((s) => s.record);
    if (
      pdpEval.requiresApproval &&
      !decisionRecords.some((r) => r.decision === 'REQUIRE_APPROVAL')
    ) {
      decisionRecords.push({
        ruleId:
          pdpEval.reasonCode === 'APPROVAL_SCOPE_EXPANSION'
            ? 'POL-REPLAN-SCOPE-EXPANSION'
            : 'POL-PLAN-PREVIEW-THRESHOLD',
        ...(policyOpts.runId ?? ctx.runId ? { runId: policyOpts.runId ?? ctx.runId } : {}),
        stepId: PLAN_PREVIEW_STEP_ID,
        tool: PLAN_PREVIEW_TOOL,
        decision: 'REQUIRE_APPROVAL',
        reasonCode: pdpEval.reasonCode,
        reason: pdpEval.reason,
        orgWide: false,
        requiresSeparateApprover: false,
        environmentTier: this._tier,
        ts: new Date().toISOString()
      });
    }

    return {
      plan,
      requiresApproval,
      approvalReasons,
      planPreview: pdpEval.planPreview,
      stepDecisions: pdpEval.stepDecisions,
      policyDecisionRecords: decisionRecords
    };
  }

  private _hasCycle(steps: PlanStep[]): boolean {
    const map = new Map<string, string[]>();
    for (const s of steps) map.set(s.stepId, s.dependsOn);
    const state = new Map<string, 0 | 1 | 2>(); // 0=unvisited, 1=visiting, 2=done

    const visit = (id: string): boolean => {
      const st = state.get(id) ?? 0;
      if (st === 1) return true;
      if (st === 2) return false;
      state.set(id, 1);
      for (const dep of map.get(id) ?? []) {
        if (map.has(dep) && visit(dep)) return true;
      }
      state.set(id, 2);
      return false;
    };

    for (const s of steps) {
      if (visit(s.stepId)) return true;
    }
    return false;
  }
}
