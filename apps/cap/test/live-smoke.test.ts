/**
 * G2-16 S1: the live smoke script.
 *
 * STAND-IN, NOT A REAL MODEL. Every "live" call here goes to a local node:http server that imitates the OpenAI wire
 * format. These tests prove the gate, the wiring, the error classes and that nothing secret is printed. They do not
 * prove that any real model was reached, and no accuracy or cost figure here is a measurement.
 */
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { runLiveSmoke, formatSmoke } from '../scripts/live-smoke.ts';
import { loadConfig } from '../srv/lib/config/app-config.ts';
import { writeApprovalRecord } from './helpers/approval-record.ts';
import { startStandIn, hasHeader, headerStartsWith, type StandIn } from './helpers/standin-openai.ts';

const KEY = 'sk-TESTKEY-0123456789-NOT-REAL';
const ANSWER = 'OK-STANDIN-ANSWER-TEXT';
const open: StandIn[] = [];
const dirs: string[] = [];
afterEach(async () => { while (open.length) await open.pop()!.close(); while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); });
const server = async () => { const s = await startStandIn({ in: 20, out: 4 }); open.push(s); return s; };

const liveEnv = (endpoint: string, extra: Record<string, string> = {}): Record<string, string> => ({
  AI_RUNTIME_PROVIDER: 'openai', AI_RUNTIME_MODEL: 'standin-model', AI_RUNTIME_ENDPOINT: endpoint, AI_RUNTIME_API_KEY: KEY,
  AI_PROVIDER_APPROVED: 'true', AI_APPROVAL_RECORD: writeApprovalRecord(), AI_MAX_RETRIES: '0',
  AI_PRICE_IN_PER_MTOK: '1', AI_PRICE_OUT_PER_MTOK: '2', ...extra
});

describe('runLiveSmoke (against a local stand-in, not a real model)', () => {
  it('refuses a mock configuration and calls nothing', async () => {
    const r = await runLiveSmoke({ env: {} });
    assert.equal(r.status, 'FAIL');
    assert.equal(r.errorClass, 'NOT_LIVE');
    assert.match(r.message!, /Nothing was called/);
  });

  it('refuses a live configuration that is not approved (config check, and an injected config)', async () => {
    const srv = await server();
    const noFlag = await runLiveSmoke({ env: liveEnv(srv.endpoint, { AI_PROVIDER_APPROVED: 'false' }) });
    assert.equal(noFlag.status, 'FAIL');
    assert.equal(noFlag.errorClass, 'CONFIG');
    assert.match(noFlag.message!, /approved/);
    const cfg = loadConfig(liveEnv(srv.endpoint));
    const r = await runLiveSmoke({ cfg: { ...cfg, aiApproval: { ...cfg.aiApproval, complete: false } }, env: liveEnv(srv.endpoint) });
    assert.equal(r.errorClass, 'NOT_APPROVED');
    assert.equal(srv.requests.length, 0, 'no call was made');
  });

  it('succeeds against the stand-in and reports tokens, latency and an estimate; the stand-in saw the key as a Bearer header', async () => {
    const srv = await server(); srv.enqueue(ANSWER);
    const r = await runLiveSmoke({ env: liveEnv(srv.endpoint) });
    assert.equal(r.status, 'OK');
    assert.equal(r.mode, 'live');
    assert.equal(r.provider, 'openai-compatible');
    assert.equal(r.model, 'standin-model');
    assert.equal(r.inputTokens, 20);
    assert.equal(r.outputTokens, 4);
    assert.equal(r.answerNonEmpty, true);
    assert.equal(r.costEstimateUsd, (20 * 1 + 4 * 2) / 1_000_000);
    assert.ok(r.latencyMs >= 0);
    assert.equal(r.errorClass, undefined);
    assert.equal(headerStartsWith(srv.requests[0], 'authorization', 'Bearer '), true);
    assert.equal(srv.requests[0]!.body.messages.at(-1).content, 'Reply with the single word OK.', 'a harmless, non-financial prompt');
  });

  it('prints only the allowed fields: never the key, the prompt or the answer', async () => {
    const srv = await server(); srv.enqueue(ANSWER);
    const text = formatSmoke(await runLiveSmoke({ env: liveEnv(srv.endpoint) }));
    assert.match(text, /^status: OK$/m);
    for (const secret of [KEY, ANSWER, 'Reply with the single word', 'connectivity check']) assert.ok(!text.includes(secret), `output must not contain ${secret.slice(0, 12)}...`);
    assert.deepEqual(text.split('\n').map((l) => l.split(':')[0]), ['status', 'provider', 'model', 'mode', 'input_tokens', 'output_tokens', 'latency_ms', 'cost_estimate_usd', 'answer_non_empty']);
  });

  it('surfaces each error class distinctly and never echoes the key or provider bodies', async () => {
    const cases: Array<[{ status: number } | string, string]> = [
      [{ status: 401 }, 'AUTH'], [{ status: 429 }, 'RATE_LIMITED'], [{ status: 500 }, 'SERVER_ERROR'], [{ status: 400 }, 'BAD_REQUEST'], ['   ', 'EMPTY_ANSWER']
    ];
    for (const [answer, klass] of cases) {
      const srv = await server(); srv.enqueue(answer);
      const r = await runLiveSmoke({ env: liveEnv(srv.endpoint) });
      assert.equal(r.status, 'FAIL', klass);
      assert.equal(r.errorClass, klass);
      const text = formatSmoke(r);
      assert.match(text, new RegExp(`error_class: ${klass}`));
      assert.ok(!text.includes(KEY) && !text.includes('stand-in error body'));
    }
  });

  it('an unreachable endpoint is a FAIL with a class, not a crash', async () => {
    const srv = await server(); const ep = srv.endpoint; await srv.close(); open.pop();
    const r = await runLiveSmoke({ env: liveEnv(ep) });
    assert.equal(r.status, 'FAIL');
    assert.ok(r.errorClass);
    assert.ok(!formatSmoke(r).includes(KEY));
  });

  it('works keyless against a loopback self-hosted stand-in (mock/local tier) and sends no auth header', async () => {
    const srv = await server(); srv.enqueue(ANSWER);
    const env = liveEnv(srv.endpoint); delete (env as any).AI_RUNTIME_API_KEY;
    const r = await runLiveSmoke({ env });
    assert.equal(r.status, 'OK');
    assert.equal(hasHeader(srv.requests[0], 'authorization'), false);
  });
});

describe('live-smoke CLI (child process, stand-in server)', () => {
  const CLI = resolve(import.meta.dirname, '../scripts/live-smoke.ts');
  const cleanEnv = () => {
    const base: Record<string, string | undefined> = { ...process.env };
    for (const k of Object.keys(base)) if (k.startsWith('AI_') || k === 'APP_ENV_TIER' || k === 'NODE_ENV' || k.startsWith('SECRET_')) delete base[k];
    return base;
  };
  const run = (env: Record<string, string>) => spawnSync(process.execPath, [CLI], { env: { ...cleanEnv(), ...env }, encoding: 'utf8', timeout: 30_000 });

  it('exits 1 and explains when nothing live is configured', () => {
    const r = run({});
    assert.equal(r.status, 1);
    assert.match(r.stdout, /status: FAIL/);
    assert.match(r.stdout, /error_class: NOT_LIVE/);
  });

  it('exits 0 with only the allowed fields against the stand-in, and never prints the key', async () => {
    const srv = await server(); srv.enqueue(ANSWER);
    // asynchronous child, so this process keeps serving the stand-in while the child calls it
    const r = await new Promise<{ status: number | null; stdout: string; stderr: string }>((res) => {
      const p = spawn(process.execPath, [CLI], { env: { ...cleanEnv(), ...liveEnv(srv.endpoint) } });
      let stdout = '', stderr = '';
      p.stdout.on('data', (d) => { stdout += d; }); p.stderr.on('data', (d) => { stderr += d; });
      p.on('close', (status) => res({ status, stdout, stderr }));
    });
    assert.equal(r.status, 0, String(r.stderr));
    assert.match(String(r.stdout), /status: OK/);
    assert.match(String(r.stdout), /mode: live/);
    for (const secret of [KEY, ANSWER]) assert.ok(!String(r.stdout).includes(secret) && !String(r.stderr).includes(secret));
  });
});
