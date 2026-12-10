/**
 * G2-16 fix: the run's model label (mock / replay / live, provider, models, cost, tokens, safe mode) is RECORDED with the
 * run, so a run reopened after a restart or on another instance keeps the label it had, and never takes the label of
 * whatever gateway is configured now. STAND-INS ONLY: the "model" is the deterministic MockProvider; nothing is real.
 * A run stored before this field existed shows no label ("model not recorded").
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import cds from '@sap/cds';
import { LLMGateway } from '../srv/ai/gateway/llm-gateway.ts';
import { UsageMeter } from '../srv/ai/gateway/usage-meter.ts';
import { MockProvider } from '../srv/ai/gateway/providers/mock-provider.ts';
import { LLMError } from '../srv/ai/gateway/types.ts';
import type { ProviderV2, ProviderRequest } from '../srv/ai/gateway/types.ts';
import { GoalService } from '../srv/ai/goal/goal-service.ts';
import { LLMPlanner } from '../srv/agent/planner/llm-planner.ts';
import { RunEngine } from '../srv/agent/runtime/run-engine.ts';
import { RunEventBus } from '../srv/agent/events/event-bus.ts';
import { ToolRegistry } from '../srv/ai/tool-registry.ts';
import { createGetFinanceMetricsTool } from '../srv/ai/tools/get-finance-metrics.ts';
import { MockFinanceDataProvider } from '../srv/lib/providers/mock-finance-data-provider.ts';
import { connectTestDb } from './helpers/test-db.ts';
import { ensureSemanticLoaded } from '../srv/semantic/runtime.ts';

const CTX = { organizationId: 'TENANT_A', userId: 'analyst', userRoles: ['FinanceAnalyst'] };
const PROMPT = 'Revenue for company 1000 in 2026';

function provider(o: { failPlan?: LLMError; mode?: 'mock' | 'live'; name?: string } = {}): ProviderV2 {
  const mock = new MockProvider();
  return {
    name: o.name ?? mock.name, mode: o.mode ?? 'mock', isAvailable: async () => true,
    async complete(r: ProviderRequest, s: AbortSignal) {
      if (r.schema?.name === 'AgentPlan' && o.failPlan) throw o.failPlan;
      return mock.complete(r, s);
    }
  };
}
let registry: ToolRegistry;
before(async () => {
  await connectTestDb();   // a freshly deployed SQLite file built from the CDS model
  await ensureSemanticLoaded();
  registry = new ToolRegistry();
  registry.register(createGetFinanceMetricsTool(new MockFinanceDataProvider()));
});
const inTx = <T>(fn: () => Promise<T>): Promise<T> => fn();
function engineFor(p: ProviderV2): RunEngine {
  const meter = new UsageMeter({ priceInPerMTok: 0, priceOutPerMTok: 0, maxTokensPerRun: 1_000_000, maxTokensPerTenantDay: 10_000_000 });
  const gateway = new LLMGateway({ provider: p, meter, models: { fallback: 'standin-model' }, maxRetries: 0, sleep: async () => {}, random: () => 0 });
  return new RunEngine({ registry, gateway, eventBus: new RunEventBus(), goalService: new GoalService({ gateway }), llmPlanner: new LLMPlanner({ gateway, registry }), retryBaseDelayMs: 1, retryJitterMs: 1 });
}

describe('G2-16: the run label is recorded with the run (stand-ins only)', () => {
  it('a mock run reopened by a second engine configured as LIVE still says mock', async () => {
    const view = await inTx(() => engineFor(provider()).startRun({ prompt: PROMPT, ctx: CTX, useLlmPlanner: true, sync: true }));
    assert.equal(view.modelInfo!.mode, 'mock');
    const again = await inTx(() => engineFor(provider({ mode: 'live', name: 'openai-standin' })).getRun(view.runId, CTX));
    assert.equal(again.modelInfo!.mode, 'mock'); assert.equal(again.modelInfo!.provider, 'mock-test-double');
    assert.equal(again.modelInfo!.tokens, view.modelInfo!.tokens);
  });
  it('a run that was in safe mode keeps its safe-mode banner and reason after reopening', async () => {
    const view = await inTx(() => engineFor(provider({ failPlan: new LLMError('TIMEOUT', 'slow') })).startRun({ prompt: PROMPT, ctx: CTX, useLlmPlanner: true, sync: true }));
    assert.equal(view.modelInfo!.safeMode, true);
    const again = await inTx(() => engineFor(provider()).getRun(view.runId, CTX));
    assert.equal(again.modelInfo!.safeMode, true); assert.match(again.modelInfo!.safeModeReason ?? '', /TIMEOUT/);
  });
  it('a stored run with no recorded label shows none (never the current gateway label)', async () => {
    const view = await inTx(() => engineFor(provider()).startRun({ prompt: PROMPT, ctx: CTX, useLlmPlanner: true, sync: true }));
    await (cds as any).db.run((cds as any).ql.UPDATE('sria.finance.AgentRuns').set({ modelInfoJson: null }).where({ ID: view.runId }));
    const again = await inTx(() => engineFor(provider({ mode: 'live', name: 'openai-standin' })).getRun(view.runId, CTX));
    assert.equal(again.modelInfo, undefined);
  });
});
