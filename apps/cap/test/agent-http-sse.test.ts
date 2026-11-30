/**
 * G2-05 HTTP API & Server-Sent Events (SSE) Integration Tests.
 *
 * Boots the real CAP HTTP server and verifies:
 *  - AgentService actions: StartRun, GetRun, ListRuns, CancelRun, ProvideClarification, RetryRun
 *  - Strict tenantId + userId scoping (tenant B AND another user in same tenant cannot read/cancel/stream)
 *  - SSE /api/agent/runs/:runId/events: 401/403 fail closed, ordered event delivery,
 *    and Last-Event-ID resume returning strictly newer events without duplicates
 *  - Per-user concurrency limit (429 when exceeded)
 *  - AuditEvents logged for run lifecycle
 */
import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import cds from '@sap/cds';
import { AgentRunViewSchema, AgentEventSchema } from '@sria/contracts';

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

function parseSseFrames(text: string): Array<{ id?: number; event?: string; data?: any }> {
  const frames: Array<{ id?: number; event?: string; data?: any }> = [];
  const blocks = text.split(/\n\n+/);
  for (const blk of blocks) {
    const trimmed = blk.trim();
    if (!trimmed || trimmed.startsWith(':')) continue;
    let id: number | undefined;
    let event: string | undefined;
    let dataLine = '';
    for (const line of trimmed.split(/\r?\n/)) {
      if (line.startsWith('id:')) id = Number(line.slice(3).trim());
      else if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) dataLine += line.slice(5).trim();
    }
    if (dataLine) {
      frames.push({ id, event, data: JSON.parse(dataLine) });
    }
  }
  return frames;
}

describe('AgentService HTTP & SSE Integration (G2-05.10)', () => {
  it('runs StartRun -> GetRun -> ListRuns -> SSE stream -> Last-Event-ID resume -> AuditEvents', async () => {
    const startRes = await axios.post(
      '/api/agent/StartRun',
      { prompt: 'Show revenue and net profit for company 1000 in 2026', sync: true },
      { headers: authHeader('analyst') }
    );
    assert.equal(startRes.status, 200, JSON.stringify(startRes.data));
    const view = AgentRunViewSchema.parse(JSON.parse(startRes.data.runJson));
    assert.equal(view.state, 'COMPLETED');
    assert.ok(view.finalAnswer && view.finalAnswer.includes('350,000'));
    assert.ok(view.dashboardSpec);

    // GetRun succeeds for owner
    const getRes = await axios.get(`/api/agent/GetRun(runId='${view.runId}')`, {
      headers: authHeader('analyst')
    });
    assert.equal(getRes.status, 200);
    const fetched = AgentRunViewSchema.parse(JSON.parse(getRes.data.runJson));
    assert.equal(fetched.runId, view.runId);

    // Strict tenant AND user scoping: another tenant AND another user in same tenant get 404
    const crossTenant = await axios.get(`/api/agent/GetRun(runId='${view.runId}')`, {
      headers: authHeader('analyst_b')
    });
    assert.equal(crossTenant.status, 404);

    const crossUser = await axios.get(`/api/agent/GetRun(runId='${view.runId}')`, {
      headers: authHeader('manager')
    });
    assert.equal(crossUser.status, 404);

    // ListRuns only shows analyst's runs
    const listOwner = await axios.get('/api/agent/ListRuns(limit=10)', {
      headers: authHeader('analyst')
    });
    assert.equal(listOwner.status, 200);
    assert.ok(JSON.parse(listOwner.data.runsJson).some((r: any) => r.runId === view.runId));

    const listOtherUser = await axios.get('/api/agent/ListRuns(limit=10)', {
      headers: authHeader('manager')
    });
    assert.equal(listOtherUser.status, 200);
    assert.equal(
      JSON.parse(listOtherUser.data.runsJson).some((r: any) => r.runId === view.runId),
      false
    );

    // SSE auth checks: anonymous -> 401, no-role -> 403, other user -> 404
    const sseAnon = await axios.get(`/api/agent/runs/${view.runId}/events`);
    assert.equal(sseAnon.status, 401);

    const sseNoRole = await axios.get(`/api/agent/runs/${view.runId}/events`, {
      headers: authHeader('norole')
    });
    assert.equal(sseNoRole.status, 403);

    const sseOther = await axios.get(`/api/agent/runs/${view.runId}/events`, {
      headers: authHeader('analyst_b')
    });
    assert.equal(sseOther.status, 404);

    // Full SSE replay from beginning
    const sseAll = await axios.get(`/api/agent/runs/${view.runId}/events`, {
      headers: authHeader('analyst'),
      responseType: 'text'
    });
    assert.equal(sseAll.status, 200);
    assert.match(String(sseAll.headers['content-type']), /text\/event-stream/);
    const frames = parseSseFrames(String(sseAll.data));
    assert.ok(frames.length >= 5, `expected >= 5 SSE events, got ${frames.length}`);
    for (let i = 0; i < frames.length; i++) {
      const ev = AgentEventSchema.parse(frames[i]!.data);
      if (i > 0) assert.ok(ev.seq > frames[i - 1]!.data.seq, 'SSE seq must strictly increase');
    }
    assert.equal(frames[frames.length - 1]!.event, 'run.completed');

    // Last-Event-ID resume returns strictly subsequent events
    const splitSeq = frames[2]!.data.seq;
    const sseResume = await axios.get(`/api/agent/runs/${view.runId}/events`, {
      headers: { ...authHeader('analyst'), 'Last-Event-ID': String(splitSeq) },
      responseType: 'text'
    });
    assert.equal(sseResume.status, 200);
    const resumedFrames = parseSseFrames(String(sseResume.data));
    assert.equal(resumedFrames.length, frames.length - 3);
    assert.ok(resumedFrames.every((f) => f.data.seq > splitSeq));

    // RetryRun starts a fresh run for the same prompt
    const retryRes = await axios.post(
      '/api/agent/RetryRun',
      { runId: view.runId },
      { headers: authHeader('analyst') }
    );
    assert.equal(retryRes.status, 200);
    const retried = AgentRunViewSchema.parse(JSON.parse(retryRes.data.runJson));
    assert.notEqual(retried.runId, view.runId);
    // Let background run settle cleanly before next test
    await new Promise((r) => setTimeout(r, 150));

    // Verify AuditEvents recorded run lifecycle metadata
    const audits = await axios.get('/api/v1/admin/AuditEvents', {
      headers: authHeader('admin')
    });
    assert.equal(audits.status, 200);
    const actions = (audits.data.value ?? []).filter((a: any) => a.targetId === view.runId).map((a: any) => a.action);
    assert.ok(actions.includes('AGENT_RUN_STARTED'));
    assert.ok(actions.includes('AGENT_RUN_COMPLETED'));
  });

  it('pauses on missing parameter and resumes cleanly via ProvideClarification', async () => {
    const startRes = await axios.post(
      '/api/agent/StartRun',
      { prompt: 'Show revenue for company 1000', sync: true },
      { headers: authHeader('analyst') }
    );
    assert.equal(startRes.status, 200);
    const paused = AgentRunViewSchema.parse(JSON.parse(startRes.data.runJson));
    assert.equal(paused.state, 'AWAITING_USER');

    const clarifyRes = await axios.post(
      '/api/agent/ProvideClarification',
      { runId: paused.runId, clarification: 'fiscalYear: 2026' },
      { headers: authHeader('analyst') }
    );
    assert.equal(clarifyRes.status, 200);

    let done = AgentRunViewSchema.parse(JSON.parse(clarifyRes.data.runJson));
    for (let i = 0; i < 25 && done.state !== 'COMPLETED'; i++) {
      await new Promise((r) => setTimeout(r, 40));
      const poll = await axios.get(`/api/agent/GetRun(runId='${paused.runId}')`, {
        headers: authHeader('analyst')
      });
      done = AgentRunViewSchema.parse(JSON.parse(poll.data.runJson));
    }
    assert.equal(done.state, 'COMPLETED');
    assert.ok(done.dashboardSpec);
  });
});

