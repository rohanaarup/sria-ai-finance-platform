/**
 * Model-Assisted Planner (G2-05, G2-16).
 *
 * Calls LLMGateway (`task: 'planning'`) with the versioned planning prompt
 * to propose a structured AgentPlan. The output is treated as an UNTRUSTED
 * proposal until validated by PlanValidator.
 *
 * Two proposal modes (both end at the SAME PlanValidator, policy engine and budgets):
 *  - JSON plan (default): the model returns an AgentPlan as structured JSON.
 *  - Native tool calling (G2-16, OFF by default, AI_TOOL_CALLING=on and a live provider): the governed tool
 *    manifests are offered as tools; each tool call the model proposes becomes one plan step. Arguments come
 *    from the call and are NOT trusted: the validator checks the tool, the user's role allowlist, the
 *    argument schema, entities, metrics and policy exactly as it does for a JSON plan.
 *
 * SAFE MODE: when the model cannot be used (timeout, server error, rate limit, open circuit, bad credentials,
 * refusal, malformed output ...) the planner returns the deterministic TemplatePlanner plan with
 * source 'template_fallback', safeMode = true and a `fallbackReason` (the error class). Abort and budget
 * errors are NEVER turned into safe mode: they propagate so the run stops with a clear reason.
 *
 * RATIONALE: the model may attach a one-sentence "why" to each step. It is sanitised here (before the plan reaches
 * the validator) and is DISPLAY TEXT ONLY: nothing in this file or downstream uses it for a decision.
 */
import { randomUUID } from 'node:crypto';
import type { AgentGoal, AgentPlan, DashboardSpec, PlanStep } from '@sria/contracts';
import { AgentPlanSchema, agentPlanJsonSchema, sanitizeRationale } from '@sria/contracts';
import type { LLMGateway } from '../../ai/gateway/llm-gateway.ts';
import { getGateway } from '../../ai/gateway/index.ts';
import { LLMError } from '../../ai/gateway/types.ts';
import type { ToolCall, LLMResult } from '../../ai/gateway/types.ts';
import { buildToolSpecs } from '../../ai/gateway/providers/tool-calling.ts';
import { loadPrompt, renderPrompt, asData } from '../../ai/prompts/registry.ts';
import { neutralizeUserText } from '../../ai/goal/injection-guard.ts';
import type { ToolRegistry } from '../../ai/tool-registry.ts';
import { getSemanticCatalog, ensureSemanticLoaded } from '../../semantic/runtime.ts';
import { loadConfig } from '../../lib/config/app-config.ts';
import { TemplatePlanner } from './template-planner.ts';
import { resolveSkillForGoal } from '../skills/skill-registry.ts';
import { TOOL_CAPABILITY } from '../capabilities/capability-switches.ts';
import { getCapabilityRuntime } from '../capabilities/runtime.ts';

export interface LLMPlannerOptions {
  gateway?: LLMGateway;
  registry: ToolRegistry;
  templatePlanner?: TemplatePlanner;
  maxSteps?: number;
  /** Override cfg.ai.toolCalling (AI_TOOL_CALLING). Default: read the configuration. */
  toolCalling?: boolean;
  /**
   * Tool calling normally needs a live provider (mock and replay providers cannot answer with tool calls, so
   * the planner stays in JSON mode there). Tests that use a stand-in provider which supports tools set this.
   */
  allowToolCallingInNonLive?: boolean;
}

export type FallbackReason = LLMError['code'] | 'SKILL_VALIDATION' | 'NO_TOOL_CALLS' | 'UNEXPECTED';

export interface PlanProposalResult {
  plan: AgentPlan;
  source: 'llm' | 'template_fallback';
  usage?: { inputTokens: number; outputTokens: number };
  promptVersion?: string;
  /** true when the deterministic template plan was used because the model could not (or may not) be used */
  safeMode: boolean;
  /** why safe mode was entered: an LLMError class (TIMEOUT, SERVER_ERROR, MALFORMED, ...) or a planner reason */
  fallbackReason?: FallbackReason;
  /** sanitised one-sentence "why" per step (display only); empty when the plan has none */
  stepRationales: Record<string, string>;
  /** true when a model call was made (and billed) but its answer was not used; the run engine still counts it */
  modelCallSpent?: boolean;
  /** model repair attempts spent on this proposal (0 = answer was accepted first time) */
  repairs?: number;
  /** which proposal mode produced the plan */
  mode?: 'json_plan' | 'tool_calling';
}

const MAX_PURPOSE = 300;

/** Collect the sanitised rationales of a plan (steps without one are omitted). */
export function collectStepRationales(plan: AgentPlan): Record<string, string> {
  const out: Record<string, string> = {};
  for (const s of plan.steps) if (s.rationale) out[s.stepId] = s.rationale;
  return out;
}

/**
 * Sanitise every step rationale of a model-proposed plan (strip numbers, links, markup, secrets; keep allowed
 * identifiers). Returns a new plan; a rationale that sanitises to nothing is removed. Never throws.
 */
export function sanitizePlanRationales(plan: AgentPlan, allowedIdentifiers: readonly string[]): AgentPlan {
  return {
    ...plan,
    steps: plan.steps.map((s) => {
      const { rationale, ...rest } = s;
      const clean = sanitizeRationale(rationale, { allowedIdentifiers });
      return (clean ? { ...rest, rationale: clean } : rest) as PlanStep;
    })
  };
}

export class LLMPlanner {
  private readonly _gatewayOpt?: LLMGateway;
  private readonly _registry: ToolRegistry;
  private readonly _template: TemplatePlanner;
  private readonly _maxSteps: number;
  private readonly _toolCallingOpt?: boolean;
  private readonly _allowToolsNonLive: boolean;

  constructor(opts: LLMPlannerOptions) {
    this._gatewayOpt = opts.gateway;
    this._registry = opts.registry;
    this._template = opts.templatePlanner ?? new TemplatePlanner();
    this._maxSteps = opts.maxSteps ?? 8;
    this._toolCallingOpt = opts.toolCalling;
    this._allowToolsNonLive = opts.allowToolCallingInNonLive ?? false;
  }

  /** The gateway this planner talks to (the run engine reads mode / provider / models from it for the run label). */
  get activeGateway(): LLMGateway {
    return this._gatewayOpt ?? getGateway();
  }

  private get gateway(): LLMGateway {
    return this.activeGateway;
  }

  private fallback(
    goal: AgentGoal,
    ctx: { currentSpec?: DashboardSpec; prompt?: string },
    reason: FallbackReason,
    spent?: { usage?: { inputTokens: number; outputTokens: number }; repairs?: number; callMade?: boolean }
  ): PlanProposalResult {
    return {
      ...(spent?.usage ? { usage: { inputTokens: spent.usage.inputTokens, outputTokens: spent.usage.outputTokens } } : {}),
      ...(spent?.callMade || spent?.usage ? { modelCallSpent: true } : {}),
      ...(spent?.repairs ? { repairs: spent.repairs } : {}),
      plan: this._template.fromGoal(goal, 0, { currentSpec: ctx.currentSpec, prompt: ctx.prompt }),
      source: 'template_fallback',
      safeMode: true,
      fallbackReason: reason,
      stepRationales: {}
    };
  }

  async proposePlan(
    goal: AgentGoal,
    ctx: { tenant: string; userId: string; runId: string; currentSpec?: DashboardSpec; prompt?: string },
    opts: { signal?: AbortSignal } = {}
  ): Promise<PlanProposalResult> {
    await ensureSemanticLoaded();
    const catalog = getSemanticCatalog();
    const cfg = loadConfig();
    const tier = cfg.tier;
    const executable = catalog.listExecutable(tier, ctx.tenant);

    // G2-06: Use ToolRegistry v2 manifest summaries (never internal URLs/credentials)
    // G2-17: the model is only told about a capability tool when its class is switched on for this tenant (policy still decides)
    const toolsDesc = this._registry.describeForModel().filter((t) => {
      const cap = TOOL_CAPABILITY[t.name];
      return !cap || getCapabilityRuntime().switches.isEnabled(ctx.tenant, cap);
    });

    const prompt0 = loadPrompt('agent-planning');
    const system = renderPrompt(prompt0, {
      max_steps: String(this._maxSteps),
      tools_json: asData(toolsDesc),
      metrics_json: asData(executable)
    });

    const skill = resolveSkillForGoal(goal);
    const userMessage =
      `<goal_json>${JSON.stringify(goal)}</goal_json>` +
      (ctx.prompt ? `\n<data type="prompt">${neutralizeUserText(ctx.prompt)}</data>` : '');

    const gw = this.gateway;
    const wantTools = this._toolCallingOpt ?? cfg.ai.toolCalling;
    const useTools = wantTools && (gw.mode === 'live' || this._allowToolsNonLive) && toolsDesc.length > 0;

    try {
      let proposed: AgentPlan;
      let res: LLMResult<AgentPlan>;
      if (useTools) {
        res = await gw.complete<AgentPlan>(
          {
            task: 'planning',
            system,
            promptId: prompt0.id,
            promptVersion: prompt0.version,
            promptHash: prompt0.hash,
            messages: [{ role: 'user', content: userMessage }],
            tools: buildToolSpecs(toolsDesc.map((t) => ({ name: t.name, purpose: t.purpose }))),
            toolChoice: 'required',
            temperature: 0,
            maxOutputTokens: 1200,
            context: { tenant: ctx.tenant, userId: ctx.userId, runId: ctx.runId },
            redaction: { allowedIdentifiers: goal.entities }
          },
          { signal: opts.signal }
        );
        if (!res.toolCalls?.length) return this.fallback(goal, ctx, 'NO_TOOL_CALLS', { usage: res.usage, repairs: res.usage.repairs, callMade: true });
        proposed = this.planFromToolCalls(goal, res.toolCalls, res.text, toolsDesc);
      } else {
        res = await gw.complete<AgentPlan>(
          {
            task: 'planning',
            system,
            promptId: prompt0.id,
            promptVersion: prompt0.version,
            promptHash: prompt0.hash,
            messages: [{ role: 'user', content: userMessage }],
            schema: {
              name: 'AgentPlan',
              jsonSchema: agentPlanJsonSchema(),
              zod: AgentPlanSchema
            },
            temperature: 0,
            maxOutputTokens: 1200,
            context: { tenant: ctx.tenant, userId: ctx.userId, runId: ctx.runId },
            redaction: { allowedIdentifiers: goal.entities }
          },
          { signal: opts.signal }
        );
        proposed = {
          ...res.data!,
          planId: randomUUID(),
          createdBy: 'llm',
          revision: 0
        };
      }

      // Rationale is display text: sanitise it BEFORE the plan reaches the validator, so nothing downstream sees raw model prose.
      proposed = sanitizePlanRationales(proposed, goal.entities);

      // Constrain model proposal via active Skill template validator (G2-06)
      if (skill) {
        const skillIssues = skill.validatePlan(proposed);
        if (skillIssues.length > 0) return this.fallback(goal, ctx, 'SKILL_VALIDATION', { usage: res.usage, repairs: res.usage.repairs, callMade: true });
      }

      return {
        plan: proposed,
        source: 'llm',
        usage: { inputTokens: res.usage.inputTokens, outputTokens: res.usage.outputTokens },
        promptVersion: prompt0.version,
        safeMode: false,
        stepRationales: collectStepRationales(proposed),
        repairs: res.usage.repairs,
        mode: useTools ? 'tool_calling' : 'json_plan'
      };
    } catch (err) {
      if (err instanceof LLMError && err.code === 'ABORTED') throw err;
      if (err instanceof LLMError && err.code === 'BUDGET_EXCEEDED') throw err;
      // Safe mode: the deterministic template plan, with the reason kept visible (the run engine shows it)
      // A malformed answer was received (and billed) even when no usage is attached; other failures count only with usage.
      const spent = err instanceof LLMError ? { usage: err.usage, callMade: err.code === 'MALFORMED' } : undefined;
      return this.fallback(goal, ctx, err instanceof LLMError ? err.code : 'UNEXPECTED', spent);
    }
  }

  /**
   * Convert the tool calls a model proposed into an AgentPlan. This is a pure shape conversion: it does NOT decide
   * whether a call is allowed. Step ids and numbers are assigned here (stable and sequential, never taken from the
   * model), arguments are copied as proposed, and purpose comes from the governed manifest (not from the model).
   * The plan then goes through the same PlanValidator as a JSON plan. The model's accompanying text, when present,
   * becomes the first step's rationale (sanitised later; display only).
   */
  private planFromToolCalls(
    goal: AgentGoal,
    calls: readonly ToolCall[],
    accompanyingText: string,
    toolsDesc: ReadonlyArray<{ name: string; purpose: string }>
  ): AgentPlan {
    const purposeOf = new Map(toolsDesc.map((t) => [t.name, t.purpose] as const));
    const steps: PlanStep[] = calls.map((c, idx) => {
      const args = c.arguments;
      const metrics = Array.isArray(args['metrics']) ? (args['metrics'] as unknown[]).filter((m): m is string => typeof m === 'string').slice(0, 20) : null;
      const company = typeof args['companyCode'] === 'string' && (args['companyCode'] as string).length <= 20 ? [args['companyCode'] as string] : null;
      const isData = c.name === 'get_finance_metrics';
      const step: PlanStep = {
        stepId: `step-${idx + 1}`,
        stepNumber: idx + 1,
        tool: c.name.slice(0, 80),
        args,
        purpose: (purposeOf.get(c.name) ?? `Run tool ${c.name}`).slice(0, MAX_PURPOSE) || `Run tool ${c.name}`,
        dependsOn: idx === 0 ? [] : [`step-${idx}`],
        expectedOutput: isData
          ? { minRecords: 1, requireEntities: company, requireMetrics: metrics && metrics.length ? metrics : null, allowEmpty: false }
          : { minRecords: null, requireEntities: null, requireMetrics: null, allowEmpty: true },
        ...(idx === 0 && accompanyingText.trim() ? { rationale: accompanyingText.slice(0, 1000) } : {})
      };
      return step;
    });
    // Not parsed through AgentPlanSchema here on purpose: the PlanValidator parses and rejects invalid plans (same as JSON mode).
    return {
      planVersion: '1.0',
      planId: randomUUID(),
      goalSummary: (goal.rationale || `Plan for ${goal.taskType}`).slice(0, 400) || 'Plan',
      steps,
      createdBy: 'llm',
      revision: 0
    };
  }
}
