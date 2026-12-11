/**
 * Policy Decision Point (G2-08, Decisions D-14 & D-15).
 *
 * Evaluates single steps AND full plans against the typed policy table, §11 tool
 * manifests, verified user roles, environment tier, entity access, scope expansion,
 * and cost ceilings. Model prose / goal strings NEVER influence decisions.
 *
 * Audits every ALLOW, REQUIRE_APPROVAL, and DENY into PolicyAuditLogs & AuditEvents.
 */
import { randomUUID } from 'node:crypto';
import type {
  AgentPlan,
  PlanPreviewStep,
  PlanPreviewView,
  PlanStep,
  PolicyDecision,
  PolicyDecisionRecord,
  PolicyReasonCode,
  ToolManifestSummary
} from '@sria/contracts';
import type { EnvironmentTier } from '../../lib/config/app-config.ts';
import { loadConfig } from '../../lib/config/app-config.ts';
import type { ToolRegistry } from '../../ai/tool-registry.ts';
import { runDb } from '../runtime/db-helper.ts';
import { redactUnknown } from '../events/event-bus.ts';
import { REASON_CODE_CATALOG } from './reason-codes.ts';
import { getCapabilityRuntime } from '../capabilities/runtime.ts';
import { TOOL_CAPABILITY } from '../capabilities/capability-switches.ts';
import {
  EXTERNAL_EXFIL_TOOLS,
  POLICY_RULES,
  WRITE_BACK_TOOL_PATTERNS
} from './policy-table.ts';

export interface PolicyEvalContext {
  organizationId: string;
  userId: string;
  userRoles: readonly string[];
  tier?: EnvironmentTier;
  permittedEntities?: ReadonlySet<string> | null;
  runId?: string;
  estimatedRunCostUsd?: number;
  scopeExpanded?: boolean;
  scopeExpansionReason?: string;
}

export interface StepPolicyEvaluation {
  ruleId: string;
  decision: PolicyDecision;
  reasonCode: PolicyReasonCode;
  reason: string;
  orgWide: boolean;
  requiresSeparateApprover: boolean;
  record: PolicyDecisionRecord;
}

export interface PlanPolicyEvaluation {
  decision: PolicyDecision;
  reasonCode: PolicyReasonCode;
  reason: string;
  requiresApproval: boolean;
  planPreview: PlanPreviewView;
  stepDecisions: StepPolicyEvaluation[];
  deniedProblems: string[];
  authDenied: boolean;
}

export interface ScopeExpansionReport {
  expanded: boolean;
  addedEntities: string[];
  addedTools: string[];
  widenedPeriods: boolean;
  reasons: string[];
}

export function extractStepEntitiesAndMetrics(args: Record<string, unknown>): {
  entities: string[];
  metrics: string[];
  periods: string[];
} {
  const entities = new Set<string>();
  const metrics = new Set<string>();
  const periods = new Set<string>();

  if (typeof args.companyCode === 'string' && args.companyCode) entities.add(args.companyCode);
  if (typeof args.baselineEntity === 'string' && args.baselineEntity) entities.add(args.baselineEntity);
  if (typeof args.targetEntity === 'string' && args.targetEntity) entities.add(args.targetEntity);
  if (Array.isArray(args.entities)) {
    for (const e of args.entities) if (typeof e === 'string' && e) entities.add(e);
  }
  if (typeof args.metric === 'string' && args.metric) metrics.add(args.metric);
  if (Array.isArray(args.metrics)) {
    for (const m of args.metrics) if (typeof m === 'string' && m) metrics.add(m);
  }
  if (typeof args.fiscalYear === 'number') periods.add(`FY${args.fiscalYear}`);
  if (typeof args.fiscalPeriod === 'string') periods.add(`P${args.fiscalPeriod}`);
  if (typeof args.periodFrom === 'string' || typeof args.periodTo === 'string') {
    periods.add(`${args.periodFrom ?? '01'}-${args.periodTo ?? '12'}`);
  }
  if (args.baseline && typeof args.baseline === 'object') {
    const b = args.baseline as Record<string, unknown>;
    periods.add(`B:${b.fiscalYear ?? ''}:${b.periodFrom ?? '01'}-${b.periodTo ?? '12'}`);
  }
  if (args.target && typeof args.target === 'object') {
    const t = args.target as Record<string, unknown>;
    periods.add(`T:${t.fiscalYear ?? ''}:${t.periodFrom ?? '01'}-${t.periodTo ?? '12'}`);
  }
  if (Array.isArray(args.operations)) {
    for (const op of args.operations as Array<Record<string, unknown>>) {
      if (typeof op.companyCode === 'string' && op.companyCode) entities.add(op.companyCode);
      if (Array.isArray(op.addMetrics)) {
        for (const m of op.addMetrics) if (typeof m === 'string') metrics.add(m);
      }
      if (typeof op.fiscalYear === 'number') periods.add(`FY${op.fiscalYear}`);
    }
  }

  return { entities: [...entities], metrics: [...metrics], periods: [...periods] };
}

export function detectScopeExpansion(previous: AgentPlan, next: AgentPlan): ScopeExpansionReport {
  const prevEnt = new Set<string>();
  const prevTools = new Set<string>();
  const prevHadNarrowPeriod = new Set<string>();

  for (const s of previous.steps) {
    prevTools.add(s.tool);
    const info = extractStepEntitiesAndMetrics(s.args);
    for (const e of info.entities) prevEnt.add(e);
    if (s.args.fiscalPeriod || (s.args.periodFrom && s.args.periodFrom !== '01') || (s.args.periodTo && s.args.periodTo !== '12')) {
      prevHadNarrowPeriod.add(s.stepId);
    }
  }

  const addedEntities = new Set<string>();
  const addedTools = new Set<string>();
  let widenedPeriods = false;

  for (const s of next.steps) {
    if (!prevTools.has(s.tool)) addedTools.add(s.tool);
    const info = extractStepEntitiesAndMetrics(s.args);
    for (const e of info.entities) {
      if (!prevEnt.has(e)) addedEntities.add(e);
    }
    const baseStepId = s.stepId.replace(/-r\d+$/, '');
    const hadNarrowBefore = previous.steps.some(
      (ps) =>
        (ps.stepId === baseStepId || ps.stepId === s.stepId) &&
        Boolean(ps.args.fiscalPeriod || (ps.args.periodFrom && ps.args.periodFrom !== '01'))
    );
    if (hadNarrowBefore && !s.args.fiscalPeriod) {
      widenedPeriods = true;
    }
  }

  const reasons: string[] = [];
  if (addedEntities.size > 0) reasons.push(`Added entities: ${[...addedEntities].join(', ')}`);
  if (addedTools.size > 0) reasons.push(`Added tools: ${[...addedTools].join(', ')}`);
  if (widenedPeriods) reasons.push('Broadened fiscal period scope');

  return {
    expanded: reasons.length > 0,
    addedEntities: [...addedEntities],
    addedTools: [...addedTools],
    widenedPeriods,
    reasons
  };
}

export class PolicyDecisionPoint {
  private readonly _auditInMemory: PolicyDecisionRecord[] = [];

  evaluateStep(
    step: Pick<PlanStep, 'stepId' | 'tool' | 'args'>,
    manifest: (Pick<ToolManifestSummary, 'name' | 'risk' | 'dataClass' | 'approval' | 'timeoutMs'> & {
      readonly permissions: readonly string[];
    }) | undefined,
    ctx: PolicyEvalContext
  ): StepPolicyEvaluation {
    const cfg = loadConfig();
    const tier = ctx.tier ?? cfg.tier;
    const nowIso = new Date().toISOString();

    const makeResult = (
      ruleId: string,
      decision: PolicyDecision,
      reasonCode: PolicyReasonCode,
      customReason?: string,
      orgWide = false,
      requiresSeparateApprover = false
    ): StepPolicyEvaluation => {
      const reason = customReason ?? REASON_CODE_CATALOG[reasonCode].description;
      const record: PolicyDecisionRecord = {
        ruleId,
        ...(ctx.runId ? { runId: ctx.runId } : {}),
        stepId: step.stepId,
        tool: step.tool,
        decision,
        reasonCode,
        reason,
        orgWide,
        requiresSeparateApprover,
        environmentTier: tier,
        ...(manifest ? { risk: manifest.risk, dataClass: manifest.dataClass, approvalRequirement: manifest.approval } : {}),
        ts: nowIso
      };
      return { ruleId, decision, reasonCode, reason, orgWide, requiresSeparateApprover, record };
    };

    // 1. Absolute policy denies — write-back & unapproved exfiltration never permitted regardless of role
    if (WRITE_BACK_TOOL_PATTERNS.some((re) => re.test(step.tool))) {
      return makeResult('POL-DENY-SAP-WRITEBACK', 'DENY', 'DENY_SAP_WRITE_BACK');
    }
    if (EXTERNAL_EXFIL_TOOLS.has(step.tool)) {
      return makeResult('POL-DENY-EXTERNAL', 'DENY', 'DENY_EXTERNAL_EXFILTRATION');
    }

    // 2. Registered manifest check
    if (!manifest) {
      return makeResult('POL-DENY-UNREGISTERED', 'DENY', 'DENY_UNREGISTERED_TOOL');
    }

    // 3. Cost ceiling check
    if (typeof ctx.estimatedRunCostUsd === 'number' && ctx.estimatedRunCostUsd > cfg.policy.maxCostUsd) {
      return makeResult(
        'POL-DENY-COST',
        'DENY',
        'DENY_COST_CEILING',
        `Estimated run cost ($${ctx.estimatedRunCostUsd.toFixed(4)}) exceeds policy ceiling ($${cfg.policy.maxCostUsd.toFixed(2)}).`
      );
    }

    // 4. Role permission check (TenantAdmin supersedes operational roles except policy approval/writeback walls)
    const roles = ctx.userRoles ?? [];
    const hasPerm = roles.some(
      (r) => (manifest.permissions as readonly string[]).includes(r) || r === 'TenantAdmin'
    );
    if (!hasPerm) {
      return makeResult(
        'POL-DENY-ROLE',
        'DENY',
        'DENY_ROLE_INSUFFICIENT',
        `Caller roles [${roles.join(', ') || 'none'}] do not include required [${manifest.permissions.join(', ')}] for "${step.tool}".`
      );
    }

    // 4b. G2-17 capability classes: DENY until a TenantAdmin switched the class on for this tenant (fail closed)
    if (TOOL_CAPABILITY[step.tool]) {
      const verdict = getCapabilityRuntime().switches.decide(ctx.organizationId, step.tool, roles);
      if (verdict.decision === 'DENY') return makeResult('POL-CAPABILITY-OFF', 'DENY', 'DENY_CAPABILITY_OFF');
      if (verdict.decision === 'REQUIRE_APPROVAL') return makeResult('POL-CAPABILITY-EXTERNAL-WRITE', 'REQUIRE_APPROVAL', 'APPROVAL_CAPABILITY_EXTERNAL_WRITE', undefined, false, true);
      return makeResult('POL-CAPABILITY-ON', 'ALLOW', 'ALLOW_CAPABILITY_ENABLED');
    }

    // 5. Entity access authorization check (when entity set supplied)
    if (ctx.permittedEntities) {
      const { entities } = extractStepEntitiesAndMetrics(step.args);
      const unauthorized = entities.filter((e) => !ctx.permittedEntities!.has(e));
      if (unauthorized.length > 0) {
        return makeResult(
          'POL-DENY-ENTITY',
          'DENY',
          'DENY_ENTITY_UNAUTHORIZED',
          `Not permitted to access entity code(s): ${unauthorized.join(', ')}.`
        );
      }
    }

    // 6. Match declarative typed rules sorted by ascending priority
    const ordered = [...POLICY_RULES].sort((a, b) => a.priority - b.priority);
    for (const rule of ordered) {
      if (rule.tools && !rule.tools.includes(step.tool)) continue;
      if (rule.tiers && !rule.tiers.includes(tier)) continue;
      if (rule.risks && !rule.risks.includes(manifest.risk)) continue;
      if (rule.dataClasses && !rule.dataClasses.includes(manifest.dataClass)) continue;
      if (rule.approvals && !rule.approvals.includes(manifest.approval)) continue;

      return makeResult(
        rule.ruleId,
        rule.decision,
        rule.reasonCode,
        undefined,
        rule.orgWide,
        rule.requiresSeparateApprover
      );
    }

    // 7. Fail-closed default
    return makeResult('POL-DEFAULT-DENY', 'DENY', 'DENY_POLICY_DEFAULT');
  }

  evaluatePlan(
    plan: AgentPlan,
    registry: Pick<ToolRegistry, 'get'>,
    ctx: PolicyEvalContext
  ): PlanPolicyEvaluation {
    const cfg = loadConfig();
    const stepDecisions: StepPolicyEvaluation[] = [];
    const previewSteps: PlanPreviewStep[] = [];
    const allEntities = new Set<string>();
    const allMetrics = new Set<string>();
    const whatChanges: string[] = [];
    const deniedProblems: string[] = [];
    let authDenied = false;
    let totalDurationMs = 0;

    for (const step of plan.steps) {
      const manifest = registry.get(step.tool);
      const evalRes = this.evaluateStep(step, manifest, ctx);
      stepDecisions.push(evalRes);

      const extracted = extractStepEntitiesAndMetrics(step.args);
      for (const e of extracted.entities) allEntities.add(e);
      for (const m of extracted.metrics) allMetrics.add(m);

      const estMs = Math.min(manifest?.timeoutMs ?? 5000, 1500);
      totalDurationMs += estMs;

      const mutatesState = ['share_dashboard', 'delete_dashboard', 'save_dashboard', 'refresh_dashboard', 'export_report'].includes(step.tool);
      if (step.tool === 'share_dashboard') whatChanges.push(`Share dashboard ${String(step.args.dashboardId ?? '')} with ${String(step.args.sharedWithUserId ?? '')}`);
      else if (step.tool === 'delete_dashboard') whatChanges.push(`Archive dashboard ${String(step.args.dashboardId ?? '')}`);
      else if (step.tool === 'export_report') whatChanges.push(`Export report artifact (${String(step.args.format ?? 'markdown')})`);
      else if (step.tool === 'save_dashboard') whatChanges.push(`Save dashboard snapshot "${String(step.args.title ?? '')}"`);

      previewSteps.push({
        stepId: step.stepId,
        stepNumber: step.stepNumber,
        tool: step.tool,
        purpose: step.purpose,
        risk: manifest?.risk ?? 'high',
        dataClass: manifest?.dataClass ?? 'sensitive',
        decision: evalRes.decision,
        reasonCode: evalRes.reasonCode,
        entities: extracted.entities,
        metrics: extracted.metrics,
        mutatesState,
        estimatedDurationMs: estMs
      });

      if (evalRes.decision === 'DENY') {
        deniedProblems.push(`${step.stepId} (${step.tool}): [${evalRes.reasonCode}] ${evalRes.reason}`);
        if (evalRes.reasonCode === 'DENY_ROLE_INSUFFICIENT' || evalRes.reasonCode === 'DENY_ENTITY_UNAUTHORIZED') {
          authDenied = true;
        }
      }
    }

    if (whatChanges.length === 0) {
      whatChanges.push('Read-only analytics & presentation compilation (no persistent tenant state modified).');
    }

    const estCostUsd = ctx.estimatedRunCostUsd ?? Number((plan.steps.length * 0.002).toFixed(4));
    const maxStepsThreshold = cfg.policy.planPreviewMaxSteps;
    const maxEntitiesThreshold = cfg.policy.planPreviewMaxEntities;

    const exceedsPlanThreshold =
      plan.steps.length > maxStepsThreshold || allEntities.size > maxEntitiesThreshold;
    const anyStepRequiresApproval = stepDecisions.some((d) => d.decision === 'REQUIRE_APPROVAL');
    const anyStepDenied = stepDecisions.some((d) => d.decision === 'DENY');

    let planDecision: PolicyDecision = 'ALLOW';
    let planReasonCode: PolicyReasonCode = 'ALLOW_READ_LOW_RISK';
    let planReason = 'Plan permitted by policy table.';

    if (anyStepDenied) {
      const firstDeny = stepDecisions.find((d) => d.decision === 'DENY')!;
      planDecision = 'DENY';
      planReasonCode = firstDeny.reasonCode;
      planReason = firstDeny.reason;
    } else if (ctx.scopeExpanded && (exceedsPlanThreshold || anyStepRequiresApproval || plan.steps.length >= 2)) {
      planDecision = 'REQUIRE_APPROVAL';
      planReasonCode = 'APPROVAL_SCOPE_EXPANSION';
      planReason = ctx.scopeExpansionReason || REASON_CODE_CATALOG.APPROVAL_SCOPE_EXPANSION.description;
    } else if (anyStepRequiresApproval) {
      const firstReq = stepDecisions.find((d) => d.decision === 'REQUIRE_APPROVAL')!;
      planDecision = 'REQUIRE_APPROVAL';
      planReasonCode = firstReq.reasonCode;
      planReason = firstReq.reason;
    } else if (exceedsPlanThreshold) {
      planDecision = 'REQUIRE_APPROVAL';
      planReasonCode = 'APPROVAL_PLAN_PREVIEW_THRESHOLD';
      planReason = `Plan exceeds threshold (${plan.steps.length} steps vs max ${maxStepsThreshold}, ${allEntities.size} entities vs max ${maxEntitiesThreshold}).`;
    } else if (stepDecisions.length > 0) {
      planReasonCode = stepDecisions[0]!.reasonCode;
      planReason = stepDecisions[0]!.reason;
    }

    const planPreview: PlanPreviewView = {
      required: planDecision === 'REQUIRE_APPROVAL',
      reasonCode: planReasonCode,
      reason: planReason,
      stepCount: plan.steps.length,
      distinctEntities: [...allEntities],
      metricsTouched: [...allMetrics],
      estimatedDurationMs: totalDurationMs,
      estimatedCostUsd: estCostUsd,
      whatChanges,
      steps: previewSteps
    };

    return {
      decision: planDecision,
      reasonCode: planReasonCode,
      reason: planReason,
      requiresApproval: planDecision === 'REQUIRE_APPROVAL',
      planPreview,
      stepDecisions,
      deniedProblems,
      authDenied
    };
  }

  async auditDecisions(
    records: readonly PolicyDecisionRecord[],
    ctx: { organizationId: string; userId: string }
  ): Promise<void> {
    if (records.length === 0) return;
    this._auditInMemory.push(...records);
    if (this._auditInMemory.length > 2000) {
      this._auditInMemory.splice(0, this._auditInMemory.length - 2000);
    }

    await runDb(async (db) => {
      for (const r of records) {
        await db.run(
          INSERT.into('sria.finance.PolicyAuditLogs').entries({
            ID: randomUUID(),
            tenantId: ctx.organizationId,
            userId: ctx.userId,
            runId: r.runId ?? null,
            stepId: r.stepId,
            tool: r.tool,
            environmentTier: r.environmentTier,
            decision: r.decision,
            reasonCode: r.reasonCode,
            reason: r.reason.slice(0, 500),
            policyRuleId: r.ruleId,
            ts: r.ts
          })
        );
        await db.run(
          INSERT.into('sria.finance.AuditEvents').entries({
            ID: randomUUID(),
            organizationId: ctx.organizationId,
            workspaceId: 'policy-engine',
            userId: ctx.userId,
            action: `POLICY_${r.decision}`,
            targetId: r.runId ? `${r.runId}:${r.stepId}` : r.stepId,
            sourceSystem: 'PolicyDecisionPoint',
            metricVersion: 'g2-08',
            details: JSON.stringify(
              redactUnknown({
                ruleId: r.ruleId,
                tool: r.tool,
                decision: r.decision,
                reasonCode: r.reasonCode,
                tier: r.environmentTier,
                orgWide: r.orgWide
              })
            ).slice(0, 1000)
          })
        );
      }
    });
  }

  get recordedDecisions(): readonly PolicyDecisionRecord[] {
    return this._auditInMemory;
  }
}

let sharedPolicyDecisionPoint: PolicyDecisionPoint | undefined;

export function getPolicyDecisionPoint(): PolicyDecisionPoint {
  if (!sharedPolicyDecisionPoint) {
    sharedPolicyDecisionPoint = new PolicyDecisionPoint();
  }
  return sharedPolicyDecisionPoint;
}
