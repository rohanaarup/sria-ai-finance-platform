/**
 * Token source and TDS transport (G2-12), tested with a FAKE identity endpoint and a FAKE SQL driver.
 * What these prove: secrets stay out of every object, error and request except the one token call; the
 * egress allowlist is enforced before anything touches the network; driver errors are classified without
 * copying their text; only a single SELECT is ever sent. What they cannot prove: behaviour of the real
 * `tedious` driver or of Microsoft Entra: that is verified live (PENDING until a tenant is connected).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { inspect } from 'node:util';
import { ClientCredentialsTokenSource, EnvSecretSource, LOGIN_HOST } from '../srv/lib/providers/fabric/token-source.ts';
import { TdsTransport } from '../srv/lib/providers/fabric/sql-transport.ts';
import type { TdsDriver } from '../srv/lib/providers/fabric/sql-transport.ts';
import { classifyDriverError, SqlTransportError, toAdapterError } from '../srv/lib/providers/fabric/errors.ts';
import { AdapterError } from '../srv/lib/providers/adapter-contract.ts';
import { buildStatement } from '../srv/dataproduct/platform/query-builder.ts';

const SECRET = 'sup3r-s3cret-client-value-9f2c';
const PLAN = { template: 'journal_lines', tenantId: 'TENANT_A', entities: ['1000'], fiscalYear: 2026, periodFrom: '01', periodTo: '12', limit: 11, offset: 0 };
const STMT = buildStatement(PLAN, { dialect: 'tsql', view: 'gold.fin_journal_line' });

/* ------------------------------------------------------------------------------------------ token source */
interface FetchCall { url: string; body: string; method?: string }
function fakeFetch(responses: Array<{ status: number; json?: unknown; text?: string; throws?: boolean }>) {
  const calls: FetchCall[] = []; let i = 0;
  const impl = (async (url: string | URL, init?: RequestInit) => {
    calls.push({ url: String(url), body: String(init?.body ?? ''), method: init?.method });
    const r = responses[Math.min(i++, responses.length - 1)]!;
    if (r.throws) throw new Error(`getaddrinfo ENOTFOUND ${LOGIN_HOST} client_secret=${SECRET}`);
    return new Response(r.text ?? JSON.stringify(r.json ?? {}), { status: r.status });
  }) as typeof fetch;
  return { impl, calls };
}
const secrets = (v: string | undefined = SECRET) => ({ get: () => v });
function source(f: ReturnType<typeof fakeFetch>, o: Partial<ConstructorParameters<typeof ClientCredentialsTokenSource>[0]> = {}) {
  return new ClientCredentialsTokenSource({ tenantId: 'contoso-tenant', clientId: 'client-1', credentialRef: 'fabric-main', scope: 'https://database.windows.net/.default', secrets: secrets(), fetchImpl: f.impl, ...o });
}
const OK = { status: 200, json: { access_token: 'tok-AAA', expires_in: 3600 } };

describe('token source (OAuth client credentials)', () => {
  it('asks only the fixed login host, posts the grant once, and caches the token until shortly before expiry', async () => {
    const f = fakeFetch([OK, { status: 200, json: { access_token: 'tok-BBB', expires_in: 3600 } }]);
    let clock = 0; const s = source(f, { now: () => clock });
    assert.equal(await s.getToken(), 'tok-AAA');
    assert.equal(await s.getToken(), 'tok-AAA', 'served from the cache');
    assert.equal(f.calls.length, 1);
    assert.ok(f.calls[0]!.url.startsWith(`https://${LOGIN_HOST}/contoso-tenant/oauth2/v2.0/token`));
    assert.equal(f.calls[0]!.method, 'POST');
    assert.match(f.calls[0]!.body, /grant_type=client_credentials/); assert.match(f.calls[0]!.body, /client_id=client-1/);
    assert.match(f.calls[0]!.body, new RegExp(`scope=${encodeURIComponent('https://database.windows.net/.default')}`));
    clock += (3600 - 60) * 1000 + 1;
    assert.equal(await s.getToken(), 'tok-BBB', 'refreshed after expiry minus skew');
    assert.equal(f.calls.length, 2);
  });
  it('concurrent callers share one token request', async () => {
    const f = fakeFetch([OK]); const s = source(f);
    const got = await Promise.all([s.getToken(), s.getToken(), s.getToken()]);
    assert.deepEqual(got, ['tok-AAA', 'tok-AAA', 'tok-AAA']); assert.equal(f.calls.length, 1);
  });
  it('the secret is sent only in the token request body: never in the URL, and never kept on the object', async () => {
    const f = fakeFetch([OK]); const s = source(f);
    await s.getToken();
    assert.ok(!f.calls[0]!.url.includes(SECRET));
    assert.ok(f.calls[0]!.body.includes(encodeURIComponent(SECRET)) || f.calls[0]!.body.includes(SECRET));
    for (const view of [JSON.stringify(s), inspect(s, { depth: 5 }), JSON.stringify({ s }), String(Object.keys(s))]) assert.ok(!view.includes(SECRET) && !view.includes('tok-AAA'), 'secret or token visible');
    assert.equal(JSON.stringify(s), '"[token source]"');
  });
  it('identity-provider rejections are typed and never echo the response body or the secret', async () => {
    for (const status of [400, 401, 403]) {
      const f = fakeFetch([{ status, text: `{"error":"invalid_client","error_description":"AADSTS7000215: Invalid client secret provided. ${SECRET}"}` }]);
      let err: unknown; try { await source(f).getToken(); } catch (e) { err = e; }
      assert.ok(err instanceof AdapterError && err.code === 'AUTH', String(status));
      assert.ok(!(err as Error).message.includes('AADSTS') && !(err as Error).message.includes(SECRET));
    }
  });
  it('maps throttling, outages and network failures to typed, retryable errors without copying text', async () => {
    const cases: Array<[Parameters<typeof fakeFetch>[0], string]> = [[[{ status: 429 }], 'THROTTLED'], [[{ status: 503 }], 'UNAVAILABLE'], [[{ status: 500 }], 'UNAVAILABLE'], [[{ status: 200, throws: true }], 'UNAVAILABLE'], [[{ status: 302 }], 'SOURCE_ERROR']];
    for (const [responses, code] of cases) {
      let err: unknown; try { await source(fakeFetch(responses)).getToken(); } catch (e) { err = e; }
      assert.ok(err instanceof AdapterError && err.code === code, code);
      assert.ok(!(err as Error).message.includes(SECRET) && !/ENOTFOUND|client_secret/.test((err as Error).message));
    }
  });
  it('rejects an unreadable or token-less success response', async () => {
    for (const r of [{ status: 200, text: 'not json' }, { status: 200, json: { expires_in: 10 } }, { status: 200, json: { access_token: '' } }]) {
      await assert.rejects(source(fakeFetch([r])).getToken(), (e: unknown) => e instanceof AdapterError && e.code === 'MALFORMED');
    }
  });
  it('a missing credential is an AUTH error naming only the alias, and nothing is sent', async () => {
    const f = fakeFetch([OK]);
    await assert.rejects(source(f, { secrets: { get: () => undefined } }).getToken(), (e: unknown) => e instanceof AdapterError && e.code === 'AUTH' && /fabric-main/.test(e.message));
    assert.equal(f.calls.length, 0);
  });
  it('honours cancellation and a hard timeout', async () => {
    const hang = (async (_u: string | URL, init?: RequestInit) => new Promise<Response>((_res, rej) => init!.signal!.addEventListener('abort', () => rej(new Error('aborted')), { once: true }))) as typeof fetch;
    const ac = new AbortController(); setTimeout(() => ac.abort(), 5);
    await assert.rejects(new ClientCredentialsTokenSource({ tenantId: 't', clientId: 'c', credentialRef: 'r', scope: 'https://x/.default', secrets: secrets(), fetchImpl: hang }).getToken(ac.signal), (e: unknown) => e instanceof AdapterError && e.code === 'ABORTED');
    await assert.rejects(new ClientCredentialsTokenSource({ tenantId: 't', clientId: 'c', credentialRef: 'r', scope: 'https://x/.default', secrets: secrets(), fetchImpl: hang, timeoutMs: 10 }).getToken(), (e: unknown) => e instanceof AdapterError && e.code === 'TIMEOUT');
  });
  it('EnvSecretSource reads FABRIC_CRED__<ALIAS> and reveals nothing when inspected', () => {
    assert.equal(EnvSecretSource.variableName('fabric-main.v2'), 'FABRIC_CRED__FABRIC_MAIN_V2');
    const env = new EnvSecretSource({ FABRIC_CRED__FABRIC_MAIN: SECRET, FABRIC_CRED__EMPTY: '' });
    assert.equal(env.get('fabric-main'), SECRET); assert.equal(env.get('empty'), undefined); assert.equal(env.get('absent'), undefined);
    assert.ok(!JSON.stringify(env).includes(SECRET) && !inspect(env).includes(SECRET));
  });
});

/* ------------------------------------------------------------------------------------------ fake driver */
type Cols = Array<{ metadata: { colName: string }; value: unknown }>;
function fakeDriver(script: { connectError?: unknown; requestError?: unknown; rows?: Cols[] } = {}) {
  const log = { configs: [] as Array<Record<string, any>>, requests: [] as any[], closed: 0, cancelled: 0 };
  class Request {
    sql: string; cb: (e?: unknown) => void; params: Array<{ name: string; type: unknown; value: unknown }> = []; handlers: Record<string, (c: Cols) => void> = {};
    constructor(sql: string, cb: (e?: unknown) => void) { this.sql = sql; this.cb = cb; }
    addParameter(name: string, type: unknown, value: unknown) { this.params.push({ name, type, value }); }
    on(ev: string, h: (c: Cols) => void) { this.handlers[ev] = h; }
  }
  class Connection {
    handlers: Record<string, (e?: unknown) => void> = {};
    constructor(cfg: Record<string, unknown>) { log.configs.push(cfg); }
    on(ev: string, h: (e?: unknown) => void) { this.handlers[ev] = h; }
    connect() { queueMicrotask(() => this.handlers['connect']?.(script.connectError)); }
    execSql(req: Request) { log.requests.push(req); queueMicrotask(() => { for (const r of script.rows ?? []) req.handlers['row']?.(r); req.cb(script.requestError); }); }
    close() { log.closed++; }
    cancel() { log.cancelled++; }
  }
  return { driver: { Connection, Request, TYPES: { Int: 'INT', NVarChar: 'NVARCHAR' } } as unknown as TdsDriver, log };
}
const tokenSource = (calls?: { n: number }) => ({ getToken: async () => { if (calls) calls.n++; return 'tok-XYZ'; }, toJSON: () => '[ts]' });
function tds(driver: TdsDriver | (() => Promise<TdsDriver>), o: Partial<ConstructorParameters<typeof TdsTransport>[0]> = {}, calls?: { n: number }) {
  return new TdsTransport({ label: 'gold-main', host: 'abc123.datawarehouse.example.net', database: 'sria_gold', tokenSource: tokenSource(calls), allowedHosts: ['*.datawarehouse.example.net'],
    loadDriver: typeof driver === 'function' ? driver : async () => driver, ...o });
}
const rowCols = (o: Record<string, unknown>): Cols => Object.entries(o).map(([colName, value]) => ({ metadata: { colName }, value }));

describe('TDS transport (fake driver)', () => {
  it('connects with an access token over TLS, binds typed parameters, and returns rows as objects', async () => {
    const { driver, log } = fakeDriver({ rows: [rowCols({ record_id: 'R1', amount: 12.5 }), rowCols({ record_id: 'R2', amount: 7 })] });
    const rows = await tds(driver).query(STMT, { timeoutMs: 5000 });
    assert.deepEqual(rows, [{ record_id: 'R1', amount: 12.5 }, { record_id: 'R2', amount: 7 }]);
    const cfg = log.configs[0]!;
    assert.equal(cfg['server'], 'abc123.datawarehouse.example.net');
    assert.deepEqual(cfg['authentication'], { type: 'azure-active-directory-access-token', options: { token: 'tok-XYZ' } });
    assert.equal(cfg['options'].encrypt, true); assert.equal(cfg['options'].database, 'sria_gold'); assert.equal(cfg['options'].port, 1433);
    const req = log.requests[0]!;
    assert.equal(req.sql, STMT.text);
    assert.deepEqual(req.params.map((p: any) => [p.name, p.type, p.value]), STMT.params.map((p) => [p.name, p.type === 'int' ? 'INT' : 'NVARCHAR', p.value]));
    assert.equal(log.closed, 1, 'the connection is always closed');
  });
  it('refuses a host outside the egress allowlist BEFORE loading the driver or asking for a token', async () => {
    const calls = { n: 0 }; let loaded = 0;
    const t = tds(async () => { loaded++; return fakeDriver().driver; }, { host: 'evil.attacker.example', allowedHosts: ['*.datawarehouse.example.net'] }, calls);
    await assert.rejects(t.query(STMT, { timeoutMs: 1000 }), (e: unknown) => e instanceof AdapterError && e.code === 'BAD_QUERY' && /allowlist/.test(e.message));
    assert.equal(loaded, 0); assert.equal(calls.n, 0);
    for (const allowed of [[], ['datawarehouse.example.net'], ['*.example.org']]) {
      await assert.rejects(tds(fakeDriver().driver, { allowedHosts: allowed }).query(STMT, { timeoutMs: 1000 }), (e: unknown) => e instanceof AdapterError && e.code === 'BAD_QUERY', JSON.stringify(allowed));
    }
  });
  it('sends only a single read-only SELECT, whatever it is handed', async () => {
    const { driver, log } = fakeDriver();
    for (const text of ['DELETE FROM gold.fin_journal_line', 'SELECT 1; DROP TABLE x', 'SELECT 1 -- x', 'SELECT 1 /* x */', 'EXEC sp_who']) {
      await assert.rejects(tds(driver).query({ ...STMT, text }, { timeoutMs: 1000 }), (e: unknown) => e instanceof AdapterError && e.code === 'BAD_QUERY', text);
    }
    assert.equal(log.requests.length, 0); assert.equal(log.configs.length, 0);
  });
  it('a missing driver is a typed NOT_FOUND (not retried) with an actionable message', async () => {
    const t = tds(async () => { throw new SqlTransportError('NOT_FOUND', 'The SQL driver is not installed.'); });
    let err: unknown; try { await t.query(STMT, { timeoutMs: 1000 }); } catch (e) { err = e; }
    assert.ok(err instanceof SqlTransportError && err.kind === 'NOT_FOUND');
    const a = toAdapterError(err);
    assert.equal(a.code, 'NOT_FOUND'); assert.match(a.message, /driver is not installed/);
  });
  it('the real driver loader reports a missing optional driver as NOT_FOUND instead of crashing', async () => {
    // the default loader imports "tedious"; it is an optional dependency that is not installed until the live step
    const t = new TdsTransport({ label: 'x', host: 'a.datawarehouse.example.net', database: 'd', tokenSource: tokenSource(), allowedHosts: ['*.datawarehouse.example.net'] });
    try { await t.query(STMT, { timeoutMs: 1000 }); } catch (e) { assert.ok(e instanceof SqlTransportError && e.kind === 'NOT_FOUND', String(e)); return; }
    // if the driver happens to be installed here, a real connection attempt would have been made to a non-existent host and failed differently
    assert.fail('expected a NOT_FOUND error because the driver is optional and not installed in CI');
  });
  it('classifies driver errors without copying their text, and always closes the connection', async () => {
    const leakyText = `Login failed for user 'svc-app' on server secret-host. password=${SECRET}`;
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ code: 'ELOGIN', message: leakyText }, 'AUTH'], [{ number: 18456, message: leakyText }, 'AUTH'], [{ number: 229, message: leakyText }, 'AUTH'],
      [{ number: 40501, message: leakyText }, 'THROTTLED'], [{ number: 40613, message: leakyText }, 'UNAVAILABLE'], [{ code: 'ECONNRESET', message: leakyText }, 'UNAVAILABLE'],
      [{ code: 'ETIMEOUT', message: leakyText }, 'TIMEOUT'], [{ number: 208, message: leakyText }, 'NOT_FOUND'], [{ number: 207, message: leakyText }, 'BAD_QUERY'],
      [{ number: 99999, message: leakyText }, 'SOURCE_ERROR']
    ];
    for (const [driverErr, kind] of cases) {
      const { driver, log } = fakeDriver({ requestError: driverErr });
      let err: unknown; try { await tds(driver).query(STMT, { timeoutMs: 1000 }); } catch (e) { err = e; }
      assert.ok(err instanceof SqlTransportError && err.kind === kind, `${JSON.stringify(driverErr.code ?? driverErr.number)} → ${kind}`);
      const adapterErr = toAdapterError(err);
      assert.ok(!adapterErr.message.includes(SECRET) && !adapterErr.message.includes('svc-app') && !adapterErr.message.includes('secret-host'));
      assert.equal(log.closed, 1);
    }
    const connectFail = fakeDriver({ connectError: { code: 'ELOGIN', message: leakyText } });
    await assert.rejects(tds(connectFail.driver).query(STMT, { timeoutMs: 1000 }), (e: unknown) => e instanceof SqlTransportError && e.kind === 'AUTH');
    assert.equal(connectFail.log.closed, 1);
  });
  it('cancels the request when aborted and closes the connection', async () => {
    const hang = fakeDriver(); (hang.driver.Connection.prototype as any).execSql = function () { /* never completes */ };
    const ac = new AbortController(); setTimeout(() => ac.abort(), 5);
    await assert.rejects(tds(hang.driver).query(STMT, { timeoutMs: 1000, signal: ac.signal }), (e: unknown) => e instanceof AdapterError && e.code === 'ABORTED');
    assert.equal(hang.log.cancelled, 1); assert.equal(hang.log.closed, 1);
    await assert.rejects(tds(fakeDriver().driver).query(STMT, { timeoutMs: 1000, signal: AbortSignal.abort() }), (e: unknown) => e instanceof AdapterError && e.code === 'ABORTED');
  });
  it('describes itself by alias only and serialises to nothing', () => {
    const t = tds(fakeDriver().driver);
    assert.equal(t.describe(), 'endpoint gold-main'); assert.ok(!t.describe().includes('datawarehouse'));
    assert.equal(JSON.stringify(t), '"[tds transport]"');
  });
});

describe('driver error classification (candidate numbers, refined from live evidence)', () => {
  it('unknown errors are SOURCE_ERROR (bounded retry), and no message ever contains driver text', () => {
    const e = classifyDriverError({ number: 123456, message: 'x'.repeat(10) + SECRET });
    assert.equal(e.kind, 'SOURCE_ERROR'); assert.ok(!e.message.includes(SECRET));
    assert.equal(classifyDriverError(undefined).kind, 'SOURCE_ERROR');
    assert.equal(classifyDriverError('boom').kind, 'SOURCE_ERROR');
  });
});
