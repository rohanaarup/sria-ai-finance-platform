/**
 * G2-16 S1: provider configuration, the approval-record gate and key handling.
 *
 * What this proves: a live provider cannot start unless AI_PROVIDER_APPROVED=true AND the approval record is complete;
 * the shipped record is still UNSIGNED; the key is read from the secret source, never stored in the config object,
 * never echoed in errors; pilot/production refuse a key from plain env and an http endpoint; a loopback self-hosted
 * model needs no key in mock/local only.
 * What it does NOT prove: anything about a real provider. The wire test uses a local stand-in server, not a real model.
 */
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspect } from 'node:util';
import { ConfigError, loadConfig } from '../srv/lib/config/app-config.ts';
import { checkApprovalRecord, resolveApprovalPath, DEFAULT_APPROVAL_RECORD, REQUIRED_APPROVAL_FIELDS } from '../srv/lib/config/ai-approval.ts';
import { createProvider, createGateway } from '../srv/ai/gateway/index.ts';
import { writeApprovalRecord } from './helpers/approval-record.ts';
import { startStandIn, hasHeader, headerStartsWith } from './helpers/standin-openai.ts';

const KEY = 'sk-TESTKEY-0123456789-NOT-REAL';
const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'sria-aicfg-')); dirs.push(d); return d; };
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); });

const live = (extra: Record<string, string> = {}): Record<string, string> => ({
  AI_RUNTIME_PROVIDER: 'openai', AI_RUNTIME_MODEL: 'stand-in-model', AI_RUNTIME_ENDPOINT: 'https://stand-in.invalid/v1',
  AI_PRICE_IN_PER_MTOK: '1', AI_PRICE_OUT_PER_MTOK: '2', AI_RUNTIME_API_KEY: KEY, AI_PROVIDER_APPROVED: 'true', AI_APPROVAL_RECORD: writeApprovalRecord(), ...extra
});
const refusal = (env: Record<string, string>): string => {
  try { loadConfig(env); } catch (e) { assert.ok(e instanceof ConfigError); return (e as ConfigError).message; }
  assert.fail('expected the configuration to be refused');
};

describe('checkApprovalRecord', () => {
  it('the shipped record is still UNSIGNED and machine-checkable (people sign it, not code)', () => {
    const r = checkApprovalRecord(resolveApprovalPath(DEFAULT_APPROVAL_RECORD));
    assert.equal(r.complete, false);
    assert.equal(r.status, 'NOT_APPROVED');
    for (const f of REQUIRED_APPROVAL_FIELDS) assert.ok(r.problems.some((p) => p.includes(`"${f}"`)), `shipped record should flag ${f} as unfilled`);
  });

  it('a fully filled, APPROVED record is complete', () => {
    const r = checkApprovalRecord(writeApprovalRecord());
    assert.deepEqual(r.problems, []);
    assert.equal(r.status, 'APPROVED');
    assert.equal(r.complete, true);
  });

  it('a missing file is incomplete and never throws', () => {
    const r = checkApprovalRecord(join(tmp(), 'nope.md'));
    assert.equal(r.complete, false);
    assert.equal(r.status, 'UNKNOWN');
    assert.equal(r.problems.length, 1);
  });

  it('status NOT APPROVED is incomplete even when every field is filled', () => {
    const r = checkApprovalRecord(writeApprovalRecord({ approved: false }));
    assert.equal(r.complete, false);
    assert.equal(r.status, 'NOT_APPROVED');
  });

  it('a file with no status line is UNKNOWN and incomplete', () => {
    const p = join(tmp(), 'r.md');
    writeFileSync(p, '# no status here\n\n| Item | Value |\n|---|---|\n| Provider and model | x |\n');
    assert.equal(checkApprovalRecord(p).status, 'UNKNOWN');
    assert.equal(checkApprovalRecord(p).complete, false);
  });

  it('every required field matters: empty, placeholder or absent makes the APPROVED status not enough', () => {
    for (const field of REQUIRED_APPROVAL_FIELDS) {
      const empty = checkApprovalRecord(writeApprovalRecord({ override: { [field]: '' } }));
      assert.equal(empty.complete, false, `${field}: empty`);
      assert.ok(empty.problems.some((p) => p.includes(field)));
      const ph = checkApprovalRecord(writeApprovalRecord({ override: { [field]: '[to be filled in]' } }));
      assert.equal(ph.complete, false, `${field}: placeholder`);
      const gone = checkApprovalRecord(writeApprovalRecord({ omit: [field] }));
      assert.equal(gone.complete, false, `${field}: absent`);
      assert.ok(gone.problems.some((p) => p.includes(field) && /missing/.test(p)));
    }
  });

  it('a named approver is required in addition to the role', () => {
    const r = checkApprovalRecord(writeApprovalRecord({ override: { 'Approved by (name)': '[full name of the approver]' } }));
    assert.equal(r.complete, false);
    assert.ok(r.problems.some((p) => p.includes('Approved by (name)')));
  });

  it('"Data processing terms signed" must be yes', () => {
    assert.equal(checkApprovalRecord(writeApprovalRecord({ override: { 'Data processing terms signed': 'no' } })).complete, false);
    assert.equal(checkApprovalRecord(writeApprovalRecord({ override: { 'Data processing terms signed': 'Yes' } })).complete, true);
  });
});

describe('live provider gate in loadConfig', () => {
  it('mock and replay are unaffected by approval', () => {
    assert.equal(loadConfig({}).aiMode, 'mock');
    assert.equal(loadConfig({ AI_RUNTIME_PROVIDER: 'replay', AI_REPLAY_FILE: 'x.json' }).aiMode, 'replay');
    assert.equal(loadConfig({}).aiApproval.complete, false, 'the shipped record is unsigned');
  });

  it('a non-loopback live provider with no prices is refused (the USD cost caps would be inert)', () => {
    assert.match(refusal(live({ AI_PRICE_IN_PER_MTOK: '0', AI_PRICE_OUT_PER_MTOK: '0' })), /USD cost caps/);
    loadConfig(live({ AI_PRICE_IN_PER_MTOK: '0', AI_PRICE_OUT_PER_MTOK: '3' }));   // one price set is enough to meter cost
  });
  it('a live provider is refused without AI_PROVIDER_APPROVED=true', () => {
    assert.match(refusal(live({ AI_PROVIDER_APPROVED: 'false' })), /may not start until it is approved/);
  });

  it('a live provider is refused when the flag is true but the record is incomplete (unsigned default record)', () => {
    const e = live(); delete (e as any).AI_APPROVAL_RECORD;
    assert.match(refusal(e), /approval record is not complete/);
    assert.match(refusal(live({ AI_APPROVAL_RECORD: writeApprovalRecord({ approved: false }) })), /NOT APPROVED/);
    assert.match(refusal(live({ AI_APPROVAL_RECORD: join(tmp(), 'missing.md') })), /could not be read/);
  });

  it('a complete record plus the flag starts a live configuration and exposes the new settings', () => {
    const c = loadConfig(live());
    assert.equal(c.aiMode, 'live');
    assert.equal(c.aiApproved, true);
    assert.equal(c.aiApproval.complete, true);
    assert.equal(c.ai.toolCalling, false);
    assert.equal(c.ai.maxRepairs, 1);
    assert.equal(c.aiKeyAlias, 'AI_RUNTIME_API_KEY');
    assert.equal(c.aiKeyOptional, false);
  });

  it('AI_TOOL_CALLING and AI_MAX_REPAIRS are validated', () => {
    assert.equal(loadConfig({ AI_TOOL_CALLING: 'on' }).ai.toolCalling, true);
    assert.equal(loadConfig({ AI_MAX_REPAIRS: '0' }).ai.maxRepairs, 0);
    assert.equal(loadConfig({ AI_MAX_REPAIRS: '2' }).ai.maxRepairs, 2);
    assert.throws(() => loadConfig({ AI_MAX_REPAIRS: '3' }), ConfigError);
    assert.throws(() => loadConfig({ AI_TOOL_CALLING: 'yes' }), ConfigError);
  });

  it('the production tier refuses mock and replay AI providers', () => {
    assert.match(refusal({ NODE_ENV: 'production', APP_ENV_TIER: 'production', FINANCE_DATA_PROVIDER: 's4hana', FINANCE_S4HANA_DESTINATION_NAME: 'D' }), /cannot use the mock/);
    assert.match(refusal({ NODE_ENV: 'production', APP_ENV_TIER: 'production', FINANCE_DATA_PROVIDER: 's4hana', FINANCE_S4HANA_DESTINATION_NAME: 'D', AI_RUNTIME_PROVIDER: 'replay', AI_REPLAY_FILE: 'x.json' }), /cannot use the replay/);
  });
});

describe('provider key handling', () => {
  it('a missing key is refused with the alias, not a value', () => {
    const e = live(); delete (e as any).AI_RUNTIME_API_KEY;
    assert.match(refusal(e), /key is required[\s\S]*AI_RUNTIME_API_KEY/);
  });

  it('the key is never stored in the config object, its serialisation or its inspection', () => {
    const c = loadConfig(live());
    assert.ok(!JSON.stringify(c).includes(KEY));
    assert.ok(!inspect(c, { depth: 10 }).includes(KEY));
    assert.equal('aiApiKey' in c, false);
  });

  it('configuration errors never echo the key', () => {
    const msg = refusal(live({ AI_PROVIDER_APPROVED: 'false', AI_RUNTIME_ENDPOINT: 'http://stand-in.invalid/v1', APP_ENV_TIER: 'pilot', NODE_ENV: 'production' }));
    assert.ok(!msg.includes(KEY));
  });

  it('the key is read from a mounted file when SECRET_SOURCE=file, under a configurable alias', () => {
    const dir = tmp();
    writeFileSync(join(dir, 'ai-provider-key'), `${KEY}\n`);
    const env = live({ SECRET_SOURCE: 'file', SECRET_FILE_DIR: dir, AI_RUNTIME_API_KEY_ALIAS: 'ai-provider-key' });
    delete (env as any).AI_RUNTIME_API_KEY;
    const c = loadConfig(env);
    assert.equal(c.aiKeyAlias, 'ai-provider-key');
    assert.ok(!JSON.stringify(c).includes(KEY));
    // a file source that has no such file is refused
    assert.match(refusal({ ...env, AI_RUNTIME_API_KEY_ALIAS: 'absent-alias' }), /key is required/);
  });

  it('pilot/production refuse a key from plain env unless a recorded exception exists; a mounted file is accepted', () => {
    const pilot = { NODE_ENV: 'production', APP_ENV_TIER: 'pilot' };
    assert.match(refusal(live(pilot)), /cannot read platform credentials from environment variables/);
    assert.equal(loadConfig(live({ ...pilot, SECRET_ENV_EXCEPTION: 'true' })).aiMode, 'live');
    const dir = tmp();
    writeFileSync(join(dir, 'AI_RUNTIME_API_KEY'), KEY);
    const env = live({ ...pilot, SECRET_SOURCE: 'file', SECRET_FILE_DIR: dir }); delete (env as any).AI_RUNTIME_API_KEY;
    assert.equal(loadConfig(env).aiMode, 'live');
  });

  it('pilot/production require an https endpoint', () => {
    const e = live({ NODE_ENV: 'production', APP_ENV_TIER: 'pilot', SECRET_ENV_EXCEPTION: 'true', AI_RUNTIME_ENDPOINT: 'http://stand-in.invalid/v1' });
    assert.match(refusal(e), /requires an https AI_RUNTIME_ENDPOINT/);
  });

  it('a key is optional only for a loopback endpoint in the mock/local tiers', () => {
    const base = live(); delete (base as any).AI_RUNTIME_API_KEY;
    for (const host of ['localhost', '127.0.0.1', '[::1]']) {
      const c = loadConfig({ ...base, AI_RUNTIME_ENDPOINT: `http://${host}:11434/v1` });
      assert.equal(c.aiKeyOptional, true, host);
    }
    // not loopback: key required
    assert.match(refusal({ ...base, AI_RUNTIME_ENDPOINT: 'http://example.invalid:11434/v1' }), /key is required/);
    // loopback but pilot: key still required (and an http endpoint is refused too)
    const pilot = refusal({ ...base, AI_RUNTIME_ENDPOINT: 'http://localhost:11434/v1', NODE_ENV: 'production', APP_ENV_TIER: 'pilot' });
    assert.match(pilot, /key is required/);
    assert.match(pilot, /https/);
  });

  it('createProvider resolves the key lazily from the injected env and refuses when it is gone; approval is checked first', async () => {
    const srv = await startStandIn();
    try {
      const env = live({ AI_RUNTIME_ENDPOINT: srv.endpoint, APP_ENV_TIER: 'local' });
      const cfg = loadConfig(env);
      srv.enqueue('OK');
      const provider = createProvider(cfg, env);
      assert.equal(provider.mode, 'live');
      await provider.complete({ model: 'stand-in-model', system: 's', messages: [{ role: 'user', content: 'hi' }], temperature: 0, maxOutputTokens: 8, promptVersion: '1', promptHash: 'h', inputHash: 'i' }, new AbortController().signal);
      assert.equal(headerStartsWith(srv.requests.at(-1), 'authorization', 'Bearer '), true, 'the stand-in saw an auth header (value not printed)');
      // key removed from the environment (a non-loopback config, where the key is mandatory) -> clear AUTH error that names the alias, not a value
      const strict = { ...cfg, aiKeyOptional: false };
      const gone = { ...env }; delete (gone as any).AI_RUNTIME_API_KEY;
      assert.throws(() => createProvider(strict, gone), (e: any) => e.code === 'AUTH' && /AI_RUNTIME_API_KEY/.test(e.message) && !e.message.includes(KEY));
      // approval is checked before the key
      assert.throws(() => createProvider({ ...cfg, aiApproval: { ...cfg.aiApproval, complete: false } }, gone), (e: any) => e.code === 'NOT_APPROVED');
    } finally { await srv.close(); }
  });

  it('a loopback keyless self-hosted stand-in works end to end through the gateway and sends no auth header', async () => {
    const srv = await startStandIn();
    try {
      const env = live({ AI_RUNTIME_ENDPOINT: srv.endpoint }); delete (env as any).AI_RUNTIME_API_KEY;
      const cfg = loadConfig(env);
      assert.equal(cfg.aiKeyOptional, true);
      srv.enqueue('OK');
      const gw = createGateway(cfg, createProvider(cfg, env), false);
      const r = await gw.complete({ task: 'goal_understanding', system: 's', promptId: 'p', promptVersion: '1', promptHash: 'h', messages: [{ role: 'user', content: 'hello' }], context: { tenant: 't', userId: 'u' } });
      assert.equal(r.text, 'OK');
      assert.equal(hasHeader(srv.requests.at(-1), 'authorization'), false);
      assert.equal(r.usage.mode, 'live');
    } finally { await srv.close(); }
  });

  it('createGateway passes AI_MAX_REPAIRS into the gateway (0 = no repair attempt)', async () => {
    const srv = await startStandIn();
    try {
      const env = live({ AI_RUNTIME_ENDPOINT: srv.endpoint, AI_MAX_REPAIRS: '0' });
      const cfg = loadConfig(env);
      srv.enqueue('not json', '{"a":1}');
      const { z } = await import('zod');
      const gw = createGateway(cfg, createProvider(cfg, env), false);
      await assert.rejects(gw.complete({
        task: 'goal_understanding', system: 's', promptId: 'p', promptVersion: '1', promptHash: 'h', messages: [{ role: 'user', content: 'x' }],
        schema: { name: 'o', jsonSchema: { type: 'object' }, zod: z.object({ a: z.number() }) }, context: { tenant: 't', userId: 'u' }
      }), (e: any) => e.code === 'MALFORMED');
      assert.equal(srv.requests.length, 1, 'no repair call was made');
    } finally { await srv.close(); }
  });
});
