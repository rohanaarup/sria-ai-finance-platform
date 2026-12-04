/**
 * Platform connectivity over HTTP (G2-12): the real CAP server, an in-memory database holding real
 * registry rows (DataSourceReferences + the G2-12 columns), the Fabric adapter and the LAKEHOUSE SIMULATOR.
 * Proves: /health reports the platforms honestly and without secrets; two tenants reading the same company
 * code through the API see only their own lakehouse rows; currency-less postings are not shown as dollars;
 * the admin API exposes references only, tenant-filtered. SIMULATED: nothing here touches a real Fabric tenant.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import cds from '@sap/cds';
import { SYNTHETIC_FINANCE_RECORDS_V2 } from '@sria/contracts';
import { ensureAccessLoaded } from '../srv/dataproduct/access.ts';
import { setFabricTransportFactory, setFabricAuditSink, resetFabricAdapterCache } from '../srv/lib/providers/fabric/index.ts';
import type { PlatformAuditEvent } from '../srv/lib/providers/fabric/index.ts';
import { LakehouseSimulator, goldRowsFromRecords } from './helpers/lakehouse-simulator.ts';

const here = dirname(fileURLToPath(import.meta.url));
// An in-memory database exists once per connection: pin the pool to one long-lived connection so every request sees the deployed schema and the rows inserted below.
(cds.env.requires as any).db = { kind: 'sqlite', impl: '@cap-js/sqlite', credentials: { url: ':memory:' }, pool: { min: 1, max: 1, idleTimeoutMillis: 3_600_000, evictionRunIntervalMillis: 0 } };
const test = cds.test(resolve(here, '..'));
const axios = test.axios as any;
axios.defaults.validateStatus = () => true;
const as = (u: string) => ({ auth: { username: u, password: 'dev' } });
const metrics = (u: string, companyCode: string, headers: Record<string, string> = {}) => axios.post('/api/finance/GetFinanceMetrics', { companyCode, fiscalYear: 2026 }, { ...as(u), headers });
const revenue = (data: any) => data.metrics.filter((m: any) => m.metricId === 'total_revenue');

const SENTINEL = 'sup3r-s3cret-sentinel-8812';
const WS_A = '11111111-1111-4111-8111-111111111111', WS_B = '22222222-2222-4222-8222-222222222222';
const seen: string[] = [];
const audits: PlatformAuditEvent[] = [];
let sim: LakehouseSimulator;
const saved = process.env['FABRIC_CRED__FABRIC_SP_MAIN'];

before(async () => {
  await test; // cds.test is awaitable: resolves when the server is listening and the database is deployed
  process.env['FABRIC_CRED__FABRIC_SP_MAIN'] = SENTINEL;
  sim = new LakehouseSimulator({ rows: [
    ...goldRowsFromRecords(SYNTHETIC_FINANCE_RECORDS_V2, 'TENANT_A'),
    ...goldRowsFromRecords(SYNTHETIC_FINANCE_RECORDS_V2.map((r) => ({ ...r, amount: r.amount * 10 })), 'TENANT_B')
  ] });
  setFabricTransportFactory(() => sim);
  setFabricAuditSink((e) => { audits.push(e); });
  // one transaction = one connection (an in-memory database is per connection)
  await (cds.db as any).tx(async (tx: any) => {
    await tx.run(INSERT.into('sria.finance.Organizations').entries([{ ID: 'TENANT_A', code: 'A', name: 'Org A' }, { ID: 'TENANT_B', code: 'B', name: 'Org B' }]));
    await tx.run(INSERT.into('sria.finance.Workspaces').entries([{ ID: WS_A, organization_ID: 'TENANT_A', code: 'WA', name: 'Workspace A' }, { ID: WS_B, organization_ID: 'TENANT_B', code: 'WB', name: 'Workspace B' }]));
    await tx.run(INSERT.into('sria.finance.DataSourceReferences').entries([
      { workspace_ID: WS_A, alias: 'fabric-main-a', sourceType: 'fabric', endpointRef: 'gold-main', credentialRef: 'fabric-sp-main', capabilities: '{}', ownerRole: 'FinanceOwner', dataClassification: 'SYNTHETIC', status: 'ACTIVE', verified: false },
      { workspace_ID: WS_B, alias: 'fabric-main-b', sourceType: 'fabric', endpointRef: 'gold-main', credentialRef: 'fabric-sp-main', capabilities: '{}', ownerRole: 'FinanceOwner', dataClassification: 'SYNTHETIC', status: 'ACTIVE', verified: false }
    ]));
  });
  resetFabricAdapterCache();
  await ensureAccessLoaded();
});
after(() => {
  if (saved === undefined) delete process.env['FABRIC_CRED__FABRIC_SP_MAIN']; else process.env['FABRIC_CRED__FABRIC_SP_MAIN'] = saved;
  setFabricTransportFactory(null); setFabricAuditSink(null); resetFabricAdapterCache();
});

// FIRST: these read the database, and an in-memory test database is per connection, so they run before anything else can disturb the pool
describe('admin API: references only, tenant-filtered', () => {
  const EXPECTED = ['ID', 'alias', 'capabilities', 'credentialRef', 'dataClassification', 'endpointRef', 'ownerRole', 'platformType', 'status', 'verified', 'verifiedAt', 'workspace_ID'].sort();
  it('the PlatformConnections projection has no field in which a secret could live', () => {
    const el = Object.keys((cds.model as any).definitions['AdminService.PlatformConnections'].elements).sort();
    assert.deepEqual(el.filter((n) => n !== 'workspace'), EXPECTED);
    for (const n of el) assert.ok(!/secret|password|token|connection(string)?$|apikey|host|url/i.test(n), `suspicious column ${n}`);
  });
  it('a tenant administrator reads only their own connections; others are refused', async () => {
    const r = await axios.get('/api/v1/admin/PlatformConnections', as('admin'));
    assert.equal(r.status, 200, JSON.stringify(r.data));
    seen.push(JSON.stringify(r.data));
    assert.equal(r.data.value.length, 1);
    const c = r.data.value[0];
    assert.equal(c.alias, 'fabric-main-a'); assert.equal(c.platformType, 'fabric'); assert.equal(c.endpointRef, 'gold-main'); assert.equal(c.verified, false); assert.equal(c.status, 'ACTIVE');
    assert.deepEqual(Object.keys(c).sort(), EXPECTED);
    assert.ok(!JSON.stringify(r.data).includes('fabric-main-b'), 'tenant B\'s connection is invisible to tenant A');
  });
  it('the existing DataSourceReferences projection is still tenant-filtered after the additive columns', async () => {
    const r = await axios.get('/api/v1/admin/DataSourceReferences', as('admin'));
    assert.equal(r.status, 200, JSON.stringify(r.data).slice(0, 500)); assert.equal(r.data.value.length, 1); assert.equal(r.data.value[0].alias, 'fabric-main-a');
  });
});

describe('/health states the platforms honestly', () => {
  it('reports deployment-level platform status, no hosts, aliases or secrets, and calls Datasphere a fixture slot', async () => {
    const r = await axios.get('/health');
    assert.equal(r.status, 200);
    const p = r.data.components.platforms;
    assert.ok(p, 'platforms section present');
    assert.deepEqual(Object.keys(p).sort(), ['activeProvider', 'platforms', 'status', 'tier']);
    assert.equal(p.activeProvider, 'mock'); assert.equal(p.tier, r.data.environmentTier);
    const fabric = p.platforms.find((x: any) => x.type === 'fabric'), dsp = p.platforms.find((x: any) => x.type === 'datasphere');
    assert.deepEqual([fabric.enabled, fabric.verified, fabric.live], [false, false, false]);
    assert.deepEqual([dsp.enabled, dsp.verified, dsp.live], [false, false, false]);
    assert.match(dsp.note, /fixture-only slot, not live/);
    const text = JSON.stringify(r.data); seen.push(text);
    for (const leak of ['datawarehouse', 'fabric-main', 'gold-main', 'fabric-sp-main', SENTINEL, 'TENANT_']) assert.ok(!text.includes(leak), `health leaks ${leak}`);
    assert.ok(!('hosts' in p) && !JSON.stringify(p).includes('http'));
  });
});

describe('two tenants through the real API', () => {
  it('the same company code returns each tenant\'s own lakehouse amounts and names the platform', async () => {
    const a = await metrics('analyst', '2000'), b = await metrics('analyst_b', '2000');
    assert.equal(a.status, 200, JSON.stringify(a.data)); assert.equal(b.status, 200, JSON.stringify(b.data));
    seen.push(JSON.stringify(a.data), JSON.stringify(b.data));
    assert.equal(a.data.providerType, 'fabric'); assert.equal(b.data.providerType, 'fabric');
    assert.equal(a.data.isSynthetic, true, 'a simulated platform is labelled synthetic');
    const ra = revenue(a.data), rb = revenue(b.data);
    assert.ok(ra.length > 0 && ra.length === rb.length);
    for (let i = 0; i < ra.length; i++) assert.equal(rb[i].value, ra[i].value * 10, 'tenant B has exactly ten times tenant A: no mixing');
    const prov = JSON.parse(a.data.provenanceJson);
    assert.equal(prov.sourceType, 'fabric'); assert.match(prov.sourceSystem, /SIMULATED/);
    const tenants = new Set(sim.calls.filter((c) => c.template !== 'ping').map((c) => c.params.find((p) => p.name === 'tenant')!.value));
    assert.deepEqual([...tenants].sort(), ['TENANT_A', 'TENANT_B']);
  });
  it('spoofed tenant headers do not change which tenant\'s rows are returned', async () => {
    const plain = await metrics('analyst', '2000');
    const spoof = await metrics('analyst', '2000', { 'x-tenant-id': 'TENANT_B', 'x-user-id': 'analyst_b' });
    assert.deepEqual(revenue(spoof.data), revenue(plain.data));
  });
  it('platform calls were audited (captured sink) with metadata only', () => {
    assert.ok(audits.length > 0);
    for (const e of audits) { assert.equal(e.platform, 'fabric'); assert.match(e.queryHash, /^[a-f0-9]{64}$/); assert.ok(['TENANT_A', 'TENANT_B'].includes(e.tenant)); }
    seen.push(JSON.stringify(audits));
  });
  it('postings without a currency are shown under their own placeholder, never as dollars', async () => {
    sim = new LakehouseSimulator({ rows: goldRowsFromRecords(SYNTHETIC_FINANCE_RECORDS_V2.filter((r) => r.companyCode === '2000').map((r) => ({ ...r, currency: 'EUR' })), 'TENANT_A')
      .map((r) => ({ ...r, currency: null })) });
    setFabricTransportFactory(() => sim); resetFabricAdapterCache();
    const r = await metrics('analyst', '2000');
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const rev = revenue(r.data);
    assert.ok(rev.length > 0);
    for (const m of rev) { assert.equal(m.currency, 'XNA'); assert.ok(!/\$|USD/.test(m.formattedValue), m.formattedValue); }
    assert.ok(JSON.parse(r.data.provenanceJson).qualityFlags.some((f: any) => f.code === 'MISSING_CURRENCY'));
  });
});

describe('secret scan: nothing returned by the API contains a credential, token or host', () => {
  it('no response contains a credential, token or host', () => {
    const text = seen.join('\n');
    for (const forbidden of [SENTINEL, 'sup3r', 'Bearer ', 'access_token', 'client_secret', 'datawarehouse.', 'login.microsoftonline']) assert.ok(!text.includes(forbidden), `found: ${forbidden}`);
  });
});

describe('refusals (kept last: a rejected request rolls its transaction back, which an in-memory test database does not survive)', () => {
  it('the platform connections API is refused for a non-administrator (403) and for an anonymous caller (401)', async () => {
    assert.equal((await axios.get('/api/v1/admin/PlatformConnections', as('analyst'))).status, 403);
    assert.equal((await axios.get('/api/v1/admin/PlatformConnections')).status, 401);
  });
});

describe('entity access still applies in front of the platform (kept last: its denial audit uses its own transaction)', () => {
  it('tenant B cannot ask for a company code it is not permitted, and the lakehouse is never contacted for it', async () => {
    const before = sim.calls.length;
    const r = await metrics('analyst_b', '1000');
    assert.equal(r.status, 403);
    assert.equal(sim.calls.length, before, 'the platform was not contacted');
  });
});
