/**
 * G2-09.4, G2-09.5 & G2-09.9 — CAP HTTP Server Visibility Enforcement, Run Search, Task Naming & Feedback Tests.
 */
import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import cds from '@sap/cds';
import {
  AgentEventSchema,
  AgentRunViewSchema,
  FeedbackEventViewSchema,
  ViewerContextSchema
} from '@sria/contracts';
import { resetRunEngine } from '../srv/agent/runtime/run-engine.ts';
import { resetApprovalService } from '../srv/agent/approvals/approval-service.ts';
import { scanForChainOfThought } from '../srv/agent/visibility.ts';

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
  for (const blk of text.split(/\n\n+/)) {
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
    if (dataLine) frames.push({ id, event, data: JSON.parse(dataLine) });
  }
  return frames;
}

describe('AgentService G2-09 Visibility, Search, Task Naming & Feedback HTTP Tests', () => {
  it('enforces server-side visibility ceiling (User vs Details vs Admin) across GetRun, GetRunEvents, and SSE', async () => {
    resetRunEngine();
    resetApprovalService();

    // 1. GetViewerContext returns exact server-derived maxVisibility per persona
    const vcAnalyst = ViewerContextSchema.parse(
      JSON.parse((await axios.get('/api/agent/GetViewerContext()', { headers: authHeader('analyst') })).data.viewerJson)
    );
    assert.equal(vcAnalyst.maxVisibility, 'user');

    const vcManager = ViewerContextSchema.parse(
      JSON.parse((await axios.get('/api/agent/GetViewerContext()', { headers: authHeader('manager') })).data.viewerJson)
    );
    assert.equal(vcManager.maxVisibility, 'details');

    const vcAdmin = ViewerContextSchema.parse(
      JSON.parse((await axios.get('/api/agent/GetViewerContext()', { headers: authHeader('admin') })).data.viewerJson)
    );
    assert.equal(vcAdmin.maxVisibility, 'admin');

    // 2. FinanceAnalyst (`user` ceiling) runs a task -> admin diagnostics and details fields are stripped!
    const analystStart = await axios.post(
      '/api/agent/StartRun',
      { prompt: 'Show revenue for company 1000 in 2026', sync: true },
      { headers: authHeader('analyst') }
    );
    assert.equal(analystStart.status, 200);
    const analystView = AgentRunViewSchema.parse(JSON.parse(analystStart.data.runJson));
    assert.equal(analystView.visibilityLevel, 'user');
    assert.equal(analystView.traceId, null, 'User payload must NOT contain traceId');
    assert.equal(analystView.failureCode, null);
    assert.equal(analystView.usage.modelCalls, 0);
    assert.equal(analystView.usage.tokens, 0);
    assert.equal(analystView.policyDecisions, undefined, 'User payload must omit policyDecisions');
    assert.ok(analystView.steps.every((s) => s.outputDigest === null && s.errorCode === null));

    // Even if `analyst` explicitly asks for ?visibility=admin, server clamps to `'user'`!
    const clampedRun = AgentRunViewSchema.parse(
      JSON.parse(
        (
          await axios.get(`/api/agent/GetRun(runId='${analystView.runId}',visibility='admin')`, {
            headers: authHeader('analyst')
          })
        ).data.runJson
      )
    );
    assert.equal(clampedRun.visibilityLevel, 'user');
    assert.equal(clampedRun.traceId, null);

    const analystEventsRes = await axios.get(
      `/api/agent/GetRunEvents(runId='${analystView.runId}',afterSeq=0,visibility='admin')`,
      { headers: authHeader('analyst') }
    );
    assert.equal(analystEventsRes.status, 200);
    const analystEvents = (JSON.parse(analystEventsRes.data.eventsJson) as unknown[]).map((e) =>
      AgentEventSchema.parse(e)
    );
    assert.ok(analystEvents.length > 0);
    assert.ok(analystEvents.every((e) => e.visibility === 'user'), 'Analyst must only see user-visibility events');
    assert.ok(analystEvents.every((e) => e.tool === undefined), 'User-level events must strip tool argsRedacted');

    // Check SSE also filters strictly for `analyst` requesting `?visibility=admin`
    const sseAnalyst = await axios.get(
      `/api/agent/runs/${analystView.runId}/events?visibility=admin`,
      { headers: authHeader('analyst'), responseType: 'text' }
    );
    const sseFrames = parseSseFrames(String(sseAnalyst.data));
    assert.ok(sseFrames.every((f) => f.data.visibility === 'user'));

    // 3. FinanceManager (`details` ceiling): sees outputDigest & policyDecisions, STILL zero Admin traceId/tokens
    const mgrStart = await axios.post(
      '/api/agent/StartRun',
      { prompt: 'Show revenue for company 1000 in 2026', sync: true },
      { headers: authHeader('manager') }
    );
    const mgrView = AgentRunViewSchema.parse(JSON.parse(mgrStart.data.runJson));
    assert.equal(mgrView.visibilityLevel, 'details');
    assert.equal(mgrView.traceId, null, 'Details payload must NOT contain Admin traceId');
    assert.equal(mgrView.usage.tokens, 0);
    assert.ok(mgrView.policyDecisions && mgrView.policyDecisions.length > 0);
    assert.ok(mgrView.steps.some((s) => s.outputDigest !== null));

    const mgrEvents = JSON.parse(
      (
        await axios.get(`/api/agent/GetRunEvents(runId='${mgrView.runId}',afterSeq=0,visibility='admin')`, {
          headers: authHeader('manager')
        })
      ).data.eventsJson
    ) as any[];
    assert.ok(mgrEvents.every((e) => e.visibility !== 'admin'), 'Manager must NEVER receive admin events');
    assert.ok(mgrEvents.some((e) => e.visibility === 'details'));

    // 4. TenantAdmin (`admin` ceiling): sees traceId AND admin telemetry events (still zero chain-of-thought)
    const adminStart = await axios.post(
      '/api/agent/StartRun',
      { prompt: 'Show revenue for company 1000 in 2026', sync: true },
      { headers: authHeader('admin') }
    );
    const adminView = AgentRunViewSchema.parse(JSON.parse(adminStart.data.runJson));
    assert.equal(adminView.visibilityLevel, 'admin');
    assert.ok(adminView.traceId && adminView.traceId.length > 5);

    const adminEvents = JSON.parse(
      (
        await axios.get(`/api/agent/GetRunEvents(runId='${adminView.runId}',afterSeq=0,visibility='admin')`, {
          headers: authHeader('admin')
        })
      ).data.eventsJson
    ) as any[];
    assert.ok(adminEvents.some((e) => e.visibility === 'admin'));

    // Chain-of-thought inspection on ALL views and events -> zero findings
    assert.deepEqual(scanForChainOfThought(analystView), []);
    assert.deepEqual(scanForChainOfThought(mgrView), []);
    assert.deepEqual(scanForChainOfThought(adminView), []);
    assert.deepEqual(scanForChainOfThought(adminEvents), []);
  });

  it('supports RenameTask, SearchRuns, and non-sensitive FeedbackEvents (G2-09.9)', async () => {
    resetRunEngine();

    const startRes = await axios.post(
      '/api/agent/StartRun',
      { prompt: 'Show expenses for company 2000 in 2026', sync: true },
      { headers: authHeader('analyst') }
    );
    const run = AgentRunViewSchema.parse(JSON.parse(startRes.data.runJson));

    // RenameTask & SearchRuns
    const renameRes = await axios.post(
      '/api/agent/RenameTask',
      { runId: run.runId, title: 'Q4 Operating Cost Review' },
      { headers: authHeader('analyst') }
    );
    assert.equal(renameRes.status, 200);
    const renamed = AgentRunViewSchema.parse(JSON.parse(renameRes.data.runJson));
    assert.equal(renamed.taskTitle, 'Q4 Operating Cost Review');

    const searchHit = await axios.get(
      `/api/agent/SearchRuns(query='${encodeURIComponent('Operating Cost')}',limit=10)`,
      { headers: authHeader('analyst') }
    );
    assert.equal(searchHit.status, 200);
    const found = JSON.parse(searchHit.data.runsJson) as any[];
    assert.equal(found.length, 1);
    assert.equal(found[0].runId, run.runId);

    // Cross-user cannot see or rename another user's run
    const crossSearch = await axios.get(
      `/api/agent/SearchRuns(query='${encodeURIComponent('Operating Cost')}',limit=10)`,
      { headers: authHeader('manager') }
    );
    assert.equal(JSON.parse(crossSearch.data.runsJson).length, 0);

    const crossRename = await axios.post(
      '/api/agent/RenameTask',
      { runId: run.runId, title: 'Hijack' },
      { headers: authHeader('manager') }
    );
    assert.equal(crossRename.status, 404);

    // SubmitFeedback rejects financial figures & raw ledger field names (G2-09.9)
    const badMonetaryFeedback = await axios.post(
      '/api/agent/SubmitFeedback',
      {
        runId: run.runId,
        rating: 'down',
        category: 'accuracy',
        comment: 'Revenue should be $350,000.50 in GLAccount 400000'
      },
      { headers: authHeader('analyst') }
    );
    assert.equal(badMonetaryFeedback.status, 400);

    // Valid qualitative UX feedback persists & joins to runId
    const okFeedback = await axios.post(
      '/api/agent/SubmitFeedback',
      {
        runId: run.runId,
        rating: 'up',
        category: 'clarity',
        comment: 'Clear plan preview and helpful evidence drawer.'
      },
      { headers: authHeader('analyst') }
    );
    assert.equal(okFeedback.status, 200, JSON.stringify(okFeedback.data));
    const savedFb = FeedbackEventViewSchema.parse(JSON.parse(okFeedback.data.feedbackJson));
    assert.equal(savedFb.runId, run.runId);
    assert.equal(savedFb.rating, 'up');

    const listFbRes = await axios.get(`/api/agent/ListFeedback(runId='${run.runId}')`, {
      headers: authHeader('analyst')
    });
    assert.equal(listFbRes.status, 200);
    const fbList = JSON.parse(listFbRes.data.feedbacksJson) as any[];
    assert.equal(fbList.length, 1);
    assert.equal(fbList[0].feedbackId, savedFb.feedbackId);

    // Direct DB check confirms zero financial numbers in FeedbackEvents
    const rows = await (cds.db as any).run(
      SELECT.from('sria.finance.FeedbackEvents').where({ run_ID: run.runId })
    );
    assert.equal(rows.length, 1);
    assert.equal(rows[0].rating, 'up');
    assert.ok(!/\$\d/.test(rows[0].comment ?? ''));
  });
});

