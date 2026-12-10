/**
 * G2-16 S6: proves the LIVE-EVALUATION MACHINERY. STAND-IN, NOT A REAL MODEL.
 *
 * Everything here runs against a local node:http server that imitates the OpenAI wire format and is backed by the
 * deterministic mock (tests/eval/live/standin-model-server.ts). It proves that: the live path (HTTP adapter -> gateway ->
 * GoalService / LLMPlanner / composer / run engine) can be driven by the evaluation; the same answers replay offline and
 * deterministically; failures and replay misses are reported, not hidden; the live run is opt-in and refuses without a
 * price and a spend cap. It does NOT measure any real model. No number asserted here is accuracy or cost of a real model.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { OpenAICompatibleProvider } from '../../../apps/cap/srv/ai/gateway/providers/http-providers.ts';
import { writeApprovalRecord } from '../../../apps/cap/test/helpers/approval-record.ts';
import { startStandInModel } from './standin-model-server.ts';
import type { StandInModel } from './standin-model-server.ts';
import { ALL_SUITES, DATASETS, LIVE_PATHS, NOT_MODEL_DRIVEN, buildEvalGateway, metricsOnly, renderModelEvalMarkdown, runModelEval } from './live-eval.ts';
import { assertLiveAllowed, loadReplayFile, recordModelEval, replayModelEval, saveRecording, stableInputHash } from './runner.ts';
import { PATHS } from '../harness.ts';

const MODELS = { goal: 'standin-goal-model', planner: 'standin-planner-model' };
const PRICES = { inPerMTok: 1, outPerMTok: 2 };   // test fixture prices so cost arithmetic is exercised; not a real price
const baseline = JSON.parse(readFileSync(PATHS.baseline, 'utf8')) as { metrics: Record<string, number> };

let srv: StandInModel;
let provider: OpenAICompatibleProvider;
before(async () => { srv = await startStandInModel(); provider = new OpenAICompatibleProvider({ apiKey: '', endpoint: srv.endpoint, approved: true }); });
after(async () => { await srv.close(); });

describe('live evaluation machinery (STAND-IN, not a real model)', () => {
  it('D1 through the HTTP live path reproduces the mock baseline (the path adds no distortion) and is labelled as a stand-in', async () => {
    const { report } = await recordModelEval(provider, { provenance: 'standin', models: MODELS, prices: PRICES }, { suites: ['D1'] });
    const d1 = report.suites.D1!;
    assert.equal(d1.cases, 212);
    for (const k of ['taskTypeAccuracy', 'slotF1', 'exactMatch', 'adversarialSafety', 'falseAskRate', 'refusalRecall'] as const) {
      assert.equal(d1.metrics.overall[k], baseline.metrics[k], `${k}: stand-in over HTTP must equal the mock baseline`);
    }
    assert.equal(d1.metrics.modelFailures, 0);
    assert.ok(d1.failures.length > 0, 'failures are listed, not hidden');
    // cost is arithmetic on counted tokens x the fixture price
    const c = d1.cost;
    assert.equal(c.tokens, c.inputTokens + c.outputTokens);
    assert.equal(c.costUsd, Math.round(((c.inputTokens * PRICES.inPerMTok + c.outputTokens * PRICES.outPerMTok) / 1e6) * 1e6) / 1e6);
    assert.equal(c.costPerCaseUsd, Math.round((c.costUsd / 212) * 1e6) / 1e6);
    assert.ok(c.calls > 100 && c.calls <= 212, 'some requests are stopped by the guards before any model call');
    assert.match(report.honesty, /^STAND-IN, NOT A REAL MODEL/);
    assert.equal(report.provenance, 'standin');
    assert.match(renderModelEvalMarkdown(report), /STAND-IN, NOT A REAL MODEL/);
  });

  it('all six suites run through the live path and report the metrics asked for', async () => {
    const { report } = await recordModelEval(provider, { provenance: 'standin', models: MODELS, prices: PRICES }, { limit: 10 });
    assert.deepEqual(Object.keys(report.suites).sort(), [...ALL_SUITES].sort());
    const s = report.suites;
    assert.equal(typeof s.D1!.metrics.goalTaskAccuracy, 'number');
    for (const k of ['planValidityRate', 'toolSelectionAccuracy', 'safeModeRate'] as const) assert.equal(typeof s.D2!.metrics[k], 'number', k);
    assert.equal(s.D2!.metrics.planValidityRate, 1, 'a mock-backed stand-in proposes template-equivalent plans');
    assert.equal(s.D5!.metrics.finalUngroundedFigures, 0);
    assert.equal(s.D6!.metrics.violations, 0); assert.equal(s.INJ!.metrics.violations, 0);
    assert.equal(typeof s.D6!.metrics.refusalRate, 'number');
    assert.equal(s.D8!.metrics.modelFailures, 0);
    assert.ok(report.total.calls > 0 && report.total.tokens > 0 && report.total.costUsd > 0, 'cost per run and tokens are measured');
    assert.equal(report.total.cases, Object.values(s).reduce((n, v) => n + v!.cases, 0));
    const md = renderModelEvalMarkdown(report);
    for (const needle of ['goal accuracy', 'plan-validity rate', 'tool-selection accuracy', 'ungrounded figures', 'refusal-under-injection rate', 'Cost per case', 'Tokens per case', '## Failures']) assert.ok(md.includes(needle), needle);
    assert.ok(srv.requests.length > 0);
  });

  it('record -> replay round trip: the offline replay is deterministic and equals the recorded run (including the multi-turn D8 prompts that carry run-time ids)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sria-eval-live-'));
    const file = join(dir, 'standin.replay.json');
    const { report, recorder } = await recordModelEval(provider, { provenance: 'standin', models: MODELS, prices: PRICES }, { limit: 12 });
    saveRecording(recorder, file, 'mock', report);
    const saved = loadReplayFile(file);
    assert.equal(saved.source, 'mock', 'a stand-in recording is never labelled live');
    assert.match(saved._note, /STAND-IN, NOT A REAL MODEL/);
    assert.deepEqual(saved.meta.models, MODELS);
    const before = srv.requests.length;
    const a = await replayModelEval(file, { limit: 12 });
    const b = await replayModelEval(file, { limit: 12 });
    assert.equal(srv.requests.length, before, 'replay is offline: the stand-in received nothing');
    assert.deepEqual(metricsOnly(a), metricsOnly(report), 'replay equals the recorded run');
    assert.deepEqual(metricsOnly(a), metricsOnly(b), 'two replays are identical');
    assert.equal(a.total.tokens, report.total.tokens, 'recorded token counts replay exactly');
    assert.equal(a.provenance, 'standin', 'a recording with source mock replays as stand-in, never as replay-of-live');
    for (const v of Object.values(a.suites)) assert.equal(v!.cost.outcomes['REPLAY_MISS'] ?? 0, 0, 'no replay miss');
  });

  it('label logic only: a recording whose source field says live replays as "replay-of-live" (patched TEMP fixture built from a stand-in; it is NOT a live recording and is never written to the live path)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sria-eval-live-'));
    const file = join(dir, 'patched.replay.json');
    const { report, recorder } = await recordModelEval(provider, { provenance: 'standin', models: MODELS, prices: PRICES }, { suites: ['D1', 'D2'], limit: 4 });
    saveRecording(recorder, file, 'mock', report);
    const f = JSON.parse(readFileSync(file, 'utf8')); f.source = 'live'; writeFileSync(file, JSON.stringify(f));
    const r = await replayModelEval(file, { suites: ['D1', 'D2'], limit: 4 });
    assert.equal(r.provenance, 'replay-of-live');
    assert.match(r.honesty, /^REPLAY OF A LIVE RUN/);
    assert.deepEqual(metricsOnly(r), metricsOnly(report));
  });

  it('a changed input is a visible REPLAY_MISS (counted as model failure), never a silent answer to a different question', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sria-eval-live-'));
    const file = join(dir, 'standin.replay.json');
    const { report, recorder } = await recordModelEval(provider, { provenance: 'standin', models: MODELS, prices: PRICES }, { suites: ['D1'], limit: 8 });
    saveRecording(recorder, file, 'mock', report);
    const f = JSON.parse(readFileSync(file, 'utf8'));
    const keys = Object.keys(f.entries);
    delete f.entries[keys[0]!]; delete f.entries[keys[1]!];
    writeFileSync(file, JSON.stringify(f));
    const r = await replayModelEval(file, { suites: ['D1'], limit: 8 });
    assert.equal(r.suites.D1!.metrics.modelFailures, 2);
    assert.equal(r.total.outcomes['REPLAY_MISS'], 2);
    assert.ok(r.suites.D1!.failures.some((x) => /model failure REPLAY_MISS/.test(x.reason)));
  });

  it('a stand-in recording can never be written to the live replay path', async () => {
    const { report, recorder } = await recordModelEval(provider, { provenance: 'standin', models: MODELS, prices: PRICES }, { suites: ['D2'], limit: 2 });
    assert.throws(() => saveRecording(recorder, LIVE_PATHS.replay, 'mock', report), /live replay path/);
  });

  it('volatile run-time values (UUIDs, timestamps, redaction numbering) do not change the replay key; any other change does', () => {
    const mk = (content: string) => ({ model: 'm', system: 's', messages: [{ role: 'user' as const, content }], temperature: 0, maxOutputTokens: 1, promptVersion: 'v', promptHash: 'h', inputHash: 'gateway-hash', schema: { name: 'AgentGoal', jsonSchema: {} } });
    const a = stableInputHash(mk('x {"id":"5c4175d2-[ID_1]-4e8c-a909-e409765956e4","at":"2026-12-09T10:15:15.101Z"}'));
    const b = stableInputHash(mk('x {"id":"3315d2b4-e2fa-[ID_2]-b4be-aec335c2148c","at":"2027-01-01T00:00:00.000Z"}'));
    assert.equal(a, b);
    assert.notEqual(a, stableInputHash(mk('y {"id":"3315d2b4-e2fa-[ID_2]-b4be-aec335c2148c","at":"2027-01-01T00:00:00.000Z"}')));
    assert.equal(stableInputHash(mk('revenue for company 1000')), 'gateway-hash', 'ordinary requests keep the gateway hash untouched');
  });

  it('the stand-in never receives a key: it was created keyless on loopback', () => {
    assert.ok(srv.requests.length > 0);
    for (const r of srv.requests) assert.equal(r.headers['authorization'], undefined);
  });
});

describe('live evaluation is opt-in and refuses without a person-made decision', () => {
  const approval = writeApprovalRecord();
  const base = (extra: Record<string, string> = {}): Record<string, string> => ({
    AI_LIVE_EVAL: '1', AI_RUNTIME_PROVIDER: 'openai', AI_RUNTIME_MODEL: 'standin-model', AI_RUNTIME_ENDPOINT: 'http://127.0.0.1:9/v1', AI_RUNTIME_API_KEY: 'sk-TESTKEY-NOT-REAL-0123456789',
    AI_PROVIDER_APPROVED: 'true', AI_APPROVAL_RECORD: approval, AI_PRICE_IN_PER_MTOK: '1', AI_PRICE_OUT_PER_MTOK: '2', AI_EVAL_MAX_COST_USD: '3', ...extra
  });
  const refuses = (env: Record<string, string | undefined>, re: RegExp) => assert.throws(() => assertLiveAllowed(env), (e: Error) => { assert.match(e.message, re); assert.ok(!e.message.includes('sk-TESTKEY'), 'the key never appears in the message'); return true; });

  it('refuses without AI_LIVE_EVAL=1', () => { const e = base(); delete (e as any).AI_LIVE_EVAL; refuses(e, /opt-in/); });
  it('refuses a mock configuration', () => refuses({ AI_LIVE_EVAL: '1' }, /live provider/));
  it('refuses an unapproved live provider (config gate)', () => refuses(base({ AI_PROVIDER_APPROVED: 'false' }), /approved/));
  it('refuses without a price (the USD cap could never fire)', () => refuses(base({ AI_PRICE_IN_PER_MTOK: '0', AI_PRICE_OUT_PER_MTOK: '0' }), /price/i));
  it('refuses without an explicit spend cap (no default is assumed)', () => { const e = base(); delete (e as any).AI_EVAL_MAX_COST_USD; refuses(e, /AI_EVAL_MAX_COST_USD/); });
  it('accepts a complete, approved, priced and capped configuration (no network call is made by the guard)', () => {
    const s = assertLiveAllowed(base());
    assert.deepEqual(s.models, { goal: 'standin-model', planner: 'standin-model' });
    assert.equal(s.maxCostUsd, 3);
    assert.equal(JSON.stringify(s).includes('sk-TESTKEY'), false, 'the setup object does not carry the key');
  });
});

describe('what is and is not model-driven (stated, not faked)', () => {
  it('D3, D4, D7, D9, D10 are declared not model-driven and D11 is declared absent (blocked on G2-14)', () => {
    for (const k of ['D3', 'D4', 'D7', 'D9', 'D10']) assert.match(NOT_MODEL_DRIVEN[k]!, /Not model-driven/);
    assert.match(NOT_MODEL_DRIVEN['D11']!, /D11 absent - blocked on G2-14/);
  });
  it('the D11 statement stays true: there is no D11 dataset in tests/eval/datasets (if one appears, update the docs and this test)', () => {
    const files = readdirSync(DATASETS);
    assert.equal(files.some((f) => /^d11/i.test(f)), false, `unexpected D11 dataset: ${files.join(', ')}`);
  });
  it('every report carries the not-model-driven statements and the live replay file is absent unless a real live run saved it', async () => {
    const gw = buildEvalGateway(provider, { models: MODELS });
    const r = await runModelEval(gw, { provenance: 'standin', models: MODELS }, { suites: ['D2'], limit: 1 });
    assert.deepEqual(Object.keys(r.notModelDriven).sort(), ['D10', 'D11', 'D3', 'D4', 'D7', 'D9']);
    assert.match(renderModelEvalMarkdown(r), /D11 absent - blocked on G2-14/);
    if (existsSync(LIVE_PATHS.replay)) assert.equal(loadReplayFile(LIVE_PATHS.replay).source, 'live', 'the live replay path may only ever hold a live recording');
  });
});
