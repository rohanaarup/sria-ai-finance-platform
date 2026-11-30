/**
 * G2-07.5, G2-07.6 & Rollback — Explicit Memory Controls, Deletion Verification,
 * Controlled-Clock TTL Retention Job & `CONTEXT_MEMORY=off` Rollback Tests.
 */
import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { connectTestDb } from '../../../apps/cap/test/helpers/test-db.ts';
import { ensureSemanticLoaded } from '../../../apps/cap/srv/semantic/runtime.ts';
import { getRunEngine, resetRunEngine } from '../../../apps/cap/srv/agent/runtime/run-engine.ts';
import { getConversationStore } from '../../../apps/cap/srv/agent/context/conversation-store.ts';
import { runRetentionCleanup } from '../../../apps/cap/srv/agent/context/retention-job.ts';

describe('G2-07.5 & G2-07.6 — Explicit Memory Controls, Retention TTL & Rollback', () => {
  it('enforces explicit confirmation + whitelist, allows edit/disable/delete, and deleted items cannot be recalled', async () => {
    await ensureSemanticLoaded();
    await connectTestDb();
    resetRunEngine();

    const store = getConversationStore();
    const engine = getRunEngine();
    const owner = { tenantId: 'TENANT_A', userId: 'analyst' };
    const ctx = {
      organizationId: 'TENANT_A',
      userId: 'analyst',
      userRoles: ['FinanceAnalyst']
    };

    // Unconfirmed write rejected
    await assert.rejects(
      () => store.setPreference({ scope: owner, key: 'defaultCompanyCode', value: '1000', confirmed: false }),
      /explicit user confirmation/
    );

    // Non-whitelisted key rejected (D-18)
    await assert.rejects(
      () => store.setPreference({ scope: owner, key: 'rawLedgerAccess', value: 'true', confirmed: true }),
      /not in the D-18 whitelist/
    );

    // Confirm and save whitelisted preference defaultCompanyCode=2000 & defaultFiscalYear=2025
    const savedCo = await store.setPreference({
      scope: owner,
      key: 'defaultCompanyCode',
      value: '2000',
      confirmed: true
    });
    assert.equal(savedCo.value, '2000');

    const savedFy = await store.setPreference({
      scope: owner,
      key: 'defaultFiscalYear',
      value: '2025',
      confirmed: true
    });
    assert.equal(savedFy.value, '2025');

    // Request omitting company & year uses confirmed preferences cleanly (disclosed in assumptions + ContextUsed)
    const runWithPrefs = await engine.startRun({
      prompt: 'Show revenue dashboard',
      ctx,
      sync: true
    });
    assert.equal(runWithPrefs.state, 'COMPLETED');
    assert.deepEqual((runWithPrefs.goal as any)?.entities, ['2000']);
    assert.equal((runWithPrefs.goal as any)?.period?.fiscalYear, 2025);
    assert.ok(runWithPrefs.contextUsed?.preferenceKeysApplied.includes('defaultCompanyCode'));

    // User pauses/disables memory toggle -> defaults are NOT recalled
    await store.setMemoryEnabled(owner, false);
    const runWhileDisabled = await engine.startRun({
      prompt: 'Show revenue dashboard',
      ctx,
      sync: true
    });
    assert.equal(runWhileDisabled.state, 'AWAITING_USER');
    assert.equal(runWhileDisabled.contextUsed?.memoryEnabled, false);

    // Re-enable memory, then explicitly DELETE defaultCompanyCode -> verified absent & not recalled
    await store.setMemoryEnabled(owner, true);
    const delRes = await store.deletePreference(owner, 'defaultCompanyCode');
    assert.equal(delRes.deleted, true);
    assert.equal(delRes.verifiedAbsent, true);

    const runAfterDelete = await engine.startRun({
      prompt: 'Show revenue dashboard',
      ctx,
      sync: true
    });
    assert.equal(runAfterDelete.state, 'AWAITING_USER', 'Deleted company preference must not be recalled');
    assert.equal((runAfterDelete.goal as any)?.entities?.length ?? 0, 0);
  });

  it('purges expired conversations, turns, and summaries with controlled clock while retaining active preferences', async () => {
    await ensureSemanticLoaded();
    await connectTestDb();
    resetRunEngine();

    const store = getConversationStore();
    const owner = { tenantId: 'TENANT_A', userId: 'retention_user' };
    const t0 = new Date('2026-01-01T00:00:00.000Z');

    // Save preference (expiresAt = null per D-13 until deleted)
    await store.setPreference({
      scope: { ...owner, now: t0 },
      key: 'preferredChartStyle',
      value: 'line',
      confirmed: true
    });

    // Record 5 turns at t0 so turns + summary + conversation expire at t0 + 30 days
    const conv = await store.ensureConversation({ ...owner, now: t0 }, undefined, 'Retention test thread');
    for (let i = 1; i <= 5; i++) {
      await store.recordTurnAndMaybeCompact({
        scope: { ...owner, now: t0, allowedEntities: ['1000'] },
        conversationId: conv.conversationId,
        runId: `run-ret-${i}`,
        userPrompt: `Show revenue for company 1000 in 2026 turn ${i}`,
        assistantSummary: `Completed dashboard for company 1000`,
        goal: {
          goalVersion: '1',
          taskType: 'create_dashboard',
          entities: ['1000'],
          period: { fiscalYear: 2026, periodFrom: null, periodTo: null },
          comparisonPeriod: null,
          metrics: ['total_revenue'],
          dimensions: [],
          constraints: [],
          assumptions: [],
          missingInformation: [],
          rationale: 'Show revenue for 1000 in 2026',
          unsupportedReason: null
        },
        toolDigests: [{ tool: 'get_finance_metrics', entity: '1000', fiscalYear: 2026 }]
      });
    }

    // At t0 + 15 days: NOT expired yet -> cleanup deletes 0 rows
    const midClock = new Date(t0.getTime() + 15 * 24 * 60 * 60 * 1000);
    const rMid = await runRetentionCleanup({ asOf: midClock, tenantId: 'TENANT_A' });
    assert.equal(rMid.deletedConversations, 0);
    assert.equal(rMid.deletedTurns, 0);
    assert.equal(rMid.deletedSummaries, 0);

    // At t0 + 31 days: expired -> purges conversation, all turns, and summary; keeps preference!
    const expiredClock = new Date(t0.getTime() + 31 * 24 * 60 * 60 * 1000);
    const rExp = await runRetentionCleanup({ asOf: expiredClock, tenantId: 'TENANT_A' });
    assert.equal(rExp.deletedConversations, 1);
    assert.ok(rExp.deletedTurns >= 5);
    assert.ok(rExp.deletedSummaries >= 1);
    assert.equal(rExp.deletedPreferences, 0);

    const remainingConvs = await store.listConversations({ ...owner, now: expiredClock }, 20);
    assert.equal(remainingConvs.length, 0);
    const remainingPrefs = await store.listPreferences({ ...owner, now: expiredClock });
    assert.equal(remainingPrefs.length, 1);
    assert.equal(remainingPrefs[0]!.key, 'preferredChartStyle');
  });

  it('supports CONTEXT_MEMORY=off rollback flag cleanly reverting to single-turn stateless execution', async () => {
    await ensureSemanticLoaded();
    await connectTestDb();
    resetRunEngine();

    const prevFlag = process.env.CONTEXT_MEMORY;
    process.env.CONTEXT_MEMORY = 'off';
    try {
      const engine = getRunEngine();
      const ctx = {
        organizationId: 'TENANT_A',
        userId: 'rollback_user',
        userRoles: ['FinanceAnalyst']
      };

      const r1 = await engine.startRun({
        prompt: 'Show revenue for company 1000 in 2026',
        ctx,
        sync: true
      });
      assert.equal(r1.state, 'COMPLETED');
      assert.equal(r1.conversationId ?? null, null);

      const r2 = await engine.startRun({
        prompt: 'and for 2000?',
        ctx,
        sync: true
      });
      assert.equal(r2.completionQuality, 'DECLINED', 'Without context memory, elliptical follow-up stays single-turn');
    } finally {
      if (prevFlag === undefined) delete process.env.CONTEXT_MEMORY;
      else process.env.CONTEXT_MEMORY = prevFlag;
    }
  });
});

