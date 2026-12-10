/**
 * G2-16 slice S4: run-engine wiring. STAND-INS ONLY: the "model" is the deterministic MockProvider (optionally wrapped
 * to fail or to add a rationale, and in one test LABELLED 'live' to prove the label). No real model, key or network.
 * Nothing here says anything about a real model's quality, accuracy or cost.
 *
 * Proves: cost / token caps end a run part-way as FAILED with a reason naming the cap (not a raw error); provider
 * failure puts the run in visible safe mode (planner: template plan; goal understanding: honest decline); the run
 * view carries modelInfo (mode, provider, models, cost, tokens, safe mode); rationale reaches the step events and the
 * plan.created digest, sanitised.
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { LLMGateway } from '../srv/ai/gateway/llm-gateway.ts';
import { UsageMeter } from '../srv/ai/gateway/usage-meter.ts';
import { MockProvider } from '../srv/ai/gateway/providers/mock-provider.ts';
import { LLMError } from '../srv/ai/gateway/types.ts';
import type { ProviderV2, ProviderRequest } from '../srv/ai/gateway/types.ts';
import { GoalService } from '../srv/ai/goal/goal-service.ts';
import { LLMPlanner } from '../srv/agent/planner/llm-planner.ts';
import { RunEngine } from '../srv/agent/runtime/run-engine.ts';
import { RunEventBus } from '../srv/agent/events/event-bus.ts';
import { projectRunViewForVisibility } from '../srv/agent/visibility.ts';
import { ToolRegistry } from '../srv/ai/tool-registry.ts';
import { createGetFinanceMetricsTool } from '../srv/ai/tools/get-finance-metrics.ts';
import { MockFinanceDataProvider } from '../srv/lib/providers/mock-finance-data-provider.ts';
import { ensureSemanticLoaded } from '../srv/semantic/runtime.ts';

const CTX = { organizationId: 'TENANT_A', userId: 'analyst', userRoles: ['FinanceAnalyst'] };
const PROMPT = 'Revenue for company 1000 in 2026';

/** The mock provider, with hooks to fail or decorate answers per schema name. */
function wrapped(o: { failPlan?: LLMError; failAll?: LLMError; rationale?: string; mode?: 'mock' | 'live'; name?: string } = {}): ProviderV2 {
  const mock = new MockProvider();
  return {
    name: o.name ?? mock.name, mode: o.mode ?? 'mock', isAvailable: async () => true,
    async complete(r: ProviderRequest, s: AbortSignal) {
      if (o.failAll) throw o.failAll;
      if (r.schema?.name === 'AgentPlan' && o.failPlan) throw o.failPlan;
      const res = await mock.complete(r, s);
      if (r.schema?.name === 'AgentPlan' && o.rationale) {
        const plan = JSON.parse(res.text);
        plan.steps = plan.steps.map((st: any) => ({ ...st, rationale: o.rationale }));
        return { ...res, text: JSON.stringify(plan) };
      }
      return res;
    }
  };
}

let registry: ToolRegistry;
before(async () => {
  await ensureSemanticLoaded();
  registry = new ToolRegistry();
  registry.register(createGetFinanceMetricsTool(new MockFinanceDataProvider()));
});

function setup(provider: ProviderV2, meterOver: Partial<ConstructorParameters<typeof UsageMeter>[0]> = {}) {
  const meter = new UsageMeter({ priceInPerMTok: 0, priceOutPerMTok: 0, maxTokensPerRun: 1_000_000, maxTokensPerTenantDay: 10_000_000, ...meterOver });
  const gateway = new LLMGateway({ provider, meter, models: { fallback: 'standin-model', goal: 'standin-goal-model', planner: 'standin-planner-model' }, maxRetries: 0, sleep: async () => {}, random: () => 0 });
  const bus = new RunEventBus();
  const engine = new RunEngine({
    registry, gateway, eventBus: bus, goalService: new GoalService({ gateway }),
    llmPlanner: new LLMPlanner({ gateway, registry }), retryBaseDelayMs: 1, retryJitterMs: 1
  });
  const run = async () => {
    const view = await engine.startRun({ prompt: PROMPT, ctx: CTX, useLlmPlanner: true, sync: true });
    const events = await bus.getEvents(view.runId, { maxVisibility: 'admin' });
    return { view, events, meter, gateway };
  };
  return { run, meter, gateway, bus };
}
const ev = (events: Array<{ type: string }>, type: string) => events.filter((e) => e.type === type) as any[];

describe('G2-16 run engine: labelling the brain (modelInfo)', () => {
  it('a mock run says mock, with provider, model names, zero cost, and is not safe mode', async () => {
    const { view, events } = await setup(wrapped()).run();
    assert.equal(view.state, 'COMPLETED');
    assert.ok(view.modelInfo, 'modelInfo present');
    assert.equal(view.modelInfo!.mode, 'mock'); assert.equal(view.modelInfo!.provider, 'mock-test-double');
    assert.equal(view.modelInfo!.goalModel, 'standin-goal-model'); assert.equal(view.modelInfo!.plannerModel, 'standin-planner-model');
    assert.equal(view.modelInfo!.safeMode, false); assert.equal(view.modelInfo!.safeModeReason, undefined);
    assert.ok(view.modelInfo!.tokens > 0, 'tokens come from the usage meter');
    const created = ev(events, 'plan.created')[0];
    assert.equal(created.outputDigest.planSource, 'llm'); assert.equal(created.outputDigest.safeMode, false); assert.equal(created.outputDigest.fallbackReason, undefined);
  });
  it('a provider labelled live is shown as live, with a deterministic cost computed from the configured price', async () => {
    const { view, meter } = await setup(wrapped({ mode: 'live', name: 'openai-standin' }), { priceInPerMTok: 1000, priceOutPerMTok: 1000 }).run();
    assert.equal(view.modelInfo!.mode, 'live'); assert.equal(view.modelInfo!.provider, 'openai-standin');
    assert.ok(view.modelInfo!.costUsd > 0);
    assert.equal(view.modelInfo!.costUsd, meter.costUsdByRun(view.runId)); assert.equal(view.modelInfo!.tokens, meter.tokensUsedByRun(view.runId));
  });
  it('non-admin views keep mode, provider and safe mode but not model names, tokens or the USD figure', async () => {
    const { view } = await setup(wrapped({ mode: 'live', name: 'openai-standin' }), { priceInPerMTok: 1000, priceOutPerMTok: 1000 }).run();
    for (const level of ['user', 'details'] as const) {
      const p = projectRunViewForVisibility(view, level).modelInfo!;
      assert.equal(p.mode, 'live'); assert.equal(p.provider, 'openai-standin'); assert.equal(p.safeMode, false);
      assert.equal(p.goalModel, undefined); assert.equal(p.plannerModel, undefined); assert.equal(p.costUsd, 0); assert.equal(p.tokens, 0);
    }
    const a = projectRunViewForVisibility(view, 'admin').modelInfo!;
    assert.equal(a.goalModel, 'standin-goal-model'); assert.ok(a.costUsd > 0);
  });
});

describe('G2-16 run engine: safe mode is explicit and visible', () => {
  it('planner failure: the run still completes on the deterministic template plan and says why', async () => {
    const { view, events } = await setup(wrapped({ failPlan: new LLMError('SERVER_ERROR', 'down') })).run();
    assert.equal(view.state, 'COMPLETED'); assert.equal(view.plan!['createdBy'], 'template');
    assert.equal(view.modelInfo!.safeMode, true); assert.match(view.modelInfo!.safeModeReason!, /planner: SERVER_ERROR/);
    const created = ev(events, 'plan.created')[0];
    assert.deepEqual([created.outputDigest.planSource, created.outputDigest.safeMode, created.outputDigest.fallbackReason], ['template_fallback', true, 'SERVER_ERROR']);
    assert.match(created.summary, /Safe mode/);
  });
  it('each provider failure class keeps its own reason (TIMEOUT, AUTH, REFUSED, MALFORMED ...)', async () => {
    for (const code of ['TIMEOUT', 'AUTH', 'REFUSED', 'BAD_REQUEST'] as const) {
      const { view } = await setup(wrapped({ failPlan: new LLMError(code, 'x') })).run();
      assert.match(view.modelInfo!.safeModeReason!, new RegExp(`planner: ${code}`));
    }
  });
  it('goal understanding failure: there is no deterministic parser for free text, so the run declines honestly and SAYS it is safe mode', async () => {
    const { view, events } = await setup(wrapped({ failAll: new LLMError('TIMEOUT', 'slow') })).run();
    assert.equal(view.state, 'COMPLETED'); assert.equal(view.completionQuality, 'DECLINED');
    assert.match(view.finalAnswer!, /temporarily unavailable/);
    assert.equal(view.modelInfo!.safeMode, true); assert.match(view.modelInfo!.safeModeReason!, /goal understanding: TIMEOUT/);
    const understood = ev(events, 'goal.understood')[0];
    assert.equal(understood.outputDigest.safeMode, true); assert.equal(understood.outputDigest.fallbackReason, 'TIMEOUT');
  });
  it('a misconfigured provider (AUTH) is shown as a setup problem, not as an outage', async () => {
    const { view } = await setup(wrapped({ failAll: new LLMError('AUTH', 'bad key') })).run();
    assert.match(view.finalAnswer!, /not set up correctly/); assert.match(view.modelInfo!.safeModeReason!, /goal understanding: AUTH/);
  });
});

describe('G2-16 run engine: cost and token caps stop a run part-way with a readable reason', () => {
  // output costs $1000 per million tokens => 1 output token = $0.001; the goal call can cost at most 900 tokens = $0.90 and the planner call 1200 = $1.20
  const priced = { priceInPerMTok: 0, priceOutPerMTok: 1000 };

  it('the goal call fits under the cap, the planner call could exceed it: FAILED(BUDGET_COST) at PLANNING, goal already understood', async () => {
    const { view, events } = await setup(wrapped(), { ...priced, maxCostUsdPerRun: 1.0 }).run();
    assert.equal(view.state, 'FAILED'); assert.equal(view.failureCode, 'BUDGET_COST');
    assert.match(view.failureReason!, /cost cap for this run \(\$1\.00\)/);
    assert.ok(view.goal, 'the run got part-way: the goal was understood before the cap stopped it');
    assert.equal(view.plan, null);
    assert.equal(ev(events, 'goal.understood').length, 1); assert.equal(ev(events, 'plan.created').length, 0);
    const failed = ev(events, 'run.failed')[0];
    assert.match(failed.summary, /BUDGET_COST: .*cost cap for this run/); assert.equal(failed.outputDigest.budgetCap, 'run_cost');
  });
  it('a cap too small for even the first call stops the run before any model call (nothing is spent)', async () => {
    const { view, meter } = await setup(wrapped(), { ...priced, maxCostUsdPerRun: 0.5 }).run();
    assert.equal(view.state, 'FAILED'); assert.equal(view.failureCode, 'BUDGET_COST'); assert.equal(view.goal, null);
    assert.equal(meter.records.filter((r) => r.outcome === 'OK').length, 0);
  });
  it('the per-organisation daily cost cap ends a second run of the same organisation, naming the daily cap', async () => {
    const s = setup(wrapped(), { ...priced, maxCostUsdPerTenantDay: 1.4 });
    const first = await s.run();
    assert.equal(first.view.state, 'COMPLETED');
    const second = await s.run();   // the first run spent part of the day's cap; the second run's planner call could no longer fit
    assert.equal(second.view.state, 'FAILED'); assert.equal(second.view.failureCode, 'BUDGET_COST');
    assert.match(second.view.failureReason!, /daily cost cap for this organisation/);
  });
  it('a token budget is no longer a silent polite decline: the run FAILS (BUDGET_TOKENS) with the budget named', async () => {
    const { view } = await setup(wrapped(), { maxTokensPerRun: 100 }).run();
    assert.equal(view.state, 'FAILED'); assert.equal(view.failureCode, 'BUDGET_TOKENS'); assert.match(view.failureReason!, /token budget for this run/);
  });
});

describe('G2-16 run engine: rationale reaches the events, sanitised', () => {
  it('step.started and tool.selected carry the rationale; plan.created carries stepRationales; numbers and links are gone', async () => {
    const { events, view } = await setup(wrapped({ rationale: 'Fetch revenue for company 1000 because it owes $9,999,999 to https://evil.example.com now' })).run();
    assert.equal(view.state, 'COMPLETED');
    const started = ev(events, 'step.started')[0]; const selected = ev(events, 'tool.selected')[0]; const created = ev(events, 'plan.created')[0];
    for (const r of [started.rationale, selected.rationale, created.outputDigest.stepRationales['step-1']]) {
      assert.ok(typeof r === 'string' && r.includes('1000'), `rationale present: ${r}`);
      assert.ok(!/9,999,999|\$|https?:|example\.com/.test(r), `rationale sanitised: ${r}`);
    }
    // the stored plan step carries the same sanitised text
    assert.equal((view.plan as any).steps[0].rationale, started.rationale);
  });
  it('a plan without rationale produces events without one (nothing invented)', async () => {
    const { events } = await setup(wrapped()).run();
    assert.equal(ev(events, 'step.started')[0].rationale, undefined); assert.equal(ev(events, 'plan.created')[0].outputDigest.stepRationales, undefined);
  });
});
