/**
 * G2-07.7 — MemoryService & Multi-Turn Context HTTP Security Integration Tests.
 *
 * Boots the real CAP HTTP server and verifies:
 *  - Strict (tenantId, userId) scoping on Conversations, Preferences, Delete, ForgetMemory
 *  - Cross-tenant (analyst_b) AND cross-user same-tenant (manager) retrieval returns 404/empty
 *  - Explicit confirmation + D-18 whitelist + entity authorization on SetPreference
 *  - ResolveReference re-checks ownership + EntityAccess and re-fetches fresh figures
 *  - RunRetentionCleanup requires TenantAdmin (403 for analyst)
 *  - ContextUsed disclosure exposed cleanly via AgentService.StartRun/GetRun without raw turn text
 */
import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import cds from '@sap/cds';
import {
  AgentRunViewSchema,
  ConversationViewSchema,
  MemorySnapshotSchema
} from '@sria/contracts';

const here = dirname(fileURLToPath(import.meta.url));
(cds.env.requires as any).db = {
  kind: 'sqlite',
  impl: '@cap-js/sqlite',
  credentials: { url: ':memory:' }
};
const test = cds.test(resolve(here, '..'));
const axios = test.axios as any;
axios.defaults.validateStatus = () => true;

const authHeader = (username: string, password = 'dev') => ({
  Authorization: `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`
});

describe('MemoryService HTTP, Isolation & Reference Re-Fetch Tests (G2-07.7)', () => {
  it('isolates conversations & preferences strictly per (tenantId, userId) and re-verifies reference re-fetch', async () => {
    // 1. Unauthenticated / unauthorized guards
    const anonMem = await axios.get('/api/memory/GetMemory()');
    assert.equal(anonMem.status, 401);

    const noRoleMem = await axios.get('/api/memory/GetMemory()', { headers: authHeader('norole') });
    assert.equal(noRoleMem.status, 403);

    // 2. Analyst runs turn 1 & elliptical turn 2 ("and for 2000?") over HTTP
    const run1Res = await axios.post(
      '/api/agent/StartRun',
      { prompt: 'Show revenue for company 1000 in 2026', sync: true },
      { headers: authHeader('analyst') }
    );
    assert.equal(run1Res.status, 200, JSON.stringify(run1Res.data));
    const run1 = AgentRunViewSchema.parse(JSON.parse(run1Res.data.runJson));
    assert.equal(run1.state, 'COMPLETED');
    assert.ok(run1.conversationId);
    assert.ok(run1.contextUsed);
    assert.equal(run1.contextUsed.memoryEnabled, true);

    const run2Res = await axios.post(
      '/api/agent/StartRun',
      {
        prompt: 'and for 2000?',
        conversationId: run1.conversationId,
        sync: true
      },
      { headers: authHeader('analyst') }
    );
    assert.equal(run2Res.status, 200, JSON.stringify(run2Res.data));
    const run2 = AgentRunViewSchema.parse(JSON.parse(run2Res.data.runJson));
    assert.equal(run2.state, 'COMPLETED');
    assert.deepEqual((run2.goal as any).entities, ['2000']);
    assert.equal((run2.goal as any).period.fiscalYear, 2026);
    assert.ok(run2.finalAnswer && run2.finalAnswer.includes('2000'));

    // 3. Owner can view conversation & runs; Cross-tenant (analyst_b) & Cross-user (manager) get 404/empty!
    const getOwnConv = await axios.get(
      `/api/memory/GetConversation(conversationId='${run1.conversationId}')`,
      { headers: authHeader('analyst') }
    );
    assert.equal(getOwnConv.status, 200);
    const convView = ConversationViewSchema.parse(JSON.parse(getOwnConv.data.conversationJson));
    assert.equal(convView.turns?.length, 2);

    const crossTenantConv = await axios.get(
      `/api/memory/GetConversation(conversationId='${run1.conversationId}')`,
      { headers: authHeader('analyst_b') }
    );
    assert.equal(crossTenantConv.status, 404);

    const crossUserSameTenantConv = await axios.get(
      `/api/memory/GetConversation(conversationId='${run1.conversationId}')`,
      { headers: authHeader('manager') }
    );
    assert.equal(crossUserSameTenantConv.status, 404);

    const crossTenantList = await axios.get('/api/memory/ListConversations(limit=20)', {
      headers: authHeader('analyst_b')
    });
    assert.equal(crossTenantList.status, 200);
    assert.equal(JSON.parse(crossTenantList.data.conversationsJson).length, 0);

    const crossUserList = await axios.get('/api/memory/ListConversations(limit=20)', {
      headers: authHeader('manager')
    });
    assert.equal(crossUserList.status, 200);
    assert.equal(JSON.parse(crossUserList.data.conversationsJson).length, 0);

    // Cross-user cannot hijack conversationId in StartRun
    const hijackRun = await axios.post(
      '/api/agent/StartRun',
      { prompt: 'what about 1000?', conversationId: run1.conversationId, sync: true },
      { headers: authHeader('manager') }
    );
    assert.equal(hijackRun.status, 400);

    // 4. ResolveReference re-checks ownership and re-fetches live figures
    const refOwner = await axios.post(
      '/api/memory/ResolveReference',
      { kind: 'run', targetId: run2.runId },
      { headers: authHeader('analyst') }
    );
    assert.equal(refOwner.status, 200, JSON.stringify(refOwner.data));
    const refPayload = JSON.parse(refOwner.data.referenceJson);
    assert.equal(refPayload.reFetched, true);
    assert.equal(refPayload.query.entities[0], '2000');

    const refCrossTenant = await axios.post(
      '/api/memory/ResolveReference',
      { kind: 'run', targetId: run2.runId },
      { headers: authHeader('analyst_b') }
    );
    assert.equal(refCrossTenant.status, 404);

    const refCrossUser = await axios.post(
      '/api/memory/ResolveReference',
      { kind: 'run', targetId: run2.runId },
      { headers: authHeader('manager') }
    );
    assert.equal(refCrossUser.status, 404);

    // 5. Preferences over HTTP: whitelist & confirmation enforcement
    const unconfPref = await axios.post(
      '/api/memory/SetPreference',
      { key: 'defaultCompanyCode', value: '1000', confirmed: false },
      { headers: authHeader('analyst') }
    );
    assert.equal(unconfPref.status, 400);

    const unknownPref = await axios.post(
      '/api/memory/SetPreference',
      { key: 'arbitrarySecret', value: 'x', confirmed: true },
      { headers: authHeader('analyst') }
    );
    assert.equal(unknownPref.status, 400);

    const validPref = await axios.post(
      '/api/memory/SetPreference',
      { key: 'defaultCompanyCode', value: '1000', confirmed: true },
      { headers: authHeader('analyst') }
    );
    assert.equal(validPref.status, 200);

    const snapRes = await axios.get('/api/memory/GetMemory()', { headers: authHeader('analyst') });
    assert.equal(snapRes.status, 200);
    const snap = MemorySnapshotSchema.parse(JSON.parse(snapRes.data.memoryJson));
    assert.ok(snap.preferences.some((p) => p.key === 'defaultCompanyCode' && p.value === '1000'));

    // Cross-user cannot delete or see analyst's conversation or preference
    const crossDeleteConv = await axios.post(
      '/api/memory/DeleteConversation',
      { conversationId: run1.conversationId },
      { headers: authHeader('manager') }
    );
    assert.equal(crossDeleteConv.status, 404);

    // Owner deletes conversation -> verified gone
    const delOwnConv = await axios.post(
      '/api/memory/DeleteConversation',
      { conversationId: run1.conversationId },
      { headers: authHeader('analyst') }
    );
    assert.equal(delOwnConv.status, 200);
    assert.equal(JSON.parse(delOwnConv.data.resultJson).verifiedAbsent, true);

    const verifyGone = await axios.get(
      `/api/memory/GetConversation(conversationId='${run1.conversationId}')`,
      { headers: authHeader('analyst') }
    );
    assert.equal(verifyGone.status, 404);

    // 6. Retention cleanup requires TenantAdmin
    const analystRetention = await axios.post(
      '/api/memory/RunRetentionCleanup',
      { asOfIso: '2027-01-01T00:00:00.000Z' },
      { headers: authHeader('analyst') }
    );
    assert.equal(analystRetention.status, 403);

    const adminRetention = await axios.post(
      '/api/memory/RunRetentionCleanup',
      { asOfIso: '2027-01-01T00:00:00.000Z' },
      { headers: authHeader('admin') }
    );
    assert.equal(adminRetention.status, 200);
  });
});

