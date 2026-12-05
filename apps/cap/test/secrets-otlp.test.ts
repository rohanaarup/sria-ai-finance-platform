/**
 * G2-15: secret sources and the OTLP log exporter.
 *
 * What this proves: a file-mounted secret is read fresh on every use (rotation without restart), pilot and
 * production refuse environment secrets without a recorded exception, and the OTLP exporter delivers
 * redacted records to a real HTTP server on loopback, never blocks or throws on an outage, bounds its
 * queue, never retries without limit and never lets a token reach an error, status or log.
 * What it does NOT prove: any behaviour of a real collector or of BTP Cloud Logging (GAP-30).
 */
import { afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspect } from 'node:util';
import { ConfigError, loadConfig, resetConfig } from '../srv/lib/config/app-config.ts';
import { FileSecretSource, EnvSecretSource, createSecretSource, describeSecretSource } from '../srv/lib/secrets/index.ts';
import { ClientCredentialsTokenSource } from '../srv/lib/providers/fabric/token-source.ts';
import { OtlpHttpLogExporter, otlpLogsUrl, toLogRecord } from '../srv/lib/telemetry/otlp-exporter.ts';
import { StructuredLogger } from '../srv/lib/telemetry/structured-logger.ts';
import { resetTelemetryRuntime, getTelemetryRuntime } from '../srv/lib/telemetry/index.ts';

const TOKEN = 'tok-FAKE-0123456789abcdef';
const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'sria-secrets-')); dirs.push(d); return d; };
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); });

interface Hit { method: string; url: string; headers: http.IncomingHttpHeaders; body: any }
async function collector(handler?: (n: number, res: http.ServerResponse) => boolean | void) {
  const hits: Hit[] = [];
  const server = http.createServer((req, res) => {
    let raw = ''; req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      let body: unknown = raw; try { body = JSON.parse(raw); } catch { /* keep raw */ }
      hits.push({ method: req.method!, url: req.url!, headers: req.headers, body });
      if (handler?.(hits.length, res) === true) return; // handler answered (or deliberately did not)
      res.statusCode = 200; res.end('{}');
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as { port: number }).port;
  return { hits, endpoint: `http://127.0.0.1:${port}`, close: () => new Promise<void>((r) => { server.closeAllConnections?.(); server.close(() => r()); }) };
}

const rec = (over: Record<string, unknown> = {}) => ({ ts: new Date().toISOString(), level: 'info', component: 'test', event: 'e', ...over });

describe('FileSecretSource (managed-store mount)', () => {
  it('reads a secret, trims the trailing newline, and returns undefined for anything missing or unusable', () => {
    const d = tmp(); writeFileSync(join(d, 'fabric-main'), `${TOKEN}\n`); writeFileSync(join(d, 'empty'), ''); mkdirSync(join(d, 'adir'));
    const s = new FileSecretSource(d);
    assert.equal(s.get('fabric-main'), TOKEN);
    for (const ref of ['missing', 'empty', 'adir']) assert.equal(s.get(ref), undefined, ref);
  });
  it('refuses path traversal and malformed aliases', () => {
    const d = tmp(); const inner = join(d, 'inner'); mkdirSync(inner); writeFileSync(join(d, 'outside'), 'outside-secret'); writeFileSync(join(inner, 'ok'), 'v');
    const s = new FileSecretSource(inner);
    for (const ref of ['../outside', '..', '.', 'a/b', 'a\\b', '/etc/passwd', 'C:\\x', '', ' ', 'a\0b', '-x', '1x']) assert.equal(s.get(ref), undefined, JSON.stringify(ref));
    assert.equal(s.get('ok'), 'v');
  });
  it('refuses an implausibly large file (a misconfigured mount, not a secret)', () => {
    const d = tmp(); writeFileSync(join(d, 'big'), 'x'.repeat(20_000));
    assert.equal(new FileSecretSource(d).get('big'), undefined);
  });
  it('rotation needs no restart: the next read returns the new value', () => {
    const d = tmp(); const f = join(d, 'k'); writeFileSync(f, 'old-value');
    const s = new FileSecretSource(d);
    assert.equal(s.get('k'), 'old-value');
    writeFileSync(f, 'new-value');
    assert.equal(s.get('k'), 'new-value');
  });
  it('reveals nothing when serialised or inspected', () => {
    const s = new FileSecretSource(tmp());
    assert.equal(JSON.stringify(s), '"[file secret source]"'); assert.equal(inspect(s), '[file secret source]');
  });
  it('a token source built on it picks up a rotated secret at the next token request, with no failed request in between', async () => {
    const d = tmp(); const f = join(d, 'cred'); writeFileSync(f, 'secret-one');
    const seen: string[] = []; let now = 1_000_000;
    const fetchImpl = (async (_u: unknown, init: { body: URLSearchParams }) => {
      seen.push(init.body.get('client_secret')!);
      return new Response(JSON.stringify({ access_token: `t${seen.length}`, expires_in: 120 }), { status: 200 });
    }) as unknown as typeof fetch;
    const ts = new ClientCredentialsTokenSource({ tenantId: 'tid', clientId: 'cid', credentialRef: 'cred', scope: 's', secrets: new FileSecretSource(d), fetchImpl, now: () => now });
    assert.equal(await ts.getToken(), 't1');
    writeFileSync(f, 'secret-two');
    assert.equal(await ts.getToken(), 't1', 'cached token keeps working until it expires');
    now += 200_000;
    assert.equal(await ts.getToken(), 't2');
    assert.deepEqual(seen, ['secret-one', 'secret-two']);
  });
});

describe('secret source selection and tier rules', () => {
  const ENDPOINTS = JSON.stringify({ default: { host: 'abc123.datawarehouse.example.net', database: 'sria_gold', tenantId: 'contoso-tenant', clientId: '11111111-2222-3333-4444-555555555555' } });
  // a pilot that holds a lakehouse endpoint, so it needs a platform credential
  const base = { NODE_ENV: 'production', APP_ENV_TIER: 'pilot', FABRIC_ENDPOINTS: ENDPOINTS, FABRIC_ALLOWED_HOSTS: '*.datawarehouse.example.net' } as Record<string, string>;
  const problemsOf = (env: Record<string, string>): string => { try { loadConfig(env); return ''; } catch (e) { assert.ok(e instanceof ConfigError); return (e as Error).message; } };

  it('pilot and production refuse environment secrets unless an exception is recorded', () => {
    for (const tier of ['pilot', 'production']) assert.match(problemsOf({ ...base, APP_ENV_TIER: tier }), /cannot read platform credentials from environment variables/);
    assert.doesNotMatch(problemsOf({ ...base, SECRET_ENV_EXCEPTION: 'true' }), /environment variables/);
  });
  it('a file source needs a directory, and with one the rule is satisfied', () => {
    assert.match(problemsOf({ ...base, SECRET_SOURCE: 'file' }), /SECRET_FILE_DIR is required/);
    assert.doesNotMatch(problemsOf({ ...base, SECRET_SOURCE: 'file', SECRET_FILE_DIR: '/run/secrets' }), /environment variables|SECRET_FILE_DIR/);
  });
  it('a pilot that needs no platform credential (no lakehouse endpoint, no authenticated telemetry) is not affected', () => {
    assert.doesNotMatch(problemsOf({ NODE_ENV: 'production', APP_ENV_TIER: 'pilot' }), /environment variables/);
    assert.match(problemsOf({ NODE_ENV: 'production', APP_ENV_TIER: 'pilot', TELEMETRY_SINK: 'otlp_http', TELEMETRY_ENDPOINT: 'https://c.example.invalid', TELEMETRY_AUTH_REF: 'otlp-token' }), /environment variables/);
  });
  it('local and mock tiers keep working with environment secrets', () => {
    assert.doesNotMatch(problemsOf({ NODE_ENV: 'development' }), /environment variables/);
    const cfg = loadConfig({ NODE_ENV: 'development' });
    assert.equal(cfg.secrets.source, 'env');
    assert.ok(createSecretSource(cfg, { FABRIC_CRED__X: 'v' }) instanceof EnvSecretSource);
  });
  it('the factory returns a file source when configured and /health-style description never carries a path', () => {
    const cfg = loadConfig({ NODE_ENV: 'development', SECRET_SOURCE: 'file', SECRET_FILE_DIR: '/run/secrets/sria' });
    assert.ok(createSecretSource(cfg) instanceof FileSecretSource);
    const d = describeSecretSource(cfg);
    assert.deepEqual(d, { source: 'file', tierCompliant: true, exception: false });
    assert.ok(!JSON.stringify(d).includes('/run/secrets'));
  });
  it('the description reports a non-compliant or excepted environment source honestly', () => {
    assert.deepEqual(describeSecretSource({ tier: 'production', secrets: { source: 'env', envException: false } }), { source: 'env', tierCompliant: false, exception: false });
    assert.deepEqual(describeSecretSource({ tier: 'production', secrets: { source: 'env', envException: true } }), { source: 'env', tierCompliant: true, exception: true });
    assert.deepEqual(describeSecretSource({ tier: 'local', secrets: { source: 'env', envException: false } }), { source: 'env', tierCompliant: true, exception: false });
  });
  it('a telemetry endpoint may not carry credentials and must be https in pilot/production; an auth ref needs the otlp sink', () => {
    assert.match(problemsOf({ ...base, SECRET_ENV_EXCEPTION: 'true', TELEMETRY_SINK: 'otlp_http', TELEMETRY_ENDPOINT: 'https://u:p@collector.example.invalid' }), /must not contain credentials/);
    assert.match(problemsOf({ ...base, SECRET_ENV_EXCEPTION: 'true', TELEMETRY_SINK: 'otlp_http', TELEMETRY_ENDPOINT: 'http://collector.example.invalid' }), /requires an https TELEMETRY_ENDPOINT/);
    assert.match(problemsOf({ NODE_ENV: 'development', TELEMETRY_AUTH_REF: 'otlp-token' }), /only used with TELEMETRY_SINK=otlp_http/);
    assert.doesNotMatch(problemsOf({ NODE_ENV: 'development', TELEMETRY_SINK: 'otlp_http', TELEMETRY_ENDPOINT: 'http://127.0.0.1:4318', TELEMETRY_AUTH_REF: 'otlp-token' }), /TELEMETRY/);
  });
});

describe('OTLP endpoint rules', () => {
  it('appends /v1/logs once and drops any query or fragment', () => {
    assert.equal(otlpLogsUrl('https://c.example.invalid'), 'https://c.example.invalid/v1/logs');
    assert.equal(otlpLogsUrl('https://c.example.invalid/otel/'), 'https://c.example.invalid/otel/v1/logs');
    assert.equal(otlpLogsUrl('https://c.example.invalid/v1/logs'), 'https://c.example.invalid/v1/logs');
    assert.equal(otlpLogsUrl('https://c.example.invalid/x?key=1#f'), 'https://c.example.invalid/x/v1/logs');
  });
  it('accepts http only for a loopback collector and never accepts credentials in the URL', () => {
    assert.ok(otlpLogsUrl('http://127.0.0.1:4318').startsWith('http://127.0.0.1:4318/'));
    assert.ok(otlpLogsUrl('http://localhost:4318').startsWith('http://localhost'));
    for (const u of ['http://collector.example.invalid', 'https://u:p@c.example.invalid', 'ftp://c.example.invalid', 'javascript:alert(1)']) assert.throws(() => otlpLogsUrl(u), /./, u);
    assert.throws(() => new OtlpHttpLogExporter({ endpoint: 'http://collector.example.invalid' }));
  });
});

describe('record mapping', () => {
  it('maps severity, time, body and attributes', () => {
    const r = toLogRecord(rec({ level: 'error', event: 'boom', message: 'detail', runId: 'r1', statusCode: 500, durationMs: 12.5, attrs: { k: 'v', n: 3, b: true } })) as any;
    assert.equal(r.severityNumber, 17); assert.equal(r.severityText, 'ERROR'); assert.equal(r.body.stringValue, 'boom: detail');
    const a = Object.fromEntries(r.attributes.map((x: any) => [x.key, x.value]));
    assert.deepEqual(a['sria.runId'], { stringValue: 'r1' }); assert.deepEqual(a['sria.statusCode'], { intValue: '500' }); assert.deepEqual(a['sria.durationMs'], { doubleValue: 12.5 });
    assert.deepEqual(a['sria.attr.k'], { stringValue: 'v' }); assert.deepEqual(a['sria.attr.n'], { intValue: '3' }); assert.deepEqual(a['sria.attr.b'], { boolValue: true });
    assert.match(r.timeUnixNano, /^\d{19}$/);
  });
  it('an unknown level falls back to info and a bad timestamp does not throw', () => {
    const r = toLogRecord(rec({ level: 'weird', ts: 'not a date' })) as any;
    assert.equal(r.severityText, 'INFO'); assert.match(r.timeUnixNano, /^\d+$/);
  });
});

describe('OtlpHttpLogExporter against a real HTTP server on loopback', () => {
  it('delivers records as one OTLP/HTTP JSON request with the service resource', async () => {
    const c = await collector();
    const ex = new OtlpHttpLogExporter({ endpoint: c.endpoint, flushIntervalMs: 60_000 });
    for (let i = 0; i < 3; i++) ex.emit(rec({ event: `e${i}`, runId: 'run-1' }));
    await ex.flush();
    assert.equal(c.hits.length, 1);
    const h = c.hits[0];
    assert.equal(h.method, 'POST'); assert.equal(h.url, '/v1/logs'); assert.match(String(h.headers['content-type']), /application\/json/);
    assert.equal(h.headers.authorization, undefined);
    const rl = h.body.resourceLogs[0];
    assert.deepEqual(rl.resource.attributes.find((a: any) => a.key === 'service.name').value, { stringValue: 'sria-cap-backend' });
    assert.equal(rl.scopeLogs[0].logRecords.length, 3);
    assert.deepEqual(ex.stats(), { queued: 0, sent: 3, failed: 0, dropped: 0, lastSuccessAt: ex.stats().lastSuccessAt });
    await ex.close(); await c.close();
  });
  it('sends a bearer token read at flush time, so a rotated token is used without a restart', async () => {
    const c = await collector(); let tok = 'token-one';
    const ex = new OtlpHttpLogExporter({ endpoint: c.endpoint, authToken: () => tok, flushIntervalMs: 60_000 });
    ex.emit(rec()); await ex.flush(); tok = 'token-two'; ex.emit(rec()); await ex.flush();
    assert.deepEqual(c.hits.map((h) => h.headers.authorization), ['Bearer token-one', 'Bearer token-two']);
    await ex.close(); await c.close();
  });
  it('batches: a full batch is sent without waiting for the timer', async () => {
    const c = await collector();
    const ex = new OtlpHttpLogExporter({ endpoint: c.endpoint, batchSize: 4, flushIntervalMs: 60_000 });
    for (let i = 0; i < 8; i++) ex.emit(rec());
    await ex.flush();
    assert.equal(ex.stats().sent, 8);
    assert.ok(c.hits.every((h) => h.body.resourceLogs[0].scopeLogs[0].logRecords.length <= 4));
    await ex.close(); await c.close();
  });
  it('an outage never throws, is counted, uses a fixed message, and leaks neither host nor token', async () => {
    const c = await collector(); const endpoint = c.endpoint; await c.close();
    const ex = new OtlpHttpLogExporter({ endpoint, authToken: () => TOKEN, flushIntervalMs: 60_000, timeoutMs: 500 });
    ex.emit(rec()); ex.emit(rec());
    await assert.doesNotReject(ex.flush());
    const s = ex.stats();
    assert.equal(s.failed, 2); assert.equal(s.sent, 0); assert.equal(s.lastError, 'collector could not be reached');
    const dump = JSON.stringify(s) + inspect(ex) + JSON.stringify(ex);
    assert.ok(!dump.includes(TOKEN) && !dump.includes('127.0.0.1'), dump);
    await ex.close();
  });
  it('an HTTP error is counted and the batch is not retried', async () => {
    const c = await collector((_n, res) => { res.statusCode = 503; res.end('collector says: token=' + TOKEN); return true; });
    const ex = new OtlpHttpLogExporter({ endpoint: c.endpoint, authToken: () => TOKEN, flushIntervalMs: 60_000 });
    ex.emit(rec()); await ex.flush();
    assert.equal(c.hits.length, 1);
    const s = ex.stats();
    assert.equal(s.failed, 1); assert.equal(s.lastError, 'collector answered HTTP 503');
    assert.ok(!JSON.stringify(s).includes(TOKEN), 'the response body is never copied');
    await ex.close(); await c.close();
  });
  it('recovers after an outage: the next batch is delivered and the error clears', async () => {
    let fail = true;
    const c = await collector((_n, res) => { if (fail) { res.statusCode = 500; res.end(); return true; } });
    const ex = new OtlpHttpLogExporter({ endpoint: c.endpoint, flushIntervalMs: 60_000 });
    ex.emit(rec()); await ex.flush(); assert.equal(ex.stats().failed, 1);
    fail = false; ex.emit(rec()); await ex.flush();
    const s = ex.stats(); assert.equal(s.sent, 1); assert.equal(s.lastError, undefined);
    await ex.close(); await c.close();
  });
  it('a collector that never answers is cut off by the timeout', async () => {
    const c = await collector(() => true); // never answers
    const ex = new OtlpHttpLogExporter({ endpoint: c.endpoint, timeoutMs: 80, flushIntervalMs: 60_000 });
    ex.emit(rec()); const t0 = Date.now(); await ex.flush();
    assert.ok(Date.now() - t0 < 3000);
    assert.equal(ex.stats().lastError, 'collector did not answer in time');
    await ex.close(); await c.close();
  });
  it('the queue is bounded: the oldest records are dropped and counted', async () => {
    const ex = new OtlpHttpLogExporter({ endpoint: 'http://127.0.0.1:9', maxQueue: 5, batchSize: 1000, flushIntervalMs: 60_000 });
    for (let i = 0; i < 20; i++) ex.emit(rec({ event: `e${i}` }));
    const s = ex.stats(); assert.equal(s.queued, 5); assert.equal(s.dropped, 15);
    await ex.close();
  });
  it('emit after close is ignored and never throws, even for hostile records', async () => {
    const ex = new OtlpHttpLogExporter({ endpoint: 'http://127.0.0.1:9', flushIntervalMs: 60_000 });
    await ex.close();
    assert.doesNotThrow(() => ex.emit(rec()));
    const ex2 = new OtlpHttpLogExporter({ endpoint: 'http://127.0.0.1:9', flushIntervalMs: 60_000 });
    const hostile = {} as Record<string, unknown>; Object.defineProperty(hostile, 'level', { get() { throw new Error('boom'); }, enumerable: true });
    assert.doesNotThrow(() => ex2.emit(hostile));
    assert.equal(ex2.stats().dropped, 1);
    await ex2.close();
  });
});

describe('end to end: the logger redacts before anything leaves the process', () => {
  it('bearer tokens, e-mail addresses and money amounts never reach the collector', async () => {
    const c = await collector();
    const ex = new OtlpHttpLogExporter({ endpoint: c.endpoint, flushIntervalMs: 60_000 });
    const logger = new StructuredLogger({ sink: 'otlp_http', onExternalEmit: (p) => ex.emit(p) });
    logger.info('t', 'event', { message: 'Bearer abc.def.ghi sent to someone@example.invalid for $1,234.56', attrs: { password: 'hunter2', note: 'revenue was $9,999.00' } });
    await ex.flush();
    const text = JSON.stringify(c.hits[0].body);
    for (const bad of ['abc.def.ghi', 'someone@example.invalid', '1,234.56', 'hunter2', '9,999.00']) assert.ok(!text.includes(bad), bad);
    assert.ok(text.includes('[REDACTED]') && text.includes('[EMAIL]') && text.includes('[AMOUNT]'));
    await ex.close(); await c.close();
  });
});

describe('TelemetryRuntime wiring from configuration', () => {
  const saved: Record<string, string | undefined> = {};
  const set = (k: string, v: string | undefined) => { if (!(k in saved)) saved[k] = process.env[k]; if (v === undefined) delete process.env[k]; else process.env[k] = v; };
  afterEach(() => { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } resetConfig(); resetTelemetryRuntime(); });
  before(() => { resetConfig(); });

  it('with the otlp_http sink configured, runtime logs reach the collector with the secret-source token', async () => {
    const c = await collector(); const d = tmp(); writeFileSync(join(d, 'otlp-token'), `${TOKEN}\n`);
    set('TELEMETRY_SINK', 'otlp_http'); set('TELEMETRY_ENDPOINT', c.endpoint); set('TELEMETRY_AUTH_REF', 'otlp-token');
    set('SECRET_SOURCE', 'file'); set('SECRET_FILE_DIR', d);
    resetConfig(); resetTelemetryRuntime();
    const rt = getTelemetryRuntime();
    assert.equal(rt.exportStatus().exporting, true);
    rt.logger.info('wiring', 'hello', { runId: 'run-9' });
    await rt.flushExport();
    assert.equal(c.hits.length, 1);
    assert.equal(c.hits[0].headers.authorization, `Bearer ${TOKEN}`);
    assert.ok(JSON.stringify(c.hits[0].body).includes('run-9'));
    const st = rt.exportStatus(); assert.equal(st.stats?.sent, 1);
    assert.ok(!JSON.stringify(st).includes(TOKEN) && !JSON.stringify(st).includes('127.0.0.1'));
    await c.close();
  });
  it('with the default memory sink nothing is exported', () => {
    set('TELEMETRY_SINK', undefined); set('TELEMETRY_ENDPOINT', undefined);
    resetConfig(); resetTelemetryRuntime();
    assert.equal(getTelemetryRuntime().exportStatus().exporting, false);
  });
});
