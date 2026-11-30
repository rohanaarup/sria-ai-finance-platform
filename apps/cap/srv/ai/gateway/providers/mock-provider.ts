/**
 * MockProvider: the deterministic test double behind the gateway (mode 'mock'). TEST-ONLY.
 * It never calls a network. For structured requests named "AgentGoal" it answers with the
 * keyword-based mock goal model; anything else gets a clearly labelled stub reply.
 */
import type { ProviderV2, ProviderRequest, ProviderResponse } from '../types.ts';
import { LLMError } from '../types.ts';
import { mockGoalModel } from './mock-goal-model.ts';
import type { AgentGoal, AgentPlan } from '@sria/contracts';
import { resolveSkillForGoal } from '../../../agent/skills/skill-registry.ts';

function mockPlanFromMessages(messages: Array<{ role: string; content: string }>): AgentPlan {
  const last = [...messages].reverse().find((m) => m.role === 'user')?.content ?? '';
  const gm = /<goal_json>([\s\S]*?)<\/goal_json>/.exec(last);
  const pm = /<data type="prompt">([\s\S]*?)<\/data>/.exec(last);
  let goal: AgentGoal | null = null;
  try { if (gm) goal = JSON.parse(gm[1]!) as AgentGoal; } catch { /* ignore */ }

  if (goal) {
    const skill = resolveSkillForGoal(goal);
    if (skill) {
      const built = skill.buildPlan(goal, {
        revision: 0,
        ...(pm?.[1] ? { prompt: pm[1] } : {})
      });
      return { ...built, planId: 'mock-plan-1', createdBy: 'llm' };
    }
  }

  const entities = goal?.entities?.length ? goal.entities : ['1000'];
  const metrics = goal?.metrics?.length ? goal.metrics : ['total_revenue'];
  const fy = goal?.period?.fiscalYear ?? 2026;
  const period = goal?.period?.periodFrom;
  const steps = entities.map((companyCode, idx) => ({
    stepId: `step-${idx + 1}`,
    stepNumber: idx + 1,
    tool: 'get_finance_metrics',
    args: {
      companyCode,
      fiscalYear: fy,
      ...(period ? { fiscalPeriod: period } : {}),
      metrics
    },
    purpose: `Retrieve approved financial metrics (${metrics.join(', ')}) for company ${companyCode} in FY ${fy}.`,
    dependsOn: idx === 0 ? [] : [`step-${idx}`],
    expectedOutput: {
      minRecords: 1,
      requireEntities: [companyCode],
      requireMetrics: metrics,
      allowEmpty: false
    }
  }));
  return {
    planVersion: '1.0',
    planId: 'mock-plan-1',
    goalSummary: goal?.rationale || `Retrieve metrics for ${entities.join(', ')} in FY ${fy}.`,
    steps,
    createdBy: 'llm',
    revision: 0
  };
}

export class MockProvider implements ProviderV2 {
  readonly name = 'mock-test-double';
  readonly mode = 'mock' as const;
  /** test hooks: simulate failures on the next calls */
  private failures: LLMError[] = [];
  private malformed: string[] = [];
  calls = 0;

  failNext(...errors: LLMError[]): void { this.failures.push(...errors); }
  answerNext(...texts: string[]): void { this.malformed.push(...texts); }

  async isAvailable() { return true; }

  async complete(req: ProviderRequest, signal: AbortSignal): Promise<ProviderResponse> {
    this.calls++;
    if (signal.aborted) throw new LLMError('ABORTED', 'The request was cancelled.');
    const f = this.failures.shift(); if (f) throw f;
    const forced = this.malformed.shift();
    let text: string;
    if (forced !== undefined) text = forced;
    else if (req.schema?.name === 'AgentGoal') {
      const last = [...req.messages].reverse().find((m) => m.role === 'user');
      const m = /<user_request>\n?([\s\S]*?)\n?<\/user_request>/.exec(last?.content ?? '');
      text = JSON.stringify(mockGoalModel(req.system, m ? m[1]! : last?.content ?? ''));
    } else if (req.schema?.name === 'AgentPlan') {
      text = JSON.stringify(mockPlanFromMessages(req.messages));
    } else text = JSON.stringify({ note: 'mock provider: no handler for this request' });
    const inTok = Math.ceil((req.system.length + req.messages.reduce((n, m) => n + m.content.length, 0)) / 4);
    return { text, usage: { inputTokens: inTok, outputTokens: Math.ceil(text.length / 4) }, modelId: req.model, finishReason: 'stop' };
  }
}
