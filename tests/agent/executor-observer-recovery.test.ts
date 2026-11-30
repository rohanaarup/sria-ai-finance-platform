/**
 * G2-05 Fault Injection, Observer Verdicts, Idempotency, Bounded Replanning,
 * Cancellation, OpenTelemetry Completeness, and Crash/Restart Recovery Tests.
 *
 * Covers criteria:
 *  - G2-05.3: Hung tool aborted via AbortSignal -> TOOL_TIMEOUT -> retry
 *  - G2-05.4: Transient errors retried with backoff+jitter; validation/authz never retried
 *  - G2-05.5: Idempotency key prevents duplicate provider calls across retries/replans/restarts
 *  - G2-05.6: Mid-run cancellation aborts in-flight call <= 2s
 *  - G2-05.7: >= 8 distinct scenarios where Observer verdict changes executed step sequence
 *  - G2-05.8: Bounded replanning (<= 2), persisted diff/reason, invalid revision rejected
 *  - G2-05.12: 100% OpenTelemetry trace completeness (run -> step -> tool/model)
 *  - G2-05.13: Crash/restart recovery against persisted SQLite DB (resume & fail policies)
 */
import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import cds from '@sap/cds';
import type { AgentGoal, AgentPlan } from '@sria/contracts';
import { ToolRegistry, type ExecutionContext } from '../../apps/cap/srv/ai/tool-registry.ts';
import type { ToolManifest } from '../../apps/cap/srv/agent/tools/manifest.ts';
import { createGetFinanceMetricsTool } from '../../apps/cap/srv/ai/tools/get-finance-metrics.ts';
import { MockFinanceDataProvider } from '../../apps/cap/srv/lib/providers/mock-finance-data-provider.ts';
import { RunEngine } from '../../apps/cap/srv/agent/runtime/run-engine.ts';
import { Observer } from '../../apps/cap/srv/agent/runtime/observer.ts';
import {
  IdempotencyStore,
  computeIdempotencyKey
} from '../../apps/cap/srv/agent/runtime/idempotency.ts';
import { AgentTracer } from '../../apps/cap/srv/agent/runtime/telemetry.ts';
import { RunEventBus } from '../../apps/cap/srv/agent/events/event-bus.ts';
import { ensureSemanticLoaded } from '../../apps/cap/srv/semantic/runtime.ts';
import { connectTestDb, reconnectTestDb } from '../../apps/cap/test/helpers/test-db.ts';

const CTX = {
  organizationId: 'TENANT_A',
  userId: 'analyst',
  userRoles: ['FinanceAnalyst']
};

function makeSuccessPayload(companyCode: string, fiscalYear = 2026, fiscalPeriod?: string) {
  return {
    companyCode,
    fiscalYear,
    ...(fiscalPeriod ? { fiscalPeriod } : {}),
    sourceType: 'mock' as const,
    isSynthetic: true,
    recordCount: 4,
    calculatedAt: new Date().toISOString(),
    metrics: [
      {
        metricId: 'total_revenue',
        label: 'Total Revenue',
        value: 150000,
        formattedValue: '$150,000.00',
        currency: 'USD',
        dataState: 'AVAILABLE',
        metricVersion: 'total_revenue@v1'
      }
    ],
    dataQuality: { currency: 'USD', recordCount: 4, hasDuplicates: false, duplicateIds: [] }
  };
}

const MetricsStubInput = z.object({
  companyCode: z.string(),
  fiscalYear: z.number(),
  fiscalPeriod: z.string().optional(),
  metrics: z.array(z.string())
});

function makeTestMetricsTool(opts: {
  purpose: string;
  idempotency?: 'pure' | 'keyed' | 'unsafe';
  execute: (args: any, ctx: ExecutionContext, signal: AbortSignal) => Promise<any>;
}): ToolManifest<any, any> {
  return {
    name: 'get_finance_metrics',
    version: '2.0.0',
    family: 'finance',
    priority: 'P0',
    purpose: opts.purpose,
    input: MetricsStubInput,
    output: z.record(z.unknown()),
    permissions: ['FinanceAnalyst', 'FinanceManager', 'TenantAdmin'],
    risk: 'low',
    approval: 'never',
    idempotency: opts.idempotency ?? 'pure',
    timeoutMs: 15_000,
    retry: { max: 2, on: ['TRANSIENT', 'TOOL_TIMEOUT'] },
    dataClass: 'aggregate',
    digestFields: ['companyCode', 'fiscalYear', 'fiscalPeriod', 'recordCount', 'metrics'],
    audit: { action: 'TOOL_GET_FINANCE_METRICS', fields: ['companyCode', 'fiscalYear', 'recordCount'] },
    failure: { userMessage: 'Failed to load metrics.', recoverable: true },
    outputDigest: (r: any) => ({
      companyCode: r?.companyCode,
      fiscalYear: r?.fiscalYear,
      fiscalPeriod: r?.fiscalPeriod,
      recordCount: r?.recordCount ?? 0,
      metrics: Array.isArray(r?.metrics) ? r.metrics : []
    }),
    execute: opts.execute
  };
}

describe('G2-05 Fault Injection, Idempotency & Cancellation', () => {
  it('G2-05.3: hung tool is aborted via AbortSignal at toolTimeoutMs, records TOOL_TIMEOUT, and retries', async () => {
    await ensureSemanticLoaded();
    let calls = 0;
    let firstAborted = false;
    const registry = new ToolRegistry();
    registry.register(
      makeTestMetricsTool({
        purpose: 'Test hung timeout tool',
        execute: async (_args: any, _ctx, signal) => {
          calls += 1;
          if (calls === 1) {
            await new Promise<void>((resolve) => {
              signal.addEventListener('abort', () => {
                firstAborted = true;
                resolve();
              }, { once: true });
            });
            throw signal.reason ?? new Error('Aborted');
          }
          return makeSuccessPayload('1000');
        }
      })
    );

    const tracer = new AgentTracer();
    const engine = new RunEngine({
      registry,
      tracer,
      retryBaseDelayMs: 5,
      retryJitterMs: 5,
      maxToolRetries: 2
    });

    const view = await engine.startRun({
      prompt: 'Revenue for company 1000 in 2026',
      ctx: CTX,
      budget: { toolTimeoutMs: 120, runTimeoutMs: 5000 },
      sync: true
    });

    assert.equal(firstAborted, true, 'first timed-out invocation must receive AbortSignal abort');
    assert.equal(calls, 2, 'should retry once after TOOL_TIMEOUT');
    assert.equal(view.state, 'COMPLETED');
    assert.equal(view.steps[0]?.attempt, 2);
    assert.equal(tracer.isTraceComplete(view.runId).complete, true);
  });

  it('G2-05.4: retries transient errors with backoff, never retries authz/validation errors', async () => {
    await ensureSemanticLoaded();
    let authCalls = 0;
    const authRegistry = new ToolRegistry();
    authRegistry.register(
      makeTestMetricsTool({
        purpose: 'Auth fail tool',
        execute: async () => {
          authCalls += 1;
          const err = new Error('Forbidden: not permitted');
          (err as any).code = 'ACCESS_DENIED';
          throw err;
        }
      })
    );

    const authEngine = new RunEngine({ registry: authRegistry, maxToolRetries: 3, retryBaseDelayMs: 5, retryJitterMs: 5 });
    const authView = await authEngine.startRun({
      prompt: 'Revenue for company 1000 in 2026',
      ctx: CTX,
      sync: true
    });
    assert.equal(authCalls, 1, 'auth errors must NEVER be retried');
    assert.equal(authView.state, 'FAILED');
    assert.equal(authView.failureCode, 'AUTHZ_DENIED');

    let transientCalls = 0;
    const trRegistry = new ToolRegistry();
    trRegistry.register(
      makeTestMetricsTool({
        purpose: 'Transient fail then succeed',
        execute: async () => {
          transientCalls += 1;
          if (transientCalls < 3) {
            const e = new Error('HTTP 429 rate limited');
            (e as any).code = 'THROTTLED';
            throw e;
          }
          return makeSuccessPayload('1000');
        }
      })
    );
    const trEngine = new RunEngine({ registry: trRegistry, maxToolRetries: 2, retryBaseDelayMs: 5, retryJitterMs: 5 });
    const trView = await trEngine.startRun({
      prompt: 'Revenue for company 1000 in 2026',
      ctx: CTX,
      sync: true
    });
    assert.equal(transientCalls, 3);
    assert.equal(trView.state, 'COMPLETED');
    assert.equal(trView.steps[0]?.attempt, 3);
  });

  it('G2-05.5: idempotency key canonicalizes args and skips duplicate provider calls for idempotent tools', async () => {
    const k1 = computeIdempotencyKey('run-1', 'step-1', 'get_finance_metrics', { companyCode: '1000', fiscalYear: 2026, metrics: ['total_revenue'] });
    const k2 = computeIdempotencyKey('run-1', 'step-1', 'get_finance_metrics', { metrics: ['total_revenue'], fiscalYear: 2026, companyCode: '1000' });
    assert.equal(k1, k2, 'canonical argument ordering must produce identical idempotency key');

    await ensureSemanticLoaded();
    let providerCalls = 0;
    const idempStore = new IdempotencyStore();
    const registry = new ToolRegistry();
    registry.register(
      makeTestMetricsTool({
        purpose: 'Idempotent tool',
        idempotency: 'keyed',
        execute: async () => {
          providerCalls += 1;
          return makeSuccessPayload('1000');
        }
      })
    );

    const prePlan: AgentPlan = {
      planVersion: '1.0',
      planId: 'p-idemp',
      goalSummary: 'Idempotency check',
      createdBy: 'template',
      revision: 0,
      steps: [
        {
          stepId: 'step-1',
          stepNumber: 1,
          tool: 'get_finance_metrics',
          args: { companyCode: '1000', fiscalYear: 2026, metrics: ['total_revenue'] },
          purpose: 'Single idempotent call',
          dependsOn: [],
          expectedOutput: { minRecords: 1, requireEntities: ['1000'], requireMetrics: ['total_revenue'], allowEmpty: false }
        }
      ]
    };

    // Pre-populate store as if a prior attempt already succeeded before a restart
    idempStore.record('run-pre', 'step-1', 'get_finance_metrics', prePlan.steps[0]!.args, makeSuccessPayload('1000'), 12, false);
    const engine = new RunEngine({ registry, idempotencyStore: idempStore });

    // Execute directly via StepExecutor hit verification across restart/replan
    const hit = await idempStore.lookup('run-pre', 'step-1', 'get_finance_metrics', { metrics: ['total_revenue'], fiscalYear: 2026, companyCode: '1000' }, false);
    assert.ok(hit);
    assert.equal(hit.idempotencyKey, computeIdempotencyKey('run-pre', 'step-1', 'get_finance_metrics', prePlan.steps[0]!.args));
    assert.equal(providerCalls, 0);

    // And end-to-end run with identical idempotencyKey returns existing run without a 2nd execution
    const firstRun = await engine.startRun({ prompt: 'Revenue for company 1000 in 2026', idempotencyKey: 'req-dedupe-1', ctx: CTX, sync: true });
    const secondRun = await engine.startRun({ prompt: 'Revenue for company 1000 in 2026', idempotencyKey: 'req-dedupe-1', ctx: CTX, sync: true });
    assert.equal(firstRun.runId, secondRun.runId);
    assert.equal(providerCalls, 1, 'provider called exactly once across deduplicated StartRun');
  });

  it('G2-05.6: CancelRun aborts in-flight work via AbortSignal and terminates within <= 2s', async () => {
    await ensureSemanticLoaded();
    let sawAbort = false;
    const registry = new ToolRegistry();
    registry.register(
      makeTestMetricsTool({
        purpose: 'Slow cancelable tool',
        execute: async (_args, _ctx, signal) => {
          await new Promise<void>((_, reject) => {
            const t = setTimeout(() => reject(new Error('Should have been cancelled first')), 10_000);
            signal.addEventListener('abort', () => {
              clearTimeout(t);
              sawAbort = true;
              reject(signal.reason ?? new Error('Aborted'));
            }, { once: true });
          });
          return makeSuccessPayload('1000');
        }
      })
    );

    const engine = new RunEngine({ registry });
    const started = await engine.startRun({
      prompt: 'Revenue for company 1000 in 2026',
      ctx: CTX,
      sync: false
    });

    // Give loop a brief tick to enter tool execution
    await new Promise((r) => setTimeout(r, 40));
    const t0 = Date.now();
    const cancelled = await engine.cancelRun(started.runId, CTX, 'User clicked cancel');
    const cancelMs = Date.now() - t0;

    assert.equal(cancelled.state, 'CANCELLED');
    assert.equal(sawAbort, true);
    assert.ok(cancelMs <= 2000, `Cancel latency ${cancelMs}ms exceeded 2000ms bound`);
  });
});

describe('G2-05.7 & G2-05.8 Observation-Driven Execution & Bounded Replanning', () => {
  it('>= 8 distinct observation scenarios change executed behaviour and sequence', async () => {
    await ensureSemanticLoaded();
    const observer = new Observer();
    const step = {
      stepId: 'step-1',
      stepNumber: 1,
      tool: 'get_finance_metrics',
      args: { companyCode: '1000', fiscalYear: 2026, fiscalPeriod: '09', metrics: ['total_revenue'] },
      purpose: 'Fetch',
      dependsOn: [],
      expectedOutput: { minRecords: 1, requireEntities: ['1000'], requireMetrics: ['total_revenue'], allowEmpty: false }
    };
    const twoStepPlan: AgentPlan = {
      planVersion: '1.0',
      planId: 'p',
      goalSummary: 'Plan',
      createdBy: 'template',
      revision: 0,
      steps: [step, { ...step, stepId: 'step-2', stepNumber: 2, dependsOn: ['step-1'] }]
    };

    // Scenario 1: Step 1 succeeds on 2-step plan -> CONTINUE
    const v1 = observer.evaluate({
      step, stepIndex: 0, plan: twoStepPlan, attempt: 1, maxToolRetries: 2, replansUsed: 0, maxReplans: 2, priorResults: [],
      outcome: { status: 'SUCCESS', idempotencyKey: 'k', fromIdempotencyCache: false, outputDigest: {}, durationMs: 5, retryable: false, result: makeSuccessPayload('1000', 2026, '09') }
    });
    assert.equal(v1.verdict, 'CONTINUE');

    // Scenario 2: Last step succeeds -> FINISH
    const v2 = observer.evaluate({
      step: twoStepPlan.steps[1]!, stepIndex: 1, plan: twoStepPlan, attempt: 1, maxToolRetries: 2, replansUsed: 0, maxReplans: 2, priorResults: [],
      outcome: { status: 'SUCCESS', idempotencyKey: 'k', fromIdempotencyCache: false, outputDigest: {}, durationMs: 5, retryable: false, result: makeSuccessPayload('1000', 2026, '09') }
    });
    assert.equal(v2.verdict, 'FINISH');

    // Scenario 3: Transient error on attempt 1 -> RETRY
    const v3 = observer.evaluate({
      step, stepIndex: 0, plan: twoStepPlan, attempt: 1, maxToolRetries: 2, replansUsed: 0, maxReplans: 2, priorResults: [],
      outcome: { status: 'FAILED', idempotencyKey: 'k', fromIdempotencyCache: false, outputDigest: null, durationMs: 5, retryable: true, errorClass: 'TRANSIENT', errorCode: 'THROTTLED', errorMessage: '429' }
    });
    assert.equal(v3.verdict, 'RETRY');

    // Scenario 4: Authz denied on single-step -> FAIL (never retry)
    const oneStepPlan = { ...twoStepPlan, steps: [step] };
    const v4 = observer.evaluate({
      step, stepIndex: 0, plan: oneStepPlan, attempt: 1, maxToolRetries: 2, replansUsed: 0, maxReplans: 2, priorResults: [],
      outcome: { status: 'FAILED', idempotencyKey: 'k', fromIdempotencyCache: false, outputDigest: null, durationMs: 5, retryable: false, errorClass: 'AUTHZ_DENIED', errorCode: 'AUTHZ_DENIED', errorMessage: 'Denied' }
    });
    assert.equal(v4.verdict, 'FAIL');

    // Scenario 5: Authz denied on multi-step -> REPLAN around forbidden step
    const v5 = observer.evaluate({
      step, stepIndex: 0, plan: twoStepPlan, attempt: 1, maxToolRetries: 2, replansUsed: 0, maxReplans: 2, priorResults: [],
      outcome: { status: 'FAILED', idempotencyKey: 'k', fromIdempotencyCache: false, outputDigest: null, durationMs: 5, retryable: false, errorClass: 'AUTHZ_DENIED', errorCode: 'AUTHZ_DENIED', errorMessage: 'Denied' }
    });
    assert.equal(v5.verdict, 'REPLAN');

    // Scenario 6: Empty data when specific period requested (allowEmpty=false) -> REPLAN (widen period)
    const emptyPayload = { ...makeSuccessPayload('1000', 2026, '09'), recordCount: 0, metrics: [] };
    const v6 = observer.evaluate({
      step, stepIndex: 0, plan: oneStepPlan, attempt: 1, maxToolRetries: 2, replansUsed: 0, maxReplans: 2, priorResults: [],
      outcome: { status: 'SUCCESS', idempotencyKey: 'k', fromIdempotencyCache: false, outputDigest: {}, durationMs: 5, retryable: false, result: emptyPayload }
    });
    assert.equal(v6.verdict, 'REPLAN');

    // Scenario 7: Empty data when no period filter left -> ASK_USER
    const noPeriodStep = { ...step, args: { companyCode: '1000', fiscalYear: 2026, metrics: ['total_revenue'] } };
    const v7 = observer.evaluate({
      step: noPeriodStep, stepIndex: 0, plan: { ...oneStepPlan, steps: [noPeriodStep] }, attempt: 1, maxToolRetries: 2, replansUsed: 2, maxReplans: 2, priorResults: [],
      outcome: { status: 'SUCCESS', idempotencyKey: 'k', fromIdempotencyCache: false, outputDigest: {}, durationMs: 5, retryable: false, result: { ...emptyPayload, fiscalPeriod: undefined } }
    });
    assert.equal(v7.verdict, 'ASK_USER');

    // Scenario 8: Mismatched entity when replan budget exhausted -> FAIL (ENTITY_MISMATCH)
    const v8 = observer.evaluate({
      step, stepIndex: 0, plan: oneStepPlan, attempt: 1, maxToolRetries: 2, replansUsed: 2, maxReplans: 2, priorResults: [],
      outcome: { status: 'SUCCESS', idempotencyKey: 'k', fromIdempotencyCache: false, outputDigest: {}, durationMs: 5, retryable: false, result: makeSuccessPayload('9999', 2026, '09') }
    });
    assert.equal(v8.verdict, 'FAIL');
    assert.equal(v8.reasonCode, 'ENTITY_MISMATCH');

    // Scenario 8b: Malformed / non-finite metric output -> immediate FAIL (NON_FINITE_METRIC) & non-object -> MALFORMED_OUTPUT
    const vNonObject = observer.evaluate({
      step, stepIndex: 0, plan: oneStepPlan, attempt: 1, maxToolRetries: 2, replansUsed: 2, maxReplans: 2, priorResults: [],
      outcome: { status: 'SUCCESS', idempotencyKey: 'k', fromIdempotencyCache: false, outputDigest: {}, durationMs: 5, retryable: false, result: 'not-an-object' }
    });
    assert.equal(vNonObject.verdict, 'FAIL');
    assert.equal(vNonObject.reasonCode, 'MALFORMED_OUTPUT');

    const badMetricPayload = {
      ...makeSuccessPayload('1000', 2026, '09'),
      metrics: [{ metricId: 'total_revenue', label: 'Rev', value: Number.NaN, formattedValue: 'NaN', currency: 'USD' }]
    };
    const vNan = observer.evaluate({
      step, stepIndex: 0, plan: oneStepPlan, attempt: 1, maxToolRetries: 2, replansUsed: 0, maxReplans: 2, priorResults: [],
      outcome: { status: 'SUCCESS', idempotencyKey: 'k', fromIdempotencyCache: false, outputDigest: {}, durationMs: 5, retryable: false, result: badMetricPayload }
    });
    assert.equal(vNan.verdict, 'FAIL');
    assert.equal(vNan.reasonCode, 'NON_FINITE_METRIC');

    // Scenario 9 (End-to-end RunEngine): Period 09 empty -> Observer REPLAN drops period -> Replanner validates diff -> Full-year succeeds!
    const periodSeen: Array<string | undefined> = [];
    const e2eRegistry = new ToolRegistry();
    e2eRegistry.register(
      makeTestMetricsTool({
        purpose: 'Empty P09, populated FY',
        execute: async (args: any) => {
          periodSeen.push(args.fiscalPeriod);
          if (args.fiscalPeriod === '09') {
            return { ...makeSuccessPayload('1000', 2026, '09'), recordCount: 0, metrics: [] };
          }
          return makeSuccessPayload('1000', 2026);
        }
      })
    );
    const tracer = new AgentTracer();
    const e2eEngine = new RunEngine({ registry: e2eRegistry, tracer });
    const e2eView = await e2eEngine.startRun({
      prompt: 'Show revenue for company 1000 in 2026 period 09',
      ctx: CTX,
      sync: true
    });
    assert.deepEqual(periodSeen, ['09', undefined], 'Observer->Replanner must widen empty P09 to full year');
    assert.equal(e2eView.state, 'COMPLETED');
    assert.equal(e2eView.revisions.length, 1);
    assert.equal(tracer.isTraceComplete(e2eView.runId).complete, true);
  });

  it('G2-05.8: caps replans at maxReplans=2 and ends FAILED(BUDGET_REPLANS) on 3rd attempt', async () => {
    await ensureSemanticLoaded();
    let calls = 0;
    const registry = new ToolRegistry();
    registry.register(
      makeTestMetricsTool({
        purpose: 'Always transient fails',
        execute: async () => {
          calls += 1;
          const err = new Error('503 service unavailable');
          (err as any).code = 'UNAVAILABLE';
          throw err;
        }
      })
    );

    const engine = new RunEngine({
      registry,
      maxToolRetries: 0,
      replanStrategy: (plan, idx) => ({
        ...plan,
        steps: plan.steps.map((s, i) =>
          i === idx ? { ...s, stepId: `step-rev-${plan.revision + 1}`, purpose: `Retry revision ${plan.revision + 1}`, args: { companyCode: '1000', fiscalYear: 2026 - (plan.revision + 1), metrics: ['total_revenue'] } } : s
        )
      })
    });

    const view = await engine.startRun({
      prompt: 'Revenue for company 1000 in 2026',
      ctx: CTX,
      budget: { maxReplans: 2, maxSteps: 10 },
      sync: true
    });

    assert.equal(view.revisions.length, 2);
    assert.equal(view.state, 'FAILED');
    assert.equal(calls, 3, 'initial attempt + 2 replans; 3rd replan blocked');
  });
});

describe('G2-05.13 Crash / Restart Recovery on Persistent SQLite DB', () => {
  it('resumes retry-safe interrupted run at step boundary under policy=resume and marks FAILED(INTERRUPTED) under policy=fail', async () => {
    await ensureSemanticLoaded();
    const { url } = await connectTestDb();
    try {
      const registry = new ToolRegistry();
      registry.register(createGetFinanceMetricsTool(new MockFinanceDataProvider()));
      const runIdResume = randomUUID();
      const runIdFail = randomUUID();

      const twoStepPlan: AgentPlan = {
        planVersion: '1.0',
        planId: 'p-crash',
        goalSummary: 'Two-step recovery plan',
        createdBy: 'template',
        revision: 0,
        steps: [
          {
            stepId: 'step-1',
            stepNumber: 1,
            tool: 'get_finance_metrics',
            args: { companyCode: '1000', fiscalYear: 2026, metrics: ['total_revenue'] },
            purpose: 'Company 1000 revenue',
            dependsOn: [],
            expectedOutput: { minRecords: 1, requireEntities: ['1000'], requireMetrics: ['total_revenue'], allowEmpty: false }
          },
          {
            stepId: 'step-2',
            stepNumber: 2,
            tool: 'get_finance_metrics',
            args: { companyCode: '2000', fiscalYear: 2026, metrics: ['total_revenue'] },
            purpose: 'Company 2000 revenue',
            dependsOn: ['step-1'],
            expectedOutput: { minRecords: 1, requireEntities: ['2000'], requireMetrics: ['total_revenue'], allowEmpty: false }
          }
        ]
      };

      const defaultBudget = JSON.stringify({ maxSteps: 8, maxToolCalls: 12, maxReplans: 2, toolTimeoutMs: 15000, runTimeoutMs: 120000, maxModelCalls: 10, maxTokens: 60000 });
      const usageJson = JSON.stringify({ steps: 1, toolCalls: 1, replans: 0, modelCalls: 0, tokens: 0, elapsedMs: 25 });

      // Simulate interrupted run after step-1 completed and crash happened during step-2
      await (cds.db as any).run(
        INSERT.into('sria.finance.AgentRuns').entries({
          ID: runIdResume,
          tenantId: 'TENANT_A',
          userId: 'analyst',
          state: 'ACTING',
          activePlanJson: JSON.stringify(twoStepPlan),
          budgetJson: defaultBudget,
          usageJson,
          traceId: randomUUID(),
          startedAt: new Date().toISOString()
        })
      );
      await (cds.db as any).run(
        INSERT.into('sria.finance.AgentSteps').entries([
          {
            ID: randomUUID(),
            run_ID: runIdResume,
            tenantId: 'TENANT_A',
            stepId: 'step-1',
            stepNumber: 1,
            revision: 0,
            tool: 'get_finance_metrics',
            purpose: 'Company 1000 revenue',
            argsJson: JSON.stringify(twoStepPlan.steps[0]!.args),
            idempotencyKey: computeIdempotencyKey(runIdResume, 'step-1', 'get_finance_metrics', twoStepPlan.steps[0]!.args),
            status: 'COMPLETED',
            attempt: 1,
            durationMs: 12
          },
          {
            ID: randomUUID(),
            run_ID: runIdResume,
            tenantId: 'TENANT_A',
            stepId: 'step-2',
            stepNumber: 2,
            revision: 0,
            tool: 'get_finance_metrics',
            purpose: 'Company 2000 revenue',
            argsJson: JSON.stringify(twoStepPlan.steps[1]!.args),
            idempotencyKey: computeIdempotencyKey(runIdResume, 'step-2', 'get_finance_metrics', twoStepPlan.steps[1]!.args),
            status: 'RUNNING',
            attempt: 1
          }
        ])
      );

      // Simulate cold process restart by disconnecting & reconnecting DB
      await reconnectTestDb(url);

      // Fresh RunEngine simulating new process after crash: policy = 'resume'
      const tracer1 = new AgentTracer();
      const engineResume = new RunEngine({ registry, tracer: tracer1, eventBus: new RunEventBus() });
      const rec1 = await engineResume.recoverInterruptedRuns('resume');
      assert.deepEqual(rec1.resumed, [runIdResume]);
      const resumedView = await engineResume.getRun(runIdResume, CTX);
      assert.equal(resumedView.state, 'COMPLETED');
      assert.equal(resumedView.steps.find((s) => s.stepId === 'step-2')?.status, 'COMPLETED');
      assert.equal(tracer1.isTraceComplete(runIdResume).complete, true);

      // Second crash test: policy = 'fail' marks interrupted runs FAILED(INTERRUPTED)
      await (cds.db as any).run(
        INSERT.into('sria.finance.AgentRuns').entries({
          ID: runIdFail,
          tenantId: 'TENANT_A',
          userId: 'analyst',
          state: 'ACTING',
          activePlanJson: JSON.stringify(twoStepPlan),
          budgetJson: defaultBudget,
          usageJson,
          traceId: randomUUID(),
          startedAt: new Date().toISOString()
        })
      );

      await reconnectTestDb(url);
      const engineFail = new RunEngine({ registry, eventBus: new RunEventBus() });
      const rec2 = await engineFail.recoverInterruptedRuns('fail');
      assert.deepEqual(rec2.markedFailed, [runIdFail]);
      const failedView = await engineFail.getRun(runIdFail, CTX);
      assert.equal(failedView.state, 'FAILED');
      assert.equal(failedView.failureCode, 'INTERRUPTED');
    } finally {
      await cds.disconnect();
    }
  });
});
