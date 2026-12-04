/**
 * Platform sources through the FinancialPerformance data product (G2-12).
 * Tenant → registry connection → Fabric adapter → LAKEHOUSE SIMULATOR → data product → provenance.
 * Everything here is SIMULATED: it proves the wiring, isolation, quality flags, error handling and tier
 * rules; it does not prove behaviour against a real Fabric tenant (those checks stay PENDING).
 */
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { ProvenanceV2Schema, SYNTHETIC_FINANCE_RECORDS_V2 } from '@sria/contracts';
import type { DataProductResult } from '@sria/contracts';
import { getPerformance, DataProductError, resolveAdapter, sourceStatus } from '../srv/dataproduct/financial-performance.ts';
import { setSourceRefs, setAccessRows } from '../srv/dataproduct/access.ts';
import type { SourceRefRow } from '../srv/dataproduct/access.ts';
import { MockSourceAdapter } from '../srv/lib/providers/adapter-contract.ts';
import { setFabricTransportFactory, setFabricAuditSink, resetFabricAdapterCache } from '../srv/lib/providers/fabric/index.ts';
import type { PlatformAuditEvent } from '../srv/lib/providers/fabric/index.ts';
import { getFinanceDataProvider, resetProviderSingleton } from '../srv/lib/providers/provider-factory.ts';
import { SemanticCatalog } from '../srv/semantic/catalog.ts';
import { loadSeedRows } from '../srv/semantic/runtime.ts';
import { LakehouseSimulator, goldRowsFromRecords } from './helpers/lakehouse-simulator.ts';
import type { GoldRowInput } from './helpers/lakehouse-simulator.ts';

const SENTINEL = 'sup3r-s3cret-sentinel-4471';
const ALL = ['total_revenue', 'total_expenses', 'net_profit', 'profit_margin'];
const analystA = { tenant: 'TENANT_A', userId: 'analyst', roles: ['FinanceAnalyst'] };
const analystB = { tenant: 'TENANT_B', userId: 'analyst_b', roles: ['FinanceAnalyst'] };
const Q = { entities: ['1000', '2000'], fiscalYear: 2026, periodFrom: '01', periodTo: '12', metrics: ALL };
/** Company 2000 is the one both tenants are permitted to query (tenant B's seeded entity access is 2000 only). */
const Q2000 = { ...Q, entities: ['2000'] };
const fabricRow = (alias: string, tenant: string, o: Partial<SourceRefRow> = {}): SourceRefRow => ({ tenantId: tenant, alias, sourceType: 'fabric', endpointRef: 'gold-main', credentialRef: 'fabric-sp-main', capabilities: '{}', status: 'ACTIVE', verified: false, ...o });
const codes = (r: DataProductResult) => [...new Set(r.provenance.qualityFlags.map((f) => f.code))].sort();

function approvedCatalog() {
  const rows = structuredClone(loadSeedRows());
  for (const v of rows.versions) v.status = 'APPROVED';
  return new SemanticCatalog(rows);
}

const touched = ['FINANCE_DATA_PROVIDER', 'FABRIC_ENDPOINTS', 'FABRIC_ALLOWED_HOSTS', 'FABRIC_DEFAULT_ENDPOINT', 'DATASPHERE_SLOT', 'FABRIC_CRED__DEFAULT', 'FABRIC_CRED__FABRIC_SP_MAIN'];
let saved: Record<string, string | undefined> = {};
const captured: string[] = [];   // everything a caller or an operator could see: scanned for secrets at the end
const audits: PlatformAuditEvent[] = [];
let sim: LakehouseSimulator;

function seed(rows: GoldRowInput[]) { sim = new LakehouseSimulator({ rows }); setFabricTransportFactory(() => sim); }
const tenantRows = () => [
  ...goldRowsFromRecords(SYNTHETIC_FINANCE_RECORDS_V2, 'TENANT_A'),
  ...goldRowsFromRecords(SYNTHETIC_FINANCE_RECORDS_V2.map((r) => ({ ...r, amount: r.amount * 10 })), 'TENANT_B')
];

beforeEach(() => {
  saved = Object.fromEntries(touched.map((k) => [k, process.env[k]]));
  process.env['FABRIC_CRED__FABRIC_SP_MAIN'] = SENTINEL; process.env['FABRIC_CRED__DEFAULT'] = SENTINEL;
  setSourceRefs([]); resetFabricAdapterCache(); resetProviderSingleton();
  audits.length = 0; setFabricAuditSink((e) => { audits.push(e); });
  seed(tenantRows());
});
afterEach(() => {
  for (const k of touched) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  setSourceRefs([]); setFabricTransportFactory(null); setFabricAuditSink(null); resetFabricAdapterCache();
});

describe('a tenant wired to Fabric reads through the data product', () => {
  it('gives exactly the numbers the mock path gives for identical data (the lakehouse route changes nothing about the arithmetic)', async () => {
    setSourceRefs([fabricRow('fabric-main', 'TENANT_A')]);
    const viaFabric = await getPerformance(Q, analystA);
    const viaMock = await getPerformance(Q, analystA, { source: new MockSourceAdapter() });
    assert.deepEqual(viaFabric.groups, viaMock.groups);
    assert.deepEqual(viaFabric.totalsByCurrency, viaMock.totalsByCurrency);
    assert.equal(viaFabric.provenance.recordCount, viaMock.provenance.recordCount);
    assert.ok(viaFabric.groups.length > 0 && viaFabric.provenance.recordCount > 0);
  });
  it('provenance names the platform and says it is simulated and synthetic', async () => {
    setSourceRefs([fabricRow('fabric-main', 'TENANT_A')]);
    const r = await getPerformance(Q, analystA);
    ProvenanceV2Schema.parse(r.provenance);
    assert.equal(r.provenance.sourceType, 'fabric');
    assert.equal(r.provenance.isSynthetic, true);
    assert.match(r.provenance.sourceSystem, /MICROSOFT_FABRIC_LAKEHOUSE \(SIMULATED lakehouse \(not live\)\)/);
    assert.equal(r.provenance.apiName, 'gold view gold.fin_journal_line');
    assert.ok(r.provenance.qualityFlags.some((f) => f.code === 'SYNTHETIC_DATA'), 'a simulated source is never presented as real data');
    assert.equal(r.provenance.truncated, false);
    captured.push(JSON.stringify(r.provenance));
  });
  it('sourceStatus reports the platform adapter for the tenant', async () => {
    setSourceRefs([fabricRow('fabric-main', 'TENANT_A')]);
    const s = await sourceStatus('TENANT_A');
    assert.equal(s.sourceType, 'fabric'); assert.equal(s.isAvailable, true); assert.equal(s.isSynthetic, true);
    assert.equal(sim.calls[0]!.template, 'ping');
  });
  it('the platform call is audited with the tenant, user, plan hash and row count, and never with values', async () => {
    setSourceRefs([fabricRow('fabric-main', 'TENANT_A')]);
    await getPerformance(Q, analystA);
    assert.ok(audits.length >= 1);
    for (const e of audits) { assert.equal(e.tenant, 'TENANT_A'); assert.equal(e.userId, 'analyst'); assert.equal(e.platform, 'fabric'); assert.match(e.queryHash, /^[a-f0-9]{64}$/); assert.equal(e.outcome, 'OK'); }
    captured.push(JSON.stringify(audits));
    assert.ok(!JSON.stringify(audits).match(/\d{4,}\.\d{2}|0000410000|EUR|USD/), 'no row values in the audit trail');
  });
});

describe('tenant isolation through the data product', () => {
  it('each tenant sees only its own lakehouse rows, even though both have the same company codes', async () => {
    setSourceRefs([fabricRow('a', 'TENANT_A'), fabricRow('b', 'TENANT_B')]);
    const a = await getPerformance(Q2000, analystA), b = await getPerformance(Q2000, analystB);
    const total = (r: DataProductResult) => r.totalsByCurrency.map((t) => t.metrics.find((m) => m.metricId === 'total_revenue')!.value);
    assert.deepEqual(total(b), total(a).map((v) => v * 10), 'tenant B has exactly ten times tenant A\'s amounts: no mixing');
    assert.equal(a.provenance.recordCount, b.provenance.recordCount);
    for (const c of sim.calls.filter((x) => x.template !== 'ping')) {
      assert.ok(['TENANT_A', 'TENANT_B'].includes(c.params.find((p) => p.name === 'tenant')!.value as string));
    }
    const tenantsPerCall = sim.calls.filter((x) => x.template !== 'ping').map((c) => c.params.find((p) => p.name === 'tenant')!.value);
    assert.ok(tenantsPerCall.includes('TENANT_A') && tenantsPerCall.includes('TENANT_B'));
  });
  it('a tenant without its own connection is never served from another tenant\'s lakehouse', async () => {
    setSourceRefs([fabricRow('a', 'TENANT_A')]);
    const b = await getPerformance(Q2000, analystB);
    assert.equal(b.provenance.sourceType, 'mock', 'tenant B falls back to its configured default (mock here), not to A\'s connection');
    assert.ok(!sim.calls.some((c) => c.params.some((p) => p.value === 'TENANT_B')), 'tenant B never reached the lakehouse');
  });
  it('a platform that returns another tenant\'s row makes the whole read fail (BAD_SOURCE_DATA), never a partial answer', async () => {
    setSourceRefs([fabricRow('a', 'TENANT_A')]);
    const leaky = { simulated: true, dialect: 'sqlite' as const, describe: () => 'leaky', async query() { return [{ tenant_id: 'TENANT_B', record_id: 'L1', company_code: '1000', fiscal_year: 2026, fiscal_period: '01', posting_date: '2026-01-02', gl_account: '0000410000', account_type: 'REVENUE', amount: 5, currency: 'EUR', debit_credit: 'C', business_unit: null, cost_center: null, document_id: 'X', source_system: 'T' }]; } };
    setFabricTransportFactory(() => leaky);
    await assert.rejects(getPerformance(Q, analystA), (e: unknown) => e instanceof DataProductError && e.code === 'BAD_SOURCE_DATA');
  });
});

describe('quality rules reach provenance', () => {
  const T = 'TENANT_A';
  const mk = (id: string, doc: string, o: Partial<GoldRowInput> = {}): GoldRowInput => ({
    tenant_id: T, record_id: id, company_code: '1000', fiscal_year: 2026, fiscal_period: '01', posting_date: '2026-01-15', gl_account: '0000410000', account_type: 'REVENUE',
    amount: 100, currency: 'EUR', debit_credit: 'C', business_unit: null, cost_center: null, document_id: doc, source_system: 'TEST', ...o });
  const pair = (doc: string, amount: number, o: Partial<GoldRowInput> = {}) => [mk(`${doc}-1`, doc, { amount, ...o }), mk(`${doc}-2`, doc, { amount, debit_credit: 'D', account_type: 'OTHER', gl_account: '0000100000', ...o })];
  const bad = (): GoldRowInput[] => [
    ...pair('GOOD', 100),
    mk('U-1', 'UNBAL', { amount: 50 }), mk('U-2', 'UNBAL', { amount: 40, debit_credit: 'D', account_type: 'OTHER', gl_account: '0000100000' }),
    ...pair('NOCUR', 70, { currency: null, fiscal_period: '02' }),
    ...pair('BADPER', 30, { fiscal_period: '0A' }),
    ...pair('DUP', 10, { fiscal_period: '03' }), ...pair('DUP', 10, { fiscal_period: '03' })
  ];
  const q = { entities: ['1000'], fiscalYear: 2026, periodFrom: '01', periodTo: '12', metrics: ALL };

  it('unbalanced documents, duplicate posting keys, missing currency and invalid periods are all flagged', async () => {
    seed(bad()); setSourceRefs([fabricRow('a', T, { capabilities: JSON.stringify({ documentBalanceCheck: true }) })]);
    const r = await getPerformance(q, analystA);
    ProvenanceV2Schema.parse(r.provenance);
    for (const c of ['UNBALANCED_DOCUMENT', 'DUPLICATE_POSTING_KEY', 'MISSING_CURRENCY', 'INVALID_PERIOD']) assert.ok(codes(r).includes(c as never), `missing flag ${c}: ${codes(r).join(', ')}`);
  });
  it('currency-less postings are reported under their own placeholder currency and are never added to EUR', async () => {
    seed(bad()); setSourceRefs([fabricRow('a', T)]);
    const r = await getPerformance(q, analystA);
    assert.deepEqual([...r.currencies].sort(), ['EUR', 'XNA']);
    const eur = r.totalsByCurrency.find((t) => t.currency === 'EUR')!, xna = r.totalsByCurrency.find((t) => t.currency === 'XNA')!;
    assert.equal(xna.recordCount, 2);
    assert.ok(eur.recordCount > 0);
    const rev = (t: typeof eur) => t.metrics.find((m) => m.metricId === 'total_revenue')!.value;
    assert.equal(rev(xna), 70, 'the currency-less revenue is its own total');
    assert.ok(codes(r).includes('CURRENCY_MIX'), 'the mix is visible to the user, never converted');
    assert.equal(r.converted, false);
  });
  it('invalid-period postings are excluded and said so; nothing is dropped silently', async () => {
    seed(bad()); setSourceRefs([fabricRow('a', T)]);
    const r = await getPerformance(q, analystA);
    const flag = r.provenance.qualityFlags.find((f) => f.code === 'INVALID_PERIOD')!;
    assert.ok(flag && flag.severity === 'warning' && /excluded from the results/.test(flag.message));
    assert.equal(r.provenance.recordCount, bad().length - 2, 'exactly the two invalid-period lines are missing from the count');
  });
  it('the balance check is off by default (a view that holds only P&L lines would otherwise flag everything)', async () => {
    seed(bad()); setSourceRefs([fabricRow('a', T)]);
    assert.ok(!codes(await getPerformance(q, analystA)).includes('UNBALANCED_DOCUMENT' as never));
  });
});

describe('errors are typed and never fall back to mock data', () => {
  beforeEach(() => setSourceRefs([fabricRow('a', 'TENANT_A')]));
  it('a platform outage is SOURCE_UNAVAILABLE with the typed cause: not an empty or mock result', async () => {
    sim.failNext('UNAVAILABLE', 3);
    await assert.rejects(getPerformance(Q, analystA), (e: unknown) => e instanceof DataProductError && e.code === 'SOURCE_UNAVAILABLE' && /\[UNAVAILABLE\]/.test(e.message));
  });
  it('an authorisation failure at the platform is SOURCE_UNAVAILABLE [AUTH] and is not retried', async () => {
    sim.failNext('AUTH', 1);
    await assert.rejects(getPerformance(Q, analystA), (e: unknown) => e instanceof DataProductError && /\[AUTH\]/.test(e.message));
    assert.equal(sim.calls.length, 1);
  });
  it('a malformed gold row is BAD_SOURCE_DATA', async () => {
    seed([...goldRowsFromRecords(SYNTHETIC_FINANCE_RECORDS_V2.slice(0, 3), 'TENANT_A').map((r) => ({ ...r, amount: -1 }))]);
    await assert.rejects(getPerformance({ ...Q, entities: ['1000', '2000', '3000', '4000'] }, analystA), (e: unknown) => e instanceof DataProductError && e.code === 'BAD_SOURCE_DATA');
  });
  it('error messages never contain the credential, token, host or driver text', async () => {
    sim.failNextWithRawSecret();
    let msg = '';
    try { await getPerformance(Q, analystA); } catch (e) { msg = (e as Error).message; }
    captured.push(msg);
    assert.ok(!msg.includes('sup3r') && !msg.includes('secret.example') && !msg.includes(SENTINEL));
  });
});

describe('registry rules and tier refusal', () => {
  const pilotOpts = () => ({ tier: 'pilot' as const, audit: () => {}, catalog: approvedCatalog() });
  const grant = () => setAccessRows([{ tenantId: 'TENANT_A', principalType: 'ROLE', principalId: 'FinanceAnalyst', companyCode: '1000' }, { tenantId: 'TENANT_A', principalType: 'ROLE', principalId: 'FinanceAnalyst', companyCode: '2000' }]);
  const seededAccess = () => { /* restore the seed rows for later suites in this process */ setAccessRows([]); };
  afterEach(seededAccess);

  it('pilot and production refuse an UNVERIFIED fabric connection; a verified one is accepted', async () => {
    grant();
    for (const tier of ['pilot', 'production'] as const) {
      sim.calls.length = 0; resetFabricAdapterCache();
      setSourceRefs([fabricRow('a', 'TENANT_A', { verified: false })]);
      await assert.rejects(getPerformance(Q, analystA, { ...pilotOpts(), tier }), (e: unknown) => e instanceof DataProductError && e.code === 'SOURCE_UNAVAILABLE' && /not verified/.test(e.message), tier);
      assert.equal(sim.calls.length, 0, 'the platform was never contacted');
      sim.calls.length = 0; resetFabricAdapterCache(); setSourceRefs([fabricRow('a', 'TENANT_A', { verified: true })]);
      assert.ok(await getPerformance(Q, analystA, { ...pilotOpts(), tier }), tier);
    }
  });
  it('mock and local tiers accept an unverified connection (development), and still say it is simulated', async () => {
    setSourceRefs([fabricRow('a', 'TENANT_A', { verified: false })]);
    for (const tier of ['mock', 'local'] as const) assert.equal((await getPerformance(Q, analystA, { tier })).provenance.sourceType, 'fabric', tier);
  });
  it('the Datasphere slot is a labelled fixture: off by default, synthetic when on, refused in pilot and production', async () => {
    setSourceRefs([{ tenantId: 'TENANT_A', alias: 'dsp', sourceType: 'datasphere', endpointRef: 'dsp-ref', status: 'ACTIVE', verified: true }]);
    await assert.rejects(getPerformance(Q, analystA), (e: unknown) => e instanceof DataProductError && e.code === 'SOURCE_UNAVAILABLE' && /switched off/.test(e.message));
    process.env['DATASPHERE_SLOT'] = 'on';
    const r = await getPerformance(Q, analystA);
    assert.equal(r.provenance.sourceType, 'datasphere'); assert.equal(r.provenance.isSynthetic, true);
    assert.match(r.provenance.sourceSystem, /NOT LIVE/); assert.ok(r.provenance.qualityFlags.some((f) => f.code === 'SYNTHETIC_DATA'));
    grant();
    for (const tier of ['pilot', 'production'] as const) {
      await assert.rejects(getPerformance(Q, analystA, { ...pilotOpts(), tier }), (e: unknown) => e instanceof DataProductError && /fixture-only and not live/.test(e.message), tier);
    }
  });
  it('more than one ACTIVE connection is refused (no guessing); a DISABLED one is ignored', async () => {
    setSourceRefs([fabricRow('a', 'TENANT_A'), fabricRow('b', 'TENANT_A')]);
    await assert.rejects(getPerformance(Q, analystA), (e: unknown) => e instanceof DataProductError && /More than one active/.test(e.message));
    setSourceRefs([fabricRow('a', 'TENANT_A'), fabricRow('b', 'TENANT_A', { status: 'DISABLED' })]);
    assert.equal((await getPerformance(Q, analystA)).provenance.sourceType, 'fabric');
  });
  it('a reference that is a URL, connection string or token is refused and never echoed', async () => {
    for (const bad of ['https://abc.datawarehouse.fabric.microsoft.com', `Server=tcp:x;Password=${SENTINEL}`, `password=${SENTINEL}`, 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVPmB92K27uhbUJU1p1r_wW1gFWFOEjXk']) {
      for (const field of ['endpointRef', 'credentialRef'] as const) {
        setSourceRefs([fabricRow('a', 'TENANT_A', { [field]: bad })]); resetFabricAdapterCache();
        let msg = ''; try { await getPerformance(Q, analystA); } catch (e) { assert.ok(e instanceof DataProductError && e.code === 'SOURCE_UNAVAILABLE'); msg = (e as Error).message; }
        assert.match(msg, /invalid reference/); assert.ok(!msg.includes(SENTINEL) && !msg.includes('https://') && !msg.includes('eyJ'));
        captured.push(msg);
      }
    }
    assert.equal(sim.calls.length, 0);
  });
  it('an unsupported platform type, malformed capabilities and a missing endpoint configuration are typed refusals', async () => {
    setSourceRefs([{ tenantId: 'TENANT_A', alias: 'x', sourceType: 'oracle', status: 'ACTIVE' }]);
    await assert.rejects(getPerformance(Q, analystA), (e: unknown) => e instanceof DataProductError && /unsupported type/.test(e.message));
    for (const capabilities of ['{not json', JSON.stringify({ runRawSql: true }), JSON.stringify({ badRowPolicy: 'ignore' })]) {
      setSourceRefs([fabricRow('a', 'TENANT_A', { capabilities })]); resetFabricAdapterCache();
      await assert.rejects(getPerformance(Q, analystA), (e: unknown) => e instanceof DataProductError && e.code === 'SOURCE_UNAVAILABLE' && /capabilities/.test(e.message), capabilities);
    }
    setSourceRefs([fabricRow('a', 'TENANT_A')]); setFabricTransportFactory(null); resetFabricAdapterCache();
    await assert.rejects(getPerformance(Q, analystA), (e: unknown) => e instanceof DataProductError && e.code === 'SOURCE_UNAVAILABLE' && /not configured \(FABRIC_ENDPOINTS\)/.test(e.message));
  });
  it('the configured default provider can be fabric for tenants without a connection row', async () => {
    process.env['FINANCE_DATA_PROVIDER'] = 'fabric'; process.env['FABRIC_ALLOWED_HOSTS'] = '*.datawarehouse.example.net';
    process.env['FABRIC_ENDPOINTS'] = JSON.stringify({ default: { host: 'abc.datawarehouse.example.net', database: 'd', tenantId: 't', clientId: 'c' } });
    const r = await getPerformance(Q, analystA);
    assert.equal(r.provenance.sourceType, 'fabric');
    assert.ok(resolveAdapter('TENANT_Z') !== undefined);
  });
  it('the v1 provider factory refuses platform providers instead of silently falling back to mock', () => {
    for (const type of ['fabric', 'datasphere'] as const) assert.throws(() => getFinanceDataProvider(type), /served only through the FinancialPerformance data product/);
  });
});

describe('secret scan: nothing a caller or operator can see contains a credential', () => {
  it('no captured error, provenance or audit text contains the credential sentinel, a token or a host', () => {
    assert.ok(captured.length > 0, 'the scan has material (run after the suites above)');
    const text = captured.join('\n');
    for (const forbidden of [SENTINEL, 'sup3r', 'Bearer ', 'client_secret', 'datawarehouse.', 'Password=', 'access_token']) assert.ok(!text.includes(forbidden), `found: ${forbidden}`);
  });
});
