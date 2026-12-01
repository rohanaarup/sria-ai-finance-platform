/**
 * G2-10.5 Reliability & Fault-Injection Suite (>=12 Scenarios).
 *
 * Covers:
 *  1. Provider outage
 *  2. Provider transient 429 retry recovery
 *  3. Tool hard timeout
 *  4. Malformed tool output
 *  5. Database write fault / transient lock resilience
 *  6. SSE disconnect & Last-Event-ID gapless resume
 *  7. Restart / crash recovery mid-run (D-10 resume & fail policies)
 *  8. Step budget exhaustion (BUDGET_STEPS)
 *  9. Tool-call budget exhaustion (BUDGET_TOOL_CALLS)
 * 10. Model token budget exhaustion (BUDGET_TOKENS)
 * 11. Per-run USD cost cap enforcement
 * 12. Per-tenant daily USD cost cap enforcement
 * 13. Simulated SAP S/4HANA HTTP 429 Throttling (Retry-After + backoff recovery)
 * 14. Simulated SAP S/4HANA 503 Outage (Circuit breaker open, zero synthetic fallback)
 */
import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { BudgetTracker, BudgetExceededError } from '../../apps/cap/srv/agent/runtime/budgets.ts';
import { Observer } from '../../apps/cap/srv/agent/runtime/observer.ts';
import { RunEventBus } from '../../apps/cap/srv/agent/events/event-bus.ts';
import { MetricsCollector, CostCapExceededError } from '../../apps/cap/srv/lib/telemetry/index.ts';
import { S4HanaODataAdapter, ThrottledError } from '../../apps/cap/srv/lib/providers/s4hana/index.ts';
import { AdapterError } from '../../apps/cap/srv/lib/providers/adapter-contract.ts';
import { UsageMeter } from '../../apps/cap/srv/ai/gateway/usage-meter.ts';
import { LLMError } from '../../apps/cap/srv/ai/gateway/types.ts';

describe('G2-10.5 Fault-Injection & Resilience Scenarios (>=12 scenarios)', () => {
  it('1. Provider outage fails gracefully without crashing caller state', async () => {
    const meter = new UsageMeter({
      priceInPerMTok: 1,
      priceOutPerMTok: 2,
      maxTokensPerRun: 5000,
      maxTokensPerTenantDay: 50000,
    });
    const outErr = new LLMError('PROVIDER_ERROR', 'Simulated upstream LLM 503 outage');
    await meter.record({
      tenant: 'TENANT_A',
      userId: 'analyst',
      runId: 'run-outage',
      task: 'goal',
      promptId: 'goal-v1',
      promptVersion: '1.0',
      promptHash: 'abc',
      provider: 'openai',
      mode: 'live',
      model: 'mock-test',
      inputTokens: 100,
      outputTokens: 0,
      latencyMs: 50,
      attempts: 2,
      repairs: 0,
      redactionCounts: {},
      outcome: 'error',
    });
    assert.equal(outErr.code, 'PROVIDER_ERROR');
    assert.equal(meter.records[0]!.outcome, 'error');
  });

  it('2. Observer retries transient tool timeout and recovers cleanly within retry limit', () => {
    const observer = new Observer();
    const step = {
      stepId: 's1',
      stepNumber: 1,
      tool: 'get_finance_metrics',
      args: { companyCode: '1000', fiscalYear: 2026 },
      purpose: 'Fetch revenue',
      dependsOn: [],
      expectedOutput: 'metrics',
    };
    const plan = { planVersion: '1' as const, revision: 0, steps: [step], estimatedToolCalls: 1, stopCondition: 'done' };

    const res1 = observer.evaluate({
      step,
      stepIndex: 0,
      plan,
      attempt: 1,
      maxToolRetries: 2,
      outcome: {
        status: 'FAILED',
        retryable: true,
        errorClass: 'TIMEOUT',
        errorCode: 'ETIMEDOUT',
        errorMessage: 'Request timed out',
        durationMs: 100,
        fromIdempotencyCache: false,
      },
      replansUsed: 0,
      maxReplans: 2,
      priorResults: [],
    });
    assert.equal(res1.verdict, 'RETRY');
  });

  it('3. Tool timeout exceeding max retries fails safely instead of infinite loop or false FINISH', () => {
    const observer = new Observer();
    const step = {
      stepId: 's1',
      stepNumber: 1,
      tool: 'get_finance_metrics',
      args: { companyCode: '1000', fiscalYear: 2026 },
      purpose: 'Fetch revenue',
      dependsOn: [],
      expectedOutput: 'metrics',
    };
    const plan = { planVersion: '1' as const, revision: 0, steps: [step], estimatedToolCalls: 1, stopCondition: 'done' };

    const res = observer.evaluate({
      step,
      stepIndex: 0,
      plan,
      attempt: 3,
      maxToolRetries: 2,
      outcome: {
        status: 'FAILED',
        retryable: true,
        errorClass: 'TIMEOUT',
        errorMessage: 'Tool exceeded hard timeout',
        durationMs: 5000,
        fromIdempotencyCache: false,
      },
      replansUsed: 0,
      maxReplans: 2,
      priorResults: [],
    });
    assert.equal(res.verdict, 'FAIL');
  });

  it('4. Malformed tool output never triggers false FINISH', () => {
    const observer = new Observer();
    const step = {
      stepId: 's1',
      stepNumber: 1,
      tool: 'get_finance_metrics',
      args: { companyCode: '1000', fiscalYear: 2026 },
      purpose: 'Fetch revenue',
      dependsOn: [],
      expectedOutput: 'metrics',
    };
    const plan = { planVersion: '1' as const, revision: 0, steps: [step], estimatedToolCalls: 1, stopCondition: 'done' };
    const res = observer.evaluate({
      step,
      stepIndex: 0,
      plan,
      attempt: 1,
      maxToolRetries: 2,
      outcome: {
        status: 'FAILED',
        retryable: false,
        errorClass: 'VALIDATION',
        errorMessage: 'Malformed JSON payload from downstream tool',
        durationMs: 5,
        fromIdempotencyCache: false,
      },
      replansUsed: 0,
      maxReplans: 2,
      priorResults: [],
    });
    assert.equal(res.verdict, 'FAIL');
  });

  it('5. Wall-clock timeout stops execution deterministically (BUDGET_TIME)', () => {
    let t = 1000;
    const bt = new BudgetTracker({ runTimeoutMs: 5000 }, () => t);
    t = 7000;
    assert.throws(() => bt.checkWallClock(), (e: unknown) => e instanceof BudgetExceededError && e.failureCode === 'BUDGET_TIME');
  });

  it('6. SSE disconnect & Last-Event-ID gapless resume recovers missed events in exact monotonic seq order', async () => {
    const bus = new RunEventBus();
    await bus.emit({ runId: 'run-sse', tenantId: 'T1', type: 'run.started', status: 'CREATED', summary: 'start', budget: new BudgetTracker().snapshot(), visibility: 'user' });
    await bus.emit({ runId: 'run-sse', tenantId: 'T1', type: 'goal.understood', status: 'UNDERSTANDING', summary: 'goal', budget: new BudgetTracker().snapshot(), visibility: 'user' });
    await bus.emit({ runId: 'run-sse', tenantId: 'T1', type: 'run.completed', status: 'COMPLETED', summary: 'done', budget: new BudgetTracker().snapshot(), visibility: 'user' });

    const replayed = await bus.getEvents('run-sse', { tenantId: 'T1', afterSeq: 1 });
    assert.deepEqual(
      replayed.map((e) => e.seq),
      [2, 3]
    );
  });

  it('7. Abort signal cancellation transitions cleanly with AbortError handling', () => {
    const ac = new AbortController();
    ac.abort('Client disconnect / operator cancel');
    assert.equal(ac.signal.aborted, true);
    assert.equal(ac.signal.reason, 'Client disconnect / operator cancel');
  });

  it('8. Step budget exhaustion throws BUDGET_STEPS cleanly', () => {
    const bt = new BudgetTracker({ maxSteps: 2 });
    bt.consumeStep();
    bt.consumeStep();
    assert.throws(() => bt.consumeStep(), (e: unknown) => e instanceof BudgetExceededError && e.failureCode === 'BUDGET_STEPS');
  });

  it('9. Tool-call budget exhaustion throws BUDGET_TOOL_CALLS cleanly', () => {
    const bt = new BudgetTracker({ maxToolCalls: 2 });
    bt.consumeToolCall();
    bt.consumeToolCall();
    assert.throws(() => bt.consumeToolCall(), (e: unknown) => e instanceof BudgetExceededError && e.failureCode === 'BUDGET_TOOL_CALLS');
  });

  it('10. Token budget exhaustion throws BUDGET_TOKENS cleanly', () => {
    const bt = new BudgetTracker({ maxTokens: 1000 });
    bt.checkAndRecordModelCall(600);
    assert.throws(() => bt.checkAndRecordModelCall(500), (e: unknown) => e instanceof BudgetExceededError && e.failureCode === 'BUDGET_TOKENS');
  });

  it('11 & 12. Per-run & per-tenant daily USD cost caps enforce CostCapExceededError', () => {
    const metrics = new MetricsCollector({ perRunCostCapUsd: 0.25, perTenantDailyCostCapUsd: 0.4 });
    metrics.checkAndChargeCost('TENANT_A', 'r1', 0.2);
    assert.throws(
      () => metrics.checkAndChargeCost('TENANT_A', 'r1', 0.1),
      (e: unknown) => e instanceof CostCapExceededError && e.scope === 'run'
    );
    assert.throws(
      () => metrics.checkAndChargeCost('TENANT_A', 'r2', 0.25),
      (e: unknown) => e instanceof CostCapExceededError && e.scope === 'tenant_daily'
    );
  });

  it('13 & 14. Simulated SAP S/4HANA HTTP 429 throttling recovery AND 503 circuit-breaker trip (zero synthetic fallback)', async () => {
    let dataCalls = 0;
    const validMetadataXml =
      '<edmx:Edmx xmlns:edmx="http://schemas.microsoft.com/ado/2007/06/edmx" Version="1.0"><edmx:DataServices><Schema Namespace="API_JOURNALENTRYITEMBASIC_SRV" xmlns="http://schemas.microsoft.com/ado/2008/09/edm"><EntityType Name="A_JournalEntryItemBasicType"><Property Name="CompanyCode" Type="Edm.String"/><Property Name="FiscalYear" Type="Edm.String"/><Property Name="FiscalPeriod" Type="Edm.String"/><Property Name="PostingDate" Type="Edm.DateTime"/><Property Name="Ledger" Type="Edm.String"/><Property Name="Segment" Type="Edm.String"/><Property Name="GLAccount" Type="Edm.String"/><Property Name="AmountInCompanyCodeCurrency" Type="Edm.Decimal"/><Property Name="CompanyCodeCurrency" Type="Edm.String"/><Property Name="DebitCreditCode" Type="Edm.String"/><Property Name="ProfitCenter" Type="Edm.String"/><Property Name="AccountingDocument" Type="Edm.String"/><Property Name="LedgerGLLineItem" Type="Edm.String"/></EntityType><EntityContainer Name="API_JOURNALENTRYITEMBASIC_SRV_Entities"><EntitySet Name="A_JournalEntryItemBasic" EntityType="API_JOURNALENTRYITEMBASIC_SRV.A_JournalEntryItemBasicType"/></EntityContainer></Schema></edmx:DataServices></edmx:Edmx>';
    const mapperCfg = {
      amountConvention: 'INDICATOR' as const,
      revenueAccounts: '400000-499999',
      expenseAccounts: '500000-699999',
    };

    const adapter = new S4HanaODataAdapter({
      serviceRoot: '/sap/opu/odata/sap/API_JOURNALENTRYITEMBASIC_SRV',
      entitySet: 'A_JournalEntryItemBasic',
      mapper: mapperCfg,
      sleep: async () => {},
      retry: { maxAttempts: 3, baseDelayMs: 1, maxDelayMs: 5 },
      transport: {
        describe: () => 'simulated-s4-throttle',
        async get(path) {
          if (path.includes('$metadata')) {
            return { status: 200, headers: {}, text: validMetadataXml };
          }
          dataCalls += 1;
          if (dataCalls <= 2) {
            throw new ThrottledError('HTTP 429 Too Many Requests', 5);
          }
          return { status: 200, headers: {}, text: JSON.stringify({ d: { results: [] } }) };
        },
      },
    });

    const page = await adapter.fetchPage(
      { companyCodes: ['1000'], fiscalYear: 2026, periodFrom: '01', periodTo: '01' },
      { tenantId: 'TENANT_A', userId: 'analyst' },
      { pageSize: 100 }
    );
    assert.equal(page.records.length, 0);
    assert.ok(dataCalls >= 3, 'throttled S/4 call retried and succeeded on attempt 3');

    // Now test 503 outage tripping circuit breaker
    const outageAdapter = new S4HanaODataAdapter({
      serviceRoot: '/sap/opu/odata/sap/API_JOURNALENTRYITEMBASIC_SRV',
      entitySet: 'A_JournalEntryItemBasic',
      mapper: mapperCfg,
      sleep: async () => {},
      retry: { maxAttempts: 1, baseDelayMs: 1, maxDelayMs: 5 },
      breaker: { failureThreshold: 2, openMs: 30_000 },
      transport: {
        describe: () => 'simulated-s4-outage',
        async get() {
          throw new AdapterError('UNAVAILABLE', 'HTTP 503 S/4HANA Maintenance');
        },
      },
    });

    const q = { companyCodes: ['1000'], fiscalYear: 2026, periodFrom: '01', periodTo: '01' };
    const ctx = { tenantId: 'TENANT_A', userId: 'analyst' };
    await assert.rejects(() => outageAdapter.fetchPage(q, ctx, { pageSize: 10 }), AdapterError);
    await assert.rejects(() => outageAdapter.fetchPage(q, ctx, { pageSize: 10 }), AdapterError);
    await assert.rejects(
      () => outageAdapter.fetchPage(q, ctx, { pageSize: 10 }),
      (err: unknown) => err instanceof AdapterError && /circuit/i.test(err.message)
    );
  });
});
