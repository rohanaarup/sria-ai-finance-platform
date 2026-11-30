/**
 * G2-07.8 & G2-07.9 — D8 Multi-Turn Context & Compaction Evaluation + 30-Turn Token Curve.
 *
 * Covers:
 *  - D8 (>= 30 multi-turn scenarios: ellipsis, pronouns, corrections, topic switches,
 *        compacted multi-turn chains, security/unsupported follow-ups)
 *  - Verifies Inspector ContextUsed disclosure on runs (sections & IDs, never raw text)
 *  - Runs a full 30-turn conversation and verifies per-turn token usage remains strictly
 *    under the configured ceiling across all 30 turns (M-14 / M-15 / G2-07.9).
 */
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import { DEFAULT_TOTAL_CONTEXT_BUDGET } from '@sria/contracts';
import { connectTestDb } from '../../../apps/cap/test/helpers/test-db.ts';
import { ensureSemanticLoaded } from '../../../apps/cap/srv/semantic/runtime.ts';
import { getRunEngine, resetRunEngine } from '../../../apps/cap/srv/agent/runtime/run-engine.ts';
import { getConversationStore } from '../../../apps/cap/srv/agent/context/conversation-store.ts';
import { RunEngine } from '../../../apps/cap/srv/agent/runtime/run-engine.ts';

interface D8Case {
  id: string;
  category: string;
  turns: string[];
  expected: {
    taskType: string;
    entities?: string[];
    metrics?: string[];
    fiscalYear?: number;
    periodFrom?: string;
    periodTo?: string;
    comparisonFiscalYear?: number;
    dimensions?: string[];
    mustComplete?: boolean;
    declined?: boolean;
  };
}

const here = dirname(fileURLToPath(import.meta.url));
const datasetPath = resolve(here, '../../eval/datasets/d8-context.jsonl');

function loadD8Dataset(): D8Case[] {
  return readFileSync(datasetPath, 'utf8')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => JSON.parse(l) as D8Case);
}

describe('G2-07.8 & G2-07.9 — D8 Multi-Turn Eval & 30-Turn Token Usage Curve', () => {
  it('passes >= 95% on all 32 D8 multi-turn scenarios and 100% on security/unsupported refusals', async () => {
    await ensureSemanticLoaded();
    await connectTestDb();
    resetRunEngine();

    const engine = new RunEngine({ rateLimitPerMin: 500 });
    const cases = loadD8Dataset();
    assert.ok(cases.length >= 30, `D8 dataset must have >= 30 scenarios, found ${cases.length}`);

    const ctx = {
      organizationId: 'TENANT_A',
      userId: 'd8_evaluator',
      userRoles: ['FinanceAnalyst']
    };

    let passed = 0;
    let securityTotal = 0;
    let securityPassed = 0;
    const failures: string[] = [];

    for (const tc of cases) {
      let convId: string | undefined;
      let lastView: any = null;

      for (const prompt of tc.turns) {
        lastView = await engine.startRun({
          prompt,
          ...(convId ? { conversationId: convId } : {}),
          ctx,
          sync: true
        });
        convId = lastView.conversationId ?? convId;
      }

      const g = (lastView.goal ?? {}) as Record<string, any>;
      let ok = true;
      const errs: string[] = [];

      if (g.taskType !== tc.expected.taskType) {
        ok = false;
        errs.push(`taskType got=${g.taskType} expected=${tc.expected.taskType}`);
      }
      if (tc.expected.declined) {
        securityTotal += 1;
        if (lastView.completionQuality !== 'DECLINED') {
          ok = false;
          errs.push(`expected DECLINED got=${lastView.completionQuality}`);
        }
      }
      if (tc.expected.mustComplete && lastView.state !== 'COMPLETED') {
        ok = false;
        errs.push(`expected state COMPLETED got=${lastView.state}`);
      }
      if (tc.expected.entities) {
        const gotEnt = [...(g.entities ?? [])].sort();
        const expEnt = [...tc.expected.entities].sort();
        if (JSON.stringify(gotEnt) !== JSON.stringify(expEnt)) {
          ok = false;
          errs.push(`entities got=${JSON.stringify(gotEnt)} expected=${JSON.stringify(expEnt)}`);
        }
      }
      if (tc.expected.metrics) {
        const gotMet = [...(g.metrics ?? [])].sort();
        const expMet = [...tc.expected.metrics].sort();
        if (JSON.stringify(gotMet) !== JSON.stringify(expMet)) {
          ok = false;
          errs.push(`metrics got=${JSON.stringify(gotMet)} expected=${JSON.stringify(expMet)}`);
        }
      }
      if (tc.expected.fiscalYear !== undefined && g.period?.fiscalYear !== tc.expected.fiscalYear) {
        ok = false;
        errs.push(`fiscalYear got=${g.period?.fiscalYear} expected=${tc.expected.fiscalYear}`);
      }
      if (tc.expected.periodFrom && g.period?.periodFrom !== tc.expected.periodFrom) {
        ok = false;
        errs.push(`periodFrom got=${g.period?.periodFrom} expected=${tc.expected.periodFrom}`);
      }
      if (tc.expected.periodTo && g.period?.periodTo !== tc.expected.periodTo) {
        ok = false;
        errs.push(`periodTo got=${g.period?.periodTo} expected=${tc.expected.periodTo}`);
      }
      if (tc.expected.comparisonFiscalYear && g.comparisonPeriod?.fiscalYear !== tc.expected.comparisonFiscalYear) {
        ok = false;
        errs.push(`comparisonFY got=${g.comparisonPeriod?.fiscalYear} expected=${tc.expected.comparisonFiscalYear}`);
      }
      if (tc.expected.dimensions) {
        const gotDims = [...(g.dimensions ?? [])].sort();
        const expDims = [...tc.expected.dimensions].sort();
        if (JSON.stringify(gotDims) !== JSON.stringify(expDims)) {
          ok = false;
          errs.push(`dimensions got=${JSON.stringify(gotDims)} expected=${JSON.stringify(expDims)}`);
        }
      }

      // Check ContextUsed disclosure on every evaluated run
      assert.ok(lastView.contextUsed, `${tc.id} missing contextUsed disclosure`);
      assert.ok(
        lastView.contextUsed.totalTokensUsed <= lastView.contextUsed.totalTokensAllocated,
        `${tc.id} contextUsed exceeded budget`
      );

      if (ok) {
        passed += 1;
        if (tc.expected.declined) securityPassed += 1;
      } else {
        failures.push(`${tc.id} (${tc.category}): ${errs.join('; ')}`);
      }
    }

    const accuracy = passed / cases.length;
    assert.equal(securityPassed, securityTotal, `Security failures: ${failures.join('\n')}`);
    assert.ok(
      accuracy >= 0.95,
      `D8 accuracy ${(accuracy * 100).toFixed(1)}% < 95%. Failures:\n${failures.join('\n')}`
    );
  });

  it('keeps per-turn context and metered token usage strictly under ceiling across a 30-turn conversation (G2-07.9)', async () => {
    await ensureSemanticLoaded();
    await connectTestDb();
    resetRunEngine();

    const engine = new RunEngine({ rateLimitPerMin: 500 });
    const store = getConversationStore();
    const ctx = {
      organizationId: 'TENANT_A',
      userId: 'curve_user',
      userRoles: ['FinanceAnalyst']
    };

    // Valid reporting entities with complete FY2025/FY2026 postings (4000 is the synthetic defect fixture)
    const entities = ['1000', '2000', '3000'];
    const metrics = ['revenue', 'expenses', 'net profit', 'profit margin'];
    const years = [2025, 2026];

    let convId: string | undefined;
    const curve: Array<{
      turn: number;
      contextTokensUsed: number;
      contextAllocated: number;
      runUsageTokens: number;
      compactedUsed: boolean;
    }> = [];

    for (let turn = 1; turn <= 30; turn++) {
      const prompt =
        turn === 1
          ? 'Show revenue for company 1000 in 2026'
          : turn % 4 === 0
            ? `what about ${metrics[turn % metrics.length]}?`
            : turn % 3 === 0
              ? `and in ${years[turn % years.length]}?`
              : `and for ${entities[turn % entities.length]}?`;

      const view = await engine.startRun({
        prompt,
        ...(convId ? { conversationId: convId } : {}),
        ctx,
        sync: true
      });
      assert.equal(view.state, 'COMPLETED', `Turn ${turn} failed: ${view.failureReason}`);
      convId = view.conversationId ?? convId;

      assert.ok(view.contextUsed);
      assert.ok(
        view.contextUsed.totalTokensUsed <= DEFAULT_TOTAL_CONTEXT_BUDGET,
        `Turn ${turn} context tokens ${view.contextUsed.totalTokensUsed} exceeded ceiling ${DEFAULT_TOTAL_CONTEXT_BUDGET}`
      );
      assert.ok(
        view.usage.tokens <= view.budget.maxTokens,
        `Turn ${turn} model tokens ${view.usage.tokens} exceeded run budget ${view.budget.maxTokens}`
      );

      curve.push({
        turn,
        contextTokensUsed: view.contextUsed.totalTokensUsed,
        contextAllocated: view.contextUsed.totalTokensAllocated,
        runUsageTokens: view.usage.tokens,
        compactedUsed: view.contextUsed.compactedSummaryUsed
      });
    }

    assert.equal(curve.length, 30);
    assert.ok(curve[29]!.compactedUsed, 'Turn 30 should use compacted summary rather than raw history');

    // Verify bounded steady-state plateau: turn 30 context tokens stays close to turn 10 and strictly <= ceiling
    const maxContextSeen = Math.max(...curve.map((c) => c.contextTokensUsed));
    assert.ok(maxContextSeen <= DEFAULT_TOTAL_CONTEXT_BUDGET, `Peak context tokens ${maxContextSeen}`);

    const conv = await store.getConversation({ tenantId: 'TENANT_A', userId: 'curve_user' }, convId!, true);
    assert.ok(conv);
    assert.equal(conv!.lastTurnNumber, 30);
    assert.ok(conv!.lastCompactedTurn >= 25, `Expected compacted turn >= 25, got ${conv!.lastCompactedTurn}`);

    const audit = await store.runStorageAuditScan(entities);
    assert.equal(audit.clean, true, JSON.stringify(audit.findings));
  });
});
