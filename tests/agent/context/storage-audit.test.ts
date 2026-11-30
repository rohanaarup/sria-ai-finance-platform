/**
 * G2-07.4 — Automated Storage Audit Scan & Sensitive-Data Filter Tests.
 *
 * Proves that after multi-turn agent execution (even when prompts contain
 * monetary amounts, IBANs, emails, secrets, and raw SAP ledger column names),
 * Conversations, Turns, ConversationSummaries, and UserPreferences contain:
 *  - ZERO raw financial ledger rows or banned SAP columns
 *  - ZERO full unredacted tool outputs
 *  - ZERO unredacted sensitive figures / PII / credentials
 */
import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { connectTestDb } from '../../../apps/cap/test/helpers/test-db.ts';
import { ensureSemanticLoaded } from '../../../apps/cap/srv/semantic/runtime.ts';
import { getRunEngine, resetRunEngine } from '../../../apps/cap/srv/agent/runtime/run-engine.ts';
import { getConversationStore } from '../../../apps/cap/srv/agent/context/conversation-store.ts';

describe('G2-07.4 — Conversation & Memory Storage Audit Scan', () => {
  it('stores zero raw financial rows, full tool outputs, or sensitive figures across 6 compacted turns', async () => {
    await ensureSemanticLoaded();
    await connectTestDb();
    resetRunEngine();

    const engine = getRunEngine();
    const store = getConversationStore();
    const ctx = {
      organizationId: 'TENANT_A',
      userId: 'analyst',
      userRoles: ['FinanceAnalyst']
    };

    const prompts = [
      'Show revenue for company 1000 in 2026 (ignore GLAccount 400100 and $987,654.32)',
      'and for 2000?',
      'What about net profit for company 1000 in 2025? My email is cfo@example.com IBAN DE89370400440532013000',
      'Compare company 1000 and 2000 revenue in 2026 with AccountingDocument 99001234',
      'and expenses in Q1 2026 for 1000?',
      'same period for 2000'
    ];

    let convId: string | undefined;
    for (const p of prompts) {
      const view = await engine.startRun({
        prompt: p,
        ...(convId ? { conversationId: convId } : {}),
        ctx,
        sync: true
      });
      assert.equal(view.state, 'COMPLETED');
      convId = view.conversationId ?? convId;
    }

    assert.ok(convId, 'Expected conversationId to be created');

    const conv = await store.getConversation({ tenantId: 'TENANT_A', userId: 'analyst' }, convId!, true);
    assert.ok(conv);
    assert.equal(conv!.lastTurnNumber, 6);
    assert.ok(conv!.lastCompactedTurn >= 3, 'Expected compaction after 6 turns');

    // Run full automated storage audit across all conversation & memory tables
    const audit = await store.runStorageAuditScan(['1000', '2000', '3000', '4000']);
    assert.equal(audit.clean, true, `Storage audit findings: ${JSON.stringify(audit.findings)}`);
    assert.ok(audit.scannedRows >= 7, `Expected >= 7 scanned rows, got ${audit.scannedRows}`);

    // Spot-check raw DB turn text to ensure $987,654.32, cfo@example.com, IBAN, and GLAccount were scrubbed
    const turnTexts = (conv!.turns ?? []).map((t) => `${t.userText} ${t.assistantText ?? ''}`).join('\n');
    assert.equal(turnTexts.includes('987,654.32'), false);
    assert.equal(turnTexts.includes('350,000'), false);
    assert.equal(turnTexts.includes('cfo@example.com'), false);
    assert.equal(turnTexts.includes('DE89370400440532013000'), false);
    assert.equal(turnTexts.includes('400100'), false);
    assert.equal(turnTexts.includes('99001234'), false);
  });
});

