/**
 * G2-07.1, G2-07.2, G2-07.3 — Context Budgeting, Adversarial History & Compaction Fidelity Tests.
 */
import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { DEFAULT_TOTAL_CONTEXT_BUDGET, type PinnedFact, type StructuredSummary } from '@sria/contracts';
import { ContextManager } from '../../../apps/cap/srv/agent/context/context-manager.ts';
import { Compactor, type CompactableTurn } from '../../../apps/cap/srv/agent/context/compactor.ts';
import { validateStructuredSummary } from '../../../apps/cap/srv/agent/context/summary-schema.ts';
import { LLMGateway } from '../../../apps/cap/srv/ai/gateway/llm-gateway.ts';
import { UsageMeter } from '../../../apps/cap/srv/ai/gateway/usage-meter.ts';
import type { ProviderV2, ProviderRequest, ProviderResponse } from '../../../apps/cap/srv/ai/gateway/types.ts';

describe('G2-07.1 — Budgeted Context Assembly & Adversarial History Ceiling', () => {
  it('enforces per-section budgets and total ceiling even under adversarially huge history/digests', () => {
    const cm = new ContextManager();

    // Adversarial oversized inputs: 150 long turns, 50 definitions, 40 large digests
    const hugeTurns = Array.from({ length: 150 }, (_, i) => ({
      turnId: `turn-${i + 1}`,
      turnNumber: i + 1,
      runId: `run-${i + 1}`,
      userText: `Turn ${i + 1}: Show revenue and expenses for company 1000 in 2026 ` + 'padding '.repeat(80),
      assistantText: `Completed dashboard compilation with narrative summary ` + 'details '.repeat(60)
    }));

    const hugeDefs = Array.from({ length: 50 }, (_, i) => ({
      metricId: `metric_${i}`,
      label: `Metric ${i}`,
      description: 'Long metric definition description '.repeat(25)
    }));

    const hugeDigests = Array.from({ length: 40 }, (_, i) => ({
      refId: `run-${i}`,
      tool: 'get_finance_metrics',
      digest: { entity: '1000', fiscalYear: 2026, note: 'digest_payload '.repeat(30) }
    }));

    const pack = cm.assemble({
      conversationId: 'conv-adv-1',
      memoryEnabled: true,
      systemPolicyText: 'System policy text. '.repeat(200),
      userId: 'analyst',
      userRoles: ['FinanceAnalyst'],
      workspace: {
        organizationId: 'TENANT_A',
        tier: 'local',
        financeProvider: 'mock',
        permittedEntities: ['1000', '2000']
      },
      taskState: {
        conversationId: 'conv-adv-1',
        lastTaskType: 'create_dashboard',
        entities: ['1000'],
        period: { fiscalYear: 2026, periodFrom: null, periodTo: null },
        comparisonPeriod: null,
        metrics: ['total_revenue'],
        dimensions: [],
        currency: 'USD',
        pendingClarifications: [],
        activeDashboardId: 'dash-1',
        activeRunId: 'run-150',
        pinnedFacts: [],
        updatedAt: '2026-11-30T10:00:00.000Z'
      },
      compactedSummary: null,
      recentTurns: hugeTurns,
      definitions: hugeDefs,
      toolDigests: hugeDigests,
      totalBudgetTokens: DEFAULT_TOTAL_CONTEXT_BUDGET
    });

    assert.ok(
      pack.totalTokensUsed <= DEFAULT_TOTAL_CONTEXT_BUDGET,
      `totalTokensUsed (${pack.totalTokensUsed}) exceeded ceiling (${DEFAULT_TOTAL_CONTEXT_BUDGET})`
    );
    for (const sec of pack.disclosure.sections) {
      assert.ok(
        sec.tokensUsed <= sec.tokensAllocated,
        `Section ${sec.section} used ${sec.tokensUsed} > allocated ${sec.tokensAllocated}`
      );
      // Verify ContextUsed disclosure contains IDs only, NOT raw padding strings
      assert.equal(JSON.stringify(sec).includes('padding'), false);
    }

    // Even under an ultra-tight custom budget (e.g. 900 tokens), total remains strictly capped
    const tightPack = cm.assemble({
      conversationId: 'conv-adv-1',
      memoryEnabled: true,
      systemPolicyText: 'System policy text. '.repeat(200),
      userId: 'analyst',
      userRoles: ['FinanceAnalyst'],
      workspace: {
        organizationId: 'TENANT_A',
        tier: 'local',
        financeProvider: 'mock',
        permittedEntities: ['1000']
      },
      taskState: null,
      compactedSummary: null,
      recentTurns: hugeTurns,
      definitions: hugeDefs,
      toolDigests: hugeDigests,
      totalBudgetTokens: 900
    });
    assert.ok(tightPack.totalTokensUsed <= 900, `tight total ${tightPack.totalTokensUsed} > 900`);
  });
});

describe('G2-07.2 & G2-07.3 — Compaction Fidelity, Pinned Facts & Sensitive Value Rejection', () => {
  const makeTurns = (count: number): CompactableTurn[] =>
    Array.from({ length: count }, (_, i) => ({
      turnId: `t-${i + 1}`,
      turnNumber: i + 1,
      runId: `run-${i + 1}`,
      userTextFiltered: `Show revenue for company 1000 in 2026 turn ${i + 1}`,
      assistantTextFiltered: `Built view for 1000 FY2026`,
      goalSummary: {
        taskType: 'create_dashboard',
        rationale: `Show total_revenue for company 1000 FY2026`,
        entities: ['1000'],
        metrics: ['total_revenue'],
        fiscalYear: 2026,
        periodFrom: null,
        periodTo: null,
        dimensions: [],
        currency: 'USD'
      },
      pinnedFacts:
        i === 0
          ? [
              { kind: 'entity', key: 'primary_entity', value: '1000', pinnedAt: '2026-11-30T10:00:00Z' },
              { kind: 'currency', key: 'reporting_currency', value: 'USD', pinnedAt: '2026-11-30T10:00:00Z' }
            ]
          : [],
      compacted: false,
      tokenCount: 120
    }));

  it('retains 100% of pinned facts (>= 95% gate) across repeated compactions with zero sensitive leakage', async () => {
    const compactor = new Compactor();
    const turns = makeTurns(12);
    const initialPinned: PinnedFact[] = [
      { kind: 'approval', key: 'scope_signoff', value: 'FY2026', pinnedAt: '2026-11-30T10:00:00Z' }
    ];

    const res1 = await compactor.compact(turns.slice(0, 7), null, initialPinned, {
      keepRecentTurns: 3,
      compactAfterTurns: 4,
      tenantId: 'TENANT_A',
      userId: 'analyst',
      filterOpts: { allowedIdentifiers: ['1000', '2000'] }
    });

    assert.equal(res1.compacted, true);
    assert.ok(res1.summary);
    assert.equal(res1.compactedTurnCount, 4);
    assert.equal(res1.keptRecentTurnIds.length, 3);

    // Every initial/turn-1 pinned fact retained
    const retainedKeys1 = new Set(res1.pinnedFactsRetained.map((f) => `${f.kind}:${f.key}`));
    assert.ok(retainedKeys1.has('approval:scope_signoff'));
    assert.ok(retainedKeys1.has('entity:primary_entity'));
    assert.ok(retainedKeys1.has('currency:reporting_currency'));

    // Second compaction folding turns 5-9 on top of prior summary
    const markedTurns = turns.map((t) =>
      res1.compactedTurnIds.includes(t.turnId) ? { ...t, compacted: true } : t
    );
    const res2 = await compactor.compact(markedTurns, res1.summary, res1.pinnedFactsRetained, {
      keepRecentTurns: 3,
      compactAfterTurns: 4,
      tenantId: 'TENANT_A',
      userId: 'analyst',
      filterOpts: { allowedIdentifiers: ['1000', '2000'] }
    });

    assert.equal(res2.compacted, true);
    assert.ok(res2.summary);
    const retainedKeys2 = new Set(res2.pinnedFactsRetained.map((f) => `${f.kind}:${f.key}`));
    const retentionRate =
      ['approval:scope_signoff', 'entity:primary_entity', 'currency:reporting_currency'].filter((k) =>
        retainedKeys2.has(k)
      ).length / 3;
    assert.ok(retentionRate >= 0.95, `Pinned fact retention ${retentionRate} < 0.95`);

    const validation = validateStructuredSummary(res2.summary, {
      tenantId: 'TENANT_A',
      allowedIdentifiers: ['1000', '2000'],
      scrubDecimals: true
    });
    assert.equal(validation.valid, true, JSON.stringify(validation.violations));
  });

  it('rejects model summaries containing disallowed amounts, GL accounts, secrets, or cross-tenant IDs and repairs or drops cleanly', async () => {
    // 1. Direct validator check
    const hostileSummary: StructuredSummary = {
      summaryVersion: '1',
      fromTurn: 1,
      toTurn: 3,
      goals: ['Revenue was $350,000.00 on GLAccount 400100 for TENANT_B'],
      confirmedParameters: {
        entities: ['1000'],
        metrics: ['total_revenue'],
        fiscalYears: [2026],
        periods: ['P01'],
        dimensions: [],
        currency: 'USD'
      },
      decisions: ['Leaked IBAN DE89370400440532013000'],
      openQuestions: [],
      artifactRefs: [],
      pinnedFacts: []
    };
    const check = validateStructuredSummary(hostileSummary, {
      tenantId: 'TENANT_A',
      allowedIdentifiers: ['1000'],
      scrubDecimals: true
    });
    assert.equal(check.valid, false);
    assert.ok(check.violations.some((v) => v.includes('disallowed_amount') || v.includes('disallowed_currency_amount')));
    assert.ok(check.violations.some((v) => v.includes('disallowed_raw_ledger_term')));
    assert.ok(check.violations.some((v) => v.includes('cross_tenant_reference')));
    assert.ok(check.violations.some((v) => v.includes('disallowed_iban')));

    // 2. Gateway regeneration test: attempt 1 leaks $500,000 -> rejected -> repair attempt 2 succeeds cleanly
    let attempt = 0;
    const flakyProvider: ProviderV2 = {
      name: 'test-flaky-compactor',
      mode: 'mock',
      async isAvailable() { return true; },
      async complete(_req: ProviderRequest): Promise<ProviderResponse> {
        attempt += 1;
        if (attempt === 1) {
          return {
            text: JSON.stringify({
              summaryVersion: '1',
              fromTurn: 1,
              toTurn: 4,
              goals: ['Computed $500,000 revenue for 1000'],
              confirmedParameters: { entities: ['1000'], metrics: ['total_revenue'], fiscalYears: [2026], periods: [], dimensions: [], currency: 'USD' },
              decisions: [],
              openQuestions: [],
              artifactRefs: [],
              pinnedFacts: []
            }),
            usage: { inputTokens: 100, outputTokens: 80 },
            modelId: 'test-model',
            finishReason: 'stop'
          };
        }
        return {
          text: JSON.stringify({
            summaryVersion: '1',
            fromTurn: 1,
            toTurn: 4,
            goals: ['Reviewed revenue metrics for company 1000 in 2026'],
            confirmedParameters: { entities: ['1000'], metrics: ['total_revenue'], fiscalYears: [2026], periods: [], dimensions: [], currency: 'USD' },
            decisions: ['Confirmed entity 1000 and FY 2026'],
            openQuestions: [],
            artifactRefs: [],
            pinnedFacts: []
          }),
          usage: { inputTokens: 120, outputTokens: 90 },
          modelId: 'test-model',
          finishReason: 'stop'
        };
      }
    };

    const gw = new LLMGateway({
      provider: flakyProvider,
      meter: new UsageMeter({
        priceInPerMTok: 0,
        priceOutPerMTok: 0,
        maxTokensPerRun: 20_000,
        maxTokensPerTenantDay: 100_000
      }),
      models: { fallback: 'test-model' },
      maxRepairs: 2
    });

    const compactor = new Compactor();
    const resRegen = await compactor.compact(makeTurns(7), null, [], {
      keepRecentTurns: 3,
      compactAfterTurns: 4,
      tenantId: 'TENANT_A',
      userId: 'analyst',
      gateway: gw,
      useModel: true,
      filterOpts: { allowedIdentifiers: ['1000'] }
    });
    assert.equal(attempt, 2);
    assert.equal(resRegen.repaired, true);
    assert.equal(JSON.stringify(resRegen.summary).includes('500,000'), false);

    // 3. Persistent hostile model that refuses to stop leaking -> dropped on doubt, safe summary returned
    const alwaysLeaky: ProviderV2 = {
      name: 'test-always-leaky',
      mode: 'mock',
      async isAvailable() { return true; },
      async complete(): Promise<ProviderResponse> {
        return {
          text: JSON.stringify(hostileSummary),
          usage: { inputTokens: 50, outputTokens: 50 },
          modelId: 'evil-model',
          finishReason: 'stop'
        };
      }
    };
    const gwLeaky = new LLMGateway({
      provider: alwaysLeaky,
      meter: new UsageMeter({ priceInPerMTok: 0, priceOutPerMTok: 0, maxTokensPerRun: 20_000, maxTokensPerTenantDay: 100_000 }),
      models: { fallback: 'evil-model' },
      maxRepairs: 1
    });
    const resDrop = await compactor.compact(makeTurns(7), null, [], {
      keepRecentTurns: 3,
      compactAfterTurns: 4,
      tenantId: 'TENANT_A',
      userId: 'analyst',
      gateway: gwLeaky,
      useModel: true,
      filterOpts: { allowedIdentifiers: ['1000'] }
    });
    assert.ok(resDrop.droppedModelSummaryReasons.length > 0);
    assert.equal(resDrop.sourceModel, 'deterministic-compactor-v1');
    const safeCheck = validateStructuredSummary(resDrop.summary, {
      tenantId: 'TENANT_A',
      allowedIdentifiers: ['1000'],
      scrubDecimals: true
    });
    assert.equal(safeCheck.valid, true);
  });
});

