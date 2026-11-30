/**
 * Model-Assisted Planner (G2-05).
 *
 * Calls LLMGateway (`task: 'planning'`) with the versioned planning prompt
 * to propose a structured AgentPlan. The output is treated as an UNTRUSTED
 * proposal until validated by PlanValidator. Falls back to TemplatePlanner
 * when the gateway fails or returns unrecoverable output for supported skills.
 */
import { randomUUID } from 'node:crypto';
import type { AgentGoal, AgentPlan, DashboardSpec } from '@sria/contracts';
import { AgentPlanSchema, agentPlanJsonSchema } from '@sria/contracts';
import type { LLMGateway } from '../../ai/gateway/llm-gateway.ts';
import { getGateway } from '../../ai/gateway/index.ts';
import { LLMError } from '../../ai/gateway/types.ts';
import { loadPrompt, renderPrompt, asData } from '../../ai/prompts/registry.ts';
import { neutralizeUserText } from '../../ai/goal/injection-guard.ts';
import type { ToolRegistry } from '../../ai/tool-registry.ts';
import { getSemanticCatalog, ensureSemanticLoaded } from '../../semantic/runtime.ts';
import { loadConfig } from '../../lib/config/app-config.ts';
import { TemplatePlanner } from './template-planner.ts';
import { resolveSkillForGoal } from '../skills/skill-registry.ts';

export interface LLMPlannerOptions {
  gateway?: LLMGateway;
  registry: ToolRegistry;
  templatePlanner?: TemplatePlanner;
  maxSteps?: number;
}

export interface PlanProposalResult {
  plan: AgentPlan;
  source: 'llm' | 'template_fallback';
  usage?: { inputTokens: number; outputTokens: number };
  promptVersion?: string;
}

export class LLMPlanner {
  private readonly _gatewayOpt?: LLMGateway;
  private readonly _registry: ToolRegistry;
  private readonly _template: TemplatePlanner;
  private readonly _maxSteps: number;

  constructor(opts: LLMPlannerOptions) {
    this._gatewayOpt = opts.gateway;
    this._registry = opts.registry;
    this._template = opts.templatePlanner ?? new TemplatePlanner();
    this._maxSteps = opts.maxSteps ?? 8;
  }

  private get gateway(): LLMGateway {
    return this._gatewayOpt ?? getGateway();
  }

  async proposePlan(
    goal: AgentGoal,
    ctx: { tenant: string; userId: string; runId: string; currentSpec?: DashboardSpec; prompt?: string },
    opts: { signal?: AbortSignal } = {}
  ): Promise<PlanProposalResult> {
    await ensureSemanticLoaded();
    const catalog = getSemanticCatalog();
    const tier = loadConfig().tier;
    const executable = catalog.listExecutable(tier, ctx.tenant);

    // G2-06: Use ToolRegistry v2 manifest summaries (never internal URLs/credentials)
    const toolsDesc = this._registry.describeForModel();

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

    try {
      const res = await this.gateway.complete<AgentPlan>(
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

      const proposed: AgentPlan = {
        ...res.data!,
        planId: randomUUID(),
        createdBy: 'llm',
        revision: 0
      };

      // Constrain model proposal via active Skill template validator (G2-06)
      if (skill) {
        const skillIssues = skill.validatePlan(proposed);
        if (skillIssues.length > 0) {
          return {
            plan: this._template.fromGoal(goal, 0, { currentSpec: ctx.currentSpec, prompt: ctx.prompt }),
            source: 'template_fallback'
          };
        }
      }

      return {
        plan: proposed,
        source: 'llm',
        usage: { inputTokens: res.usage.inputTokens, outputTokens: res.usage.outputTokens },
        promptVersion: prompt0.version
      };
    } catch (err) {
      if (err instanceof LLMError && err.code === 'ABORTED') throw err;
      if (err instanceof LLMError && err.code === 'BUDGET_EXCEEDED') throw err;
      // Graceful fallback to deterministic template planner for supported skills
      return {
        plan: this._template.fromGoal(goal, 0, { currentSpec: ctx.currentSpec, prompt: ctx.prompt }),
        source: 'template_fallback'
      };
    }
  }
}

