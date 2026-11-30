/**
 * Run Inspector v1 Hook Helpers & ApiClient Agent Runtime Tests (G2-05.10).
 */
import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import type { AgentEvent, AgentRunView } from '@sria/contracts';

process.env.NODE_ENV = 'test';

import { ApiClient, ApiAuthError } from '../src/services/api-client.ts';
import { mergeUniqueEvents, reduceRunFromEvent } from '../src/hooks/agent-run-helpers.ts';

ApiClient.setDemoMode(true);

const BASE_BUDGET = {
  steps: 0,
  toolCalls: 0,
  replans: 0,
  modelCalls: 0,
  tokens: 0,
  elapsedMs: 10
};

function makeRun(runId = 'run-ui-1'): AgentRunView {
  return {
    runId,
    state: 'CREATED',
    promptDigest: 'Show revenue for company 1000 in 2026',
    goal: null,
    plan: null,
    budget: {
      maxSteps: 8,
      maxToolCalls: 12,
      maxReplans: 2,
      toolTimeoutMs: 15000,
      runTimeoutMs: 120000,
      maxModelCalls: 10,
      maxTokens: 60000
    },
    usage: BASE_BUDGET,
    completionQuality: null,
    failureCode: null,
    failureReason: null,
    finalAnswer: null,
    dashboardSpec: null,
    steps: [
      {
        stepId: 'step-1',
        stepNumber: 1,
        revision: 0,
        tool: 'get_finance_metrics',
        purpose: 'Fetch revenue',
        status: 'PENDING',
        attempt: 0,
        durationMs: null,
        errorCode: null,
        errorMessage: null,
        verdict: null,
        verdictReason: null,
        outputDigest: null
      }
    ],
    revisions: [],
    traceId: 'trace-1',
    startedAt: new Date().toISOString(),
    finishedAt: null
  };
}

describe('Run Inspector v1 State & ApiClient', () => {
  it('mergeUniqueEvents orders monotonically by seq and deduplicates replayed Last-Event-ID frames', () => {
    const mk = (seq: number, type: AgentEvent['type'], summary: string): AgentEvent => ({
      runId: 'run-ui-1',
      seq,
      ts: new Date().toISOString(),
      type,
      status: 'ACTING',
      summary,
      evidenceRefs: [],
      budget: BASE_BUDGET,
      visibility: 'user'
    });

    const merged = mergeUniqueEvents(
      [mk(1, 'run.started', 'Started'), mk(3, 'plan.created', 'Planned')],
      [mk(3, 'plan.created', 'Duplicate 3'), mk(2, 'goal.understood', 'Goal'), mk(4, 'step.started', 'Step 1')]
    );
    assert.deepEqual(merged.map((e) => e.seq), [1, 2, 3, 4]);
  });

  it('reduceRunFromEvent drives run state and step card status strictly from server events', () => {
    let view: AgentRunView | null = makeRun();

    view = reduceRunFromEvent(view, {
      runId: 'run-ui-1',
      seq: 2,
      ts: new Date().toISOString(),
      type: 'step.started',
      stepId: 'step-1',
      status: 'RUNNING',
      summary: 'Running step 1',
      evidenceRefs: [],
      budget: { ...BASE_BUDGET, steps: 1 },
      visibility: 'user'
    });
    assert.equal(view?.state, 'ACTING');
    assert.equal(view?.steps[0]?.status, 'RUNNING');

    view = reduceRunFromEvent(view, {
      runId: 'run-ui-1',
      seq: 3,
      ts: new Date().toISOString(),
      type: 'observation.evaluated',
      stepId: 'step-1',
      status: 'FINISH',
      summary: 'All expected metrics matched',
      outputDigest: { verdict: 'FINISH' },
      evidenceRefs: [],
      budget: { ...BASE_BUDGET, steps: 1, toolCalls: 1 },
      visibility: 'user'
    });
    assert.equal(view?.steps[0]?.status, 'COMPLETED');
    assert.equal(view?.steps[0]?.verdict, 'FINISH');

    view = reduceRunFromEvent(view, {
      runId: 'run-ui-1',
      seq: 4,
      ts: new Date().toISOString(),
      type: 'run.completed',
      status: 'COMPLETED',
      summary: 'Done',
      evidenceRefs: [],
      budget: { ...BASE_BUDGET, steps: 1, toolCalls: 1 },
      visibility: 'user'
    });
    assert.equal(view?.state, 'COMPLETED');
  });

  it('ApiClient builds valid demo AgentRunView and builds Last-Event-ID SSE URL', async () => {
    const view = await ApiClient.startAgentRun({ prompt: 'Show total revenue for company 1000 in 2026' });
    assert.equal(view.state, 'COMPLETED');
    assert.ok(view.dashboardSpec);
    assert.equal(
      ApiClient.getAgentEventsUrl('run-123', 4),
      'http://127.0.0.1:4004/api/agent/runs/run-123/events?lastEventId=4'
    );
  });

  it('ApiClient.cancelAgentRun propagates 401/403 as ApiAuthError even in demo mode', async () => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response('Unauthorized', { status: 401 })) as any;
    try {
      await assert.rejects(() => ApiClient.cancelAgentRun('run-1'), ApiAuthError);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('G2-06: client follow-up keyword classifier is retired and StartRun forwards currentSpecJson', async () => {
    assert.equal((ApiClient as any).processFollowUp, undefined, 'ApiClient.processFollowUp must be retired in G2-06');

    const origFetch = globalThis.fetch;
    let capturedBody: Record<string, unknown> | null = null;
    const base = makeRun();
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      capturedBody = JSON.parse(String(init?.body ?? '{}'));
      return new Response(
        JSON.stringify({
          runJson: JSON.stringify({
            ...base,
            state: 'COMPLETED',
            steps: [
              {
                ...base.steps[0]!,
                family: 'dashboard',
                priority: 'P1',
                risk: 'low',
                dataClass: 'aggregate',
                status: 'COMPLETED',
                attempt: 1
              }
            ],
            artifacts: {
              modifyResult: { reusedExistingData: true, preferredChartMode: 'area', summary: 'Updated chart mode' }
            }
          })
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as any;

    // Exercise live StartRun payload path by temporarily disabling demo mode
    ApiClient.setDemoMode(false);
    try {
      const dummySpec = {
        version: '1.0' as const,
        dashboardId: '00000000-0000-4000-8000-000000000001',
        title: 'Test Spec',
        organizationId: 'TENANT_A',
        createdAt: new Date().toISOString(),
        generatedBy: 'alice',
        widgets: [{ id: 'w1', type: 'kpi_card' as const, title: 'Rev', metricIds: ['total_revenue' as const] }],
        dataProvenance: {
          sourceType: 'mock' as const,
          sourceSystem: 'MOCK',
          retrievedAt: new Date().toISOString(),
          calculationVersion: '1.0.0',
          isSynthetic: true
        }
      };
      const view = await ApiClient.startAgentRun({ prompt: 'Switch to area chart', currentSpec: dummySpec });
      assert.ok(capturedBody?.['currentSpecJson'], 'StartRun must forward currentSpecJson to server runtime');
      assert.equal(view.steps[0]?.family, 'dashboard');
      assert.equal((view.artifacts?.['modifyResult'] as any)?.preferredChartMode, 'area');
    } finally {
      globalThis.fetch = origFetch;
      ApiClient.setDemoMode(true);
    }
  });
});
