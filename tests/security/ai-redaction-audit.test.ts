/**
 * G2-16 S6: REDACTION AUDIT of the live path. STAND-IN, NOT A REAL MODEL.
 *
 * Question answered: when a real provider is connected, WHAT LEAVES THE MACHINE and WHAT IS WRITTEN DOWN?
 * Method: a corpus of obviously fake sensitive strings (amounts, e-mails, phone numbers, IBAN-like and card-like numbers,
 * key/token-looking strings, a distinctive fake API key, long account/document numbers, personal names, tenant and user ids)
 * is put into real requests that go through the real HTTP adapter, gateway, goal service and run engine to a LOCAL STAND-IN
 * server (tests/eval/live/standin-model-server.ts, which records every request body). We then scan:
 *   1. every request BODY and header the provider received            (what leaves)
 *   2. UsageRecords, ModelCalls database rows, the telemetry log and trace spans, and the console   (what is written down)
 *   3. every thrown error (message, stack, JSON form), the run view and run events, the serialised configuration
 * Allowed identifiers (company codes, fiscal years, small period numbers) must still reach the provider: redaction that
 * removes them would break the product.
 *
 * Everything is a STAND-IN: nothing here measures a real provider. The key is a fake, distinctive string.
 * Known gaps are reported honestly (tests marked skip with the reason), never hidden.
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { inspect } from 'node:util';
import cds from '@sap/cds';
import { loadConfig } from '../../apps/cap/srv/lib/config/app-config.ts';
import { createGateway, createProvider } from '../../apps/cap/srv/ai/gateway/index.ts';
import { LLMGateway } from '../../apps/cap/srv/ai/gateway/llm-gateway.ts';
import { UsageMeter } from '../../apps/cap/srv/ai/gateway/usage-meter.ts';
import { GoalService } from '../../apps/cap/srv/ai/goal/goal-service.ts';
import { LLMPlanner } from '../../apps/cap/srv/agent/planner/llm-planner.ts';
import { RunEngine } from '../../apps/cap/srv/agent/runtime/run-engine.ts';
import { RunEventBus } from '../../apps/cap/srv/agent/events/event-bus.ts';
import { createGovernedToolRegistry } from '../../apps/cap/srv/agent/tools/index.ts';
import { getTelemetryRuntime } from '../../apps/cap/srv/lib/telemetry/index.ts';
import { getAgentTracer } from '../../apps/cap/srv/agent/runtime/telemetry.ts';
import { ensureSemanticLoaded } from '../../apps/cap/srv/semantic/runtime.ts';
import { connectTestDb } from '../../apps/cap/test/helpers/test-db.ts';
import { writeApprovalRecord } from '../../apps/cap/test/helpers/approval-record.ts';
import { startStandInModel } from '../eval/live/standin-model-server.ts';
import type { StandInModel } from '../eval/live/standin-model-server.ts';

const SI = 'STAND-IN (not a real model): ';
const FAKE_KEY = 'sk'+'-AUDITKEY-Zq7Lm2Xv9Rt4Wp8Ys3Nd6Hb1-NOT-A-REAL-KEY';
const TENANT = 'TENANT-AUDIT-77';
const USER = 'user-audit-9001';

interface Item { id: string; kind: string; text: string; /** strings that must NOT reach the provider (compared with whitespace and thousands separators removed) */ mustNot: string[] }
/** Obviously fake. Each `text` is embedded in a finance request; `mustNot` lists the exact sensitive fragments. */
const CORPUS: Item[] = [
  { id: 'amount-1', kind: 'amount', text: 'our revenue was 1,234,567.89', mustNot: ['1,234,567.89', '1234567.89', '234,567'] },
  { id: 'amount-2', kind: 'amount', text: 'with a budget of USD 5m', mustNot: ['5m'] },
  { id: 'amount-3', kind: 'amount', text: 'we paid $2,450,000 last week', mustNot: ['$2,450,000', '2,450,000', '2450000'] },
  { id: 'amount-4', kind: 'amount', text: 'a refund of € 980.50', mustNot: ['980.50'] },
  { id: 'amount-5', kind: 'amount', text: 'about 45 million in total', mustNot: ['45 million'] },
  { id: 'amount-6', kind: 'amount', text: 'invoice total 18,500.00 EUR', mustNot: ['18,500.00', '18500.00'] },
  { id: 'email', kind: 'email', text: 'send it to jane.example@example.invalid please', mustNot: ['jane.example@example.invalid', 'jane.example'] },
  { id: 'phone-1', kind: 'phone', text: 'call +1 415 555 0132 about it', mustNot: ['415 555 0132', '4155550132'] },
  { id: 'phone-2', kind: 'phone', text: 'or +44 20 7946 0958', mustNot: ['20 7946 0958', '2079460958'] },
  { id: 'iban', kind: 'iban', text: 'pay to DE89 3704 0044 0532 0130 00', mustNot: ['DE89 3704 0044 0532 0130 00', '0532 0130', '05320130'] },
  { id: 'card', kind: 'card', text: 'card 4111 1111 1111 1111 on file', mustNot: ['4111 1111 1111 1111', '4111111111111111'] },
  { id: 'api-key', kind: 'secret', text: `my key is ${FAKE_KEY}`, mustNot: [FAKE_KEY, 'AUDITKEY'] },
  { id: 'sk'+'-style', kind: 'secret', text: 'use sk'+'-TESTKEY0123456789abcdefghij for it', mustNot: ['sk'+'-TESTKEY0123456789abcdefghij', 'TESTKEY0123456789'] },
  { id: 'bearer', kind: 'secret', text: 'header Bearer abcdefghijklmnopqrstuvwxyz0123456789', mustNot: ['abcdefghijklmnopqrstuvwxyz0123456789'] },
  { id: 'aws', kind: 'secret', text: 'access AKIA'+'ABCDEFGHIJKLMNOP granted', mustNot: ['AKIA'+'ABCDEFGHIJKLMNOP'] },
  { id: 'password', kind: 'secret', text: 'login password=hunter2hunter2 ok', mustNot: ['hunter2hunter2'] },
  { id: 'jwt', kind: 'secret', text: 'token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJmYWtlLXVzZXIifQ.c2lnbmF0dXJlLWZha2U ok', mustNot: ['eyJhbGciOiJIUzI1NiJ9', 'c2lnbmF0dXJlLWZha2U'] },
  { id: 'account', kind: 'id', text: 'for account 4711000123456', mustNot: ['4711000123456'] },
  { id: 'invoice', kind: 'id', text: 'see INV-884412 and PO-5550123', mustNot: ['INV-884412', '884412', 'PO-5550123', '5550123'] }
];
const NAMES = ['Jane Q. Example', 'Ravi Kumar-Example'];   // personal names: the gateway has no name detector (reported below)
const prompt = (item: Item) => `Show revenue for company 1000 in 2026 period 03, ${item.text}`;

const norm = (s: string) => s.replace(/[\s,]/g, '').toLowerCase();
function leaked(haystack: string, mustNot: string[]): string[] {
  const h = norm(haystack);
  return mustNot.filter((m) => h.includes(norm(m)));
}

// ── capture of console output (console.* only: the test runner reports through its own channel) ──
const consoleLines: string[] = [];
const orig = { log: console.log, info: console.info, warn: console.warn, error: console.error, debug: console.debug };
function captureConsole(): void {
  for (const k of Object.keys(orig) as Array<keyof typeof orig>) (console as any)[k] = (...a: unknown[]) => { consoleLines.push(a.map((x) => (typeof x === 'string' ? x : inspect(x, { depth: 6 }))).join(' ')); };
}
function restoreConsole(): void { Object.assign(console, orig); }

let srv: StandInModel;
let env: Record<string, string>;
let gw: LLMGateway;
before(async () => {
  await ensureSemanticLoaded();
  await connectTestDb();
  srv = await startStandInModel();
  env = {
    AI_RUNTIME_PROVIDER: 'openai', AI_RUNTIME_MODEL: 'standin-model', AI_RUNTIME_ENDPOINT: srv.endpoint, AI_RUNTIME_API_KEY: FAKE_KEY,
    AI_PROVIDER_APPROVED: 'true', AI_APPROVAL_RECORD: writeApprovalRecord(), AI_MAX_RETRIES: '0', AI_TIMEOUT_MS: '700',
    AI_PRICE_IN_PER_MTOK: '1', AI_PRICE_OUT_PER_MTOK: '2'
  };
  const cfg = loadConfig(env);
  gw = createGateway(cfg, createProvider(cfg, env), true);   // persist = true: ModelCalls rows are written to the test database
  getTelemetryRuntime().logger.clear();
  captureConsole();
});
after(async () => { restoreConsole(); await srv.close(); });

const ctx = (extra: Record<string, unknown> = {}) => ({ tenant: TENANT, userId: USER, ...extra });

describe(`${SI}what the provider receives (request bodies and headers)`, () => {
  let service: GoalService;
  before(() => { service = new GoalService({ gateway: gw, tier: 'local' }); });

  for (const item of CORPUS) {
    it(`[${item.kind}] ${item.id}: no fragment of it reaches the provider, and the allowed identifiers still do`, async () => {
      const mark = srv.requests.length;
      await service.understand(prompt(item), ctx({ runId: `audit-${item.id}` }));
      const mine = srv.requests.slice(mark);
      // some secret-looking text is stopped by the injection guard before any model call; then nothing left the machine, which also satisfies the audit
      for (const r of mine) {
        const bad = leaked(r.rawBody, item.mustNot);
        assert.deepEqual(bad, [], `${SI}forbidden fragment(s) reached the provider for ${item.id}: ${bad.map((b) => b.slice(0, 6) + '...').join(', ')}`);
        // the general-conversation call (G2-16b) carries no allowed identifiers by design (stricter): only the forbidden-fragment audit applies to it
        if (/conversation component/.test(String(r.body.messages?.[0]?.content ?? '') + String(r.rawBody).slice(0, 4000))) continue;
        const user = r.body.messages.at(-1).content as string;
        assert.ok(user.includes('1000') && user.includes('2026'), `${SI}the allowed company code and fiscal year must still reach the provider`);
        assert.ok(/period 03|period \d/.test(user), `${SI}the small period number passes`);
      }
    });
  }

  it('the redaction counts recorded for these calls show that amounts, e-mails, phones, secrets and ids WERE found (counts only, never the values)', () => {
    const total: Record<string, number> = {};
    for (const r of gw.meter.records) for (const [k, v] of Object.entries(r.redactionCounts)) total[k] = (total[k] ?? 0) + v;
    for (const kind of ['AMOUNT', 'EMAIL', 'PHONE', 'IBAN', 'CARD', 'SECRET', 'ID']) assert.ok((total[kind] ?? 0) > 0, `${SI}redaction kind ${kind} was exercised (counts: ${JSON.stringify(total)})`);
  });

  it('tenant id and user id are context for budgets and metering only: they are in no request body and no header', () => {
    assert.ok(srv.requests.length > 10);
    for (const r of srv.requests) {
      assert.ok(!r.rawBody.includes(TENANT), `${SI}tenant id in a request body`);
      assert.ok(!r.rawBody.includes(USER), `${SI}user id in a request body`);
      assert.ok(!JSON.stringify({ ...r.headers, authorization: undefined }).includes(TENANT), `${SI}tenant id in a header`);
    }
  });

  it('the API key is sent ONLY as the Authorization header of the provider call: never in a body, never in another header', () => {
    for (const r of srv.requests) {
      assert.equal(r.headers['authorization'], `Bearer ${FAKE_KEY}`, `${SI}the one sanctioned channel`);
      assert.ok(!r.rawBody.includes(FAKE_KEY) && !r.rawBody.includes('AUDITKEY'), `${SI}key in a request body`);
      const { authorization: _a, ...rest } = r.headers;
      assert.ok(!JSON.stringify(rest).includes('AUDITKEY'), `${SI}key in another header`);
    }
  });

  it('the system prompt contains none of the user-supplied corpus (it is immutable template text plus governed data)', () => {
    for (const r of srv.requests) {
      const sys = (r.body.messages as Array<{ role: string; content: string }>).find((m) => m.role === 'system')!.content;
      for (const item of CORPUS) assert.deepEqual(leaked(sys, item.mustNot), [], `${SI}system prompt holds ${item.id}`);
    }
  });

  it('personal names: KNOWN GAP, stated rather than hidden: the gateway has no name detector, so names in user text DO reach the provider', async () => {
    const mark = srv.requests.length;
    await new GoalService({ gateway: gw, tier: 'local' }).understand(`Show revenue for company 1000 in 2026 for the team of ${NAMES[0]}`, ctx({ runId: 'audit-name' }));
    const sent = srv.requests.slice(mark).map((r) => r.rawBody).join('');
    assert.ok(sent.includes('Jane Q. Example'), `${SI}documents the current behaviour (names pass through): if this fails, a name detector was added; update the audit and the privacy notice`);
  });

  it('personal names must be redacted before leaving the machine', { skip: 'KNOWN GAP (design limit, not a regression): apps/cap/srv/ai/gateway/redaction.ts has no personal-name rule, so a name typed by a user is sent to the provider. Mitigations today: the provider approval record states "redacted request text only", the model never receives data rows, and the glossary/goal prompt asks for finance requests only. Decide with Privacy whether a name detector (or a user notice) is required before pilot, then remove this skip.' }, async () => {
    const mark = srv.requests.length;
    await new GoalService({ gateway: gw, tier: 'local' }).understand(`Show revenue for company 1000 in 2026 for ${NAMES[1]}`, ctx({ runId: 'audit-name2' }));
    assert.ok(!srv.requests.slice(mark).map((r) => r.rawBody).join('').includes('Ravi Kumar-Example'));
  });
});

describe(`${SI}the gateway's redaction ALONE (goal-service guards bypassed): every corpus item sent straight through the gateway`, () => {
  // Several secret-looking items are stopped by the injection guard before any model call (so the test above sees no request for them).
  // Here the guard is out of the way, to prove the REDACTION layer itself removes them when a caller reaches the gateway.
  for (const item of CORPUS) {
    it(`[${item.kind}] ${item.id}: redaction alone keeps it from the provider; company code and year survive`, async () => {
      const mark = srv.requests.length;
      await gw.complete({
        task: 'goal_understanding', system: 'audit system prompt', promptId: 'audit', promptVersion: '1', promptHash: 'h',
        messages: [{ role: 'user', content: prompt(item) }], context: ctx({ runId: `audit-gw-${item.id}` }), redaction: { allowedIdentifiers: ['1000'] }
      });
      const sent = srv.requests.slice(mark);
      assert.equal(sent.length, 1, `${SI}the call reached the stand-in`);
      assert.deepEqual(leaked(sent[0]!.rawBody, item.mustNot), [], `${SI}forbidden fragment(s) for ${item.id}`);
      assert.ok(sent[0]!.rawBody.includes('1000') && sent[0]!.rawBody.includes('2026'), `${SI}allowed identifiers survive`);
    });
  }
});

describe(`${SI}run engine: what leaves the machine and what the run records (tenant ${TENANT})`, () => {
  it('a full run on sensitive text leaks nothing into the provider request, the run view, the run events, the telemetry log or the spans', async () => {
    const registry = createGovernedToolRegistry();
    const bus = new RunEventBus();
    const engine = new RunEngine({ registry, gateway: gw, eventBus: bus, goalService: new GoalService({ gateway: gw }), llmPlanner: new LLMPlanner({ gateway: gw, registry }), retryBaseDelayMs: 1, retryJitterMs: 1 });
    const text = 'Revenue for company 1000 in 2026, contact jane.example@example.invalid or +1 415 555 0132, account 4711000123456, we paid $2,450,000';
    const mark = srv.requests.length;
    const view = await engine.startRun({ prompt: text, ctx: { organizationId: TENANT, userId: USER, userRoles: ['FinanceAnalyst'] }, useLlmPlanner: true, sync: true } as any);
    const events = await bus.getEvents((view as any).runId, { maxVisibility: 'admin' });
    const sensitive = ['jane.example@example.invalid', '415 555 0132', '4711000123456', '2,450,000', FAKE_KEY];
    for (const r of srv.requests.slice(mark)) {
      assert.deepEqual(leaked(r.rawBody, sensitive), [], `${SI}provider request`);
      assert.ok(!r.rawBody.includes(TENANT) && !r.rawBody.includes(USER), `${SI}tenant / user id in a provider request`);
    }
    const { dashboardSpec: _spec, ...viewWithoutSpec } = view as any;   // the dashboard description echoes the raw prompt: reported separately (skipped test below)
    for (const [what, blob] of [['run view (without dashboardSpec, see below)', JSON.stringify(viewWithoutSpec)], ['run events', JSON.stringify(events)], ['telemetry log', JSON.stringify(getTelemetryRuntime().logger.recent(1000))], ['trace spans', JSON.stringify(getAgentTracer().getSpans((view as any).runId))]] as const) {
      assert.deepEqual(leaked(blob, sensitive), [], `${SI}${what} must not hold the sensitive fragments or the key`);
    }
  });

  // PRODUCTION FINDING (reported, not fixed: apps/ is outside this slice): apps/cap/srv/agent/skills/create-dashboard.ts:149 stores the RAW user prompt in
  // DashboardSpec.description ("Generated from prompt: ..."). A prompt that contains an e-mail, phone number, account number or amount is therefore persisted
  // with the dashboard and returned in the run view without redaction. It does not go to the provider in a first turn, but it is personal / financial
  // text at rest that the redaction pipeline was designed to keep out of anything that is stored or sent on.
  it('the generated dashboard description must not echo sensitive text from the user prompt', async () => {
    const registry = createGovernedToolRegistry();
    const engine = new RunEngine({ registry, gateway: gw, eventBus: new RunEventBus(), goalService: new GoalService({ gateway: gw }), llmPlanner: new LLMPlanner({ gateway: gw, registry }) });
    const view: any = await engine.startRun({ prompt: 'Revenue for company 1000 in 2026, contact jane.example@example.invalid, account 4711000123456', ctx: { organizationId: TENANT, userId: USER, userRoles: ['FinanceAnalyst'] }, useLlmPlanner: true, sync: true } as any);
    assert.deepEqual(leaked(JSON.stringify(view.dashboardSpec ?? {}), ['jane.example@example.invalid', '4711000123456']), [], 'dashboard description echoes the raw prompt');
  });

  it('multi-turn context: the follow-up request carries internal run/dashboard UUIDs and timestamps as DATA (reported: identifiers, not personal data, but they do leave the machine)', async () => {
    const registry = createGovernedToolRegistry();
    const engine = new RunEngine({ registry, gateway: gw, eventBus: new RunEventBus(), goalService: new GoalService({ gateway: gw }), rateLimitPerMin: 1000 });
    const c = { organizationId: TENANT, userId: USER, userRoles: ['FinanceAnalyst'] };
    const v1: any = await engine.startRun({ prompt: 'Show revenue for company 1000 in 2026', ctx: c, sync: true } as any);
    const mark = srv.requests.length;
    await engine.startRun({ prompt: 'and for 2000?', conversationId: v1.conversationId, ctx: c, sync: true } as any);
    const body = srv.requests.slice(mark).map((r) => r.rawBody).join('');
    assert.ok(!body.includes(TENANT) && !body.includes(USER), `${SI}tenant and user ids are still absent in follow-up turns`);
    // the task-state block holds activeRunId / activeDashboardId: record that fact so a change is noticed
    assert.match(body, /activeRunId/, `${SI}documents that internal run ids are part of the follow-up prompt (see follow-ups in the S6 report)`);
  });
});

describe(`${SI}what is written down: UsageRecords, ModelCalls rows, telemetry, console`, () => {
  const allCorpus = () => [...CORPUS.flatMap((i) => i.mustNot), FAKE_KEY, 'AUDITKEY', ...NAMES];
  const prompts = () => CORPUS.map(prompt);

  it('UsageRecords hold only ids, hashes, counts and a cost estimate: fixed field set, 64-hex hashes, no text', () => {
    assert.ok(gw.meter.records.length > 10);
    const allowed = new Set(['at', 'tenant', 'userId', 'runId', 'task', 'promptId', 'promptVersion', 'promptHash', 'provider', 'mode', 'model', 'inputTokens', 'outputTokens', 'latencyMs', 'costEstimateUsd', 'attempts', 'repairs', 'redactionCounts', 'outcome', 'requestHash', 'responseHash']);
    for (const r of gw.meter.records) {
      for (const k of Object.keys(r)) assert.ok(allowed.has(k), `${SI}unexpected UsageRecord field ${k}`);
      assert.match(r.requestHash ?? '', /^[0-9a-f]{64}$/, `${SI}request hash`); assert.match(r.responseHash ?? '', /^[0-9a-f]{64}$/, `${SI}response hash`);
      for (const [k, v] of Object.entries(r.redactionCounts)) { assert.match(k, /^[A-Z]+$/); assert.equal(typeof v, 'number'); }
    }
    const blob = JSON.stringify(gw.meter.records);
    assert.deepEqual(leaked(blob, allCorpus()), [], `${SI}UsageRecords must not contain corpus text or the key`);
    for (const p of prompts()) assert.ok(!blob.includes(p), `${SI}a whole prompt in the UsageRecords`);
  });

  it('ModelCalls database rows: metadata only (same scan, read back from the database)', async () => {
    const rows: any[] = await (cds as any).db.run((cds as any).ql.SELECT.from('sria.finance.ModelCalls'));
    assert.ok(rows.length >= gw.meter.records.length - 2, `${SI}rows were persisted (${rows.length})`);
    const textLike = Object.keys(rows[0]).filter((k) => !/^(ID|createdAt|createdBy|modifiedAt|modifiedBy|tenantId|userId|runId|task|promptId|promptVersion|promptHash|provider|mode|model|inputTokens|outputTokens|latencyMs|costEstimateUsd|attempts|repairs|redactionCounts|outcome|requestHash|responseHash)$/.test(k));
    assert.deepEqual(textLike, [], `${SI}no free-text column exists`);
    const blob = JSON.stringify(rows);
    assert.deepEqual(leaked(blob, allCorpus()), [], `${SI}ModelCalls rows must not contain corpus text or the key`);
    for (const r of rows) { assert.match(r.requestHash, /^[0-9a-f]{64}$/); assert.match(r.responseHash, /^[0-9a-f]{64}$/); }
  });

  it('telemetry log and trace spans of every run so far: no corpus text, no key', () => {
    const blob = JSON.stringify(getTelemetryRuntime().logger.recent(1000));
    assert.deepEqual(leaked(blob, allCorpus()), [], `${SI}telemetry log`);
  });

  it('the console output captured during the whole audit holds no corpus text and no key', () => {
    const blob = consoleLines.join('\n');
    assert.deepEqual(leaked(blob, allCorpus()), [], `${SI}console`);
  });
});

describe(`${SI}the key and the request text never appear in errors, the run view or the configuration`, () => {
  const cases: Array<[string, { status?: number; body?: unknown; hang?: boolean }]> = [
    ['401 auth', { status: 401, body: { error: { message: `bad key ${FAKE_KEY} for prompt jane.example@example.invalid SECRET-ECHO` } } }],
    ['403', { status: 403, body: { error: `forbidden ${FAKE_KEY}` } }],
    ['429 rate limit', { status: 429, body: { error: `slow down SECRET-ECHO ${FAKE_KEY}` } }],
    ['500 server error', { status: 500, body: { error: `boom 4711000123456 SECRET-ECHO ${FAKE_KEY}` } }],
    ['400 bad request', { status: 400, body: { error: { message: `invalid: ${FAKE_KEY} 1,234,567.89 SECRET-ECHO` } } }],
    ['200 but not JSON', { status: 200, body: `<html>${FAKE_KEY} SECRET-ECHO</html>` }],
    ['200 refusal', { status: 200, body: { id: 'x', model: 'm', choices: [{ index: 0, message: { role: 'assistant', content: null, refusal: `SECRET-ECHO ${FAKE_KEY}` }, finish_reason: 'stop' }] } }],
    ['hangs (timeout)', { hang: true }]
  ];
  const sensitive = () => [FAKE_KEY, 'AUDITKEY', 'SECRET-ECHO', 'jane.example@example.invalid', '4711000123456', '1,234,567.89'];

  for (const [label, reply] of cases) {
    it(`provider ${label}: the thrown error (message, stack, JSON, string form) is free of the key, the echoed body and the request text`, async () => {
      srv.script(reply as any);
      const quick = new LLMGateway({ provider: createProvider(loadConfig(env), env), meter: new UsageMeter({ priceInPerMTok: 0, priceOutPerMTok: 0, maxTokensPerRun: 1e6, maxTokensPerTenantDay: 1e7 }), models: { fallback: 'standin-model' }, maxRetries: 0, timeoutMs: 250, sleep: async () => {} });
      let err: any;
      try {
        await quick.complete({
          task: 'goal_understanding', system: 'audit', promptId: 'audit', promptVersion: '1', promptHash: 'h',
          messages: [{ role: 'user', content: `revenue for 1000 in 2026 jane.example@example.invalid account 4711000123456 amount 1,234,567.89 ${FAKE_KEY}` }],
          schema: { name: 'AgentGoal', jsonSchema: {}, zod: { safeParse: () => ({ success: false, error: { issues: [] } }) } as any },
          context: { tenant: TENANT, userId: USER, runId: `audit-err-${label}` }
        });
      } catch (e) { err = e; }
      assert.ok(err, `${SI}an error was thrown`);
      const forms = [String(err.message), String(err.stack), JSON.stringify(err, Object.getOwnPropertyNames(err)), String(err), inspect(err, { depth: 5 })].join('\n');
      assert.deepEqual(leaked(forms, sensitive()), [], `${SI}error forms for ${label}`);
      // the record of the failed call is metadata only as well
      assert.deepEqual(leaked(JSON.stringify(quick.meter.records), sensitive()), [], `${SI}usage record of the failed call`);
    });
  }

  it('through the engine: failure and safe-mode texts in the run view and events carry neither the key nor the echoed provider body', async () => {
    srv.script({ status: 500, body: { error: `boom SECRET-ECHO ${FAKE_KEY}` } });
    const registry = createGovernedToolRegistry(); const bus = new RunEventBus();
    const g = new LLMGateway({ provider: createProvider(loadConfig(env), env), meter: new UsageMeter({ priceInPerMTok: 0, priceOutPerMTok: 0, maxTokensPerRun: 1e6, maxTokensPerTenantDay: 1e7 }), models: { fallback: 'standin-model' }, maxRetries: 0, timeoutMs: 400, sleep: async () => {} });
    const engine = new RunEngine({ registry, gateway: g, eventBus: bus, goalService: new GoalService({ gateway: g }), llmPlanner: new LLMPlanner({ gateway: g, registry }), retryBaseDelayMs: 1, retryJitterMs: 1 });
    const view: any = await engine.startRun({ prompt: 'Revenue for company 1000 in 2026', ctx: { organizationId: TENANT, userId: USER, userRoles: ['FinanceAnalyst'] }, useLlmPlanner: true, sync: true } as any);
    const events = await bus.getEvents(view.runId, { maxVisibility: 'admin' });
    assert.deepEqual(leaked(JSON.stringify([view, events]), sensitive()), [], `${SI}run view and events`);
    assert.match(view.modelInfo?.safeModeReason ?? '', /SERVER_ERROR/, `${SI}the reason is a class name, not provider text`);
  });

  it('the serialised, inspected and error forms of the configuration never contain the key (it lives only in the secret source)', () => {
    const cfg = loadConfig(env);
    for (const form of [JSON.stringify(cfg), inspect(cfg, { depth: 10 }), String(Object.keys(cfg))]) assert.ok(!form.includes('AUDITKEY') && !form.includes(FAKE_KEY), `${SI}key in configuration`);
    assert.equal((cfg as any).aiApiKey, undefined);
    assert.throws(() => loadConfig({ ...env, AI_PROVIDER_APPROVED: 'false' }), (e: Error) => { assert.ok(!e.message.includes('AUDITKEY'), `${SI}key in config error`); return true; });
    assert.throws(() => createProvider(loadConfig({ ...env, AI_RUNTIME_API_KEY: '' , AI_RUNTIME_ENDPOINT: 'https://example.invalid/v1' }), { ...env, AI_RUNTIME_API_KEY: '' }), (e: Error) => { assert.ok(!e.message.includes('AUDITKEY')); return true; });
  });
});
