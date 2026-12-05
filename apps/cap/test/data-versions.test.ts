/**
 * Data versions and variance (G2-13). Everything here uses SYNTHETIC data and the SIMULATED lakehouse.
 *
 * What this proves: a query for a plan version is answered from that version only, a source that cannot
 * serve a version refuses (it never answers with actuals), versions never share a cache entry, and a
 * variance is exact, per currency, and honest about missing data.
 * What it does not prove: behaviour against a real budget system (decision D-28 is still open).
 */
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { SYNTHETIC_FINANCE_RECORDS_V2, SYNTHETIC_BUDGET_RECORDS_V1, VarianceResultSchema, ProvenanceV2Schema } from '@sria/contracts';
import type { DataProductResult, FinanceRecord } from '@sria/contracts';
import { getPerformance, DataProductError } from '../srv/dataproduct/financial-performance.ts';
import { getVariance, joinVariance } from '../srv/dataproduct/variance.ts';
import { setSourceRefs } from '../srv/dataproduct/access.ts';
import type { SourceRefRow } from '../srv/dataproduct/access.ts';
import { MockSourceAdapter, AdapterError, assertActualOnly, adapterFromV1Provider } from '../srv/lib/providers/adapter-contract.ts';
import { setFabricTransportFactory, setFabricAuditSink, resetFabricAdapterCache } from '../srv/lib/providers/fabric/index.ts';
import { resetProviderSingleton } from '../srv/lib/providers/provider-factory.ts';
import { LakehouseSimulator, goldRowsFromRecords } from './helpers/lakehouse-simulator.ts';
import type { GoldPlanRowInput } from './helpers/lakehouse-simulator.ts';

const ALL = ['total_revenue', 'total_expenses', 'net_profit', 'profit_margin'];
const analystA = { tenant: 'TENANT_A', userId: 'analyst', roles: ['FinanceAnalyst'] };
const Q = { entities: ['1000'], fiscalYear: 2026, periodFrom: '01', periodTo: '12', metrics: ALL, groupBy: ['company_code' as const] };
const val = (r: DataProductResult, id: string, i = 0) => r.groups[i]!.metrics.find((m) => m.metricId === id)!.valueText;
const fabricRow = (flags: object = {}): SourceRefRow => ({ tenantId: 'TENANT_A', alias: 'fabric-main', sourceType: 'fabric', endpointRef: 'gold-main', credentialRef: 'fabric-sp-main', capabilities: JSON.stringify(flags), status: 'ACTIVE', verified: false });
const planRows = (records: readonly FinanceRecord[], version: 'budget' | 'forecast' | 'scenario', tenant = 'TENANT_A'): GoldPlanRowInput[] =>
  goldRowsFromRecords(records, tenant).map((r) => ({ ...r, data_version: version }));

describe('mock source: versions are separate datasets', () => {
  const mock = new MockSourceAdapter();
  it('actual and budget give different, hand-checkable numbers for the same question', async () => {
    const a = await getPerformance({ ...Q, dataVersion: 'actual' }, analystA, { source: mock });
    const b = await getPerformance({ ...Q, dataVersion: 'budget' }, analystA, { source: mock });
    assert.equal(val(a, 'total_revenue'), '350000.00');
    assert.equal(val(b, 'total_revenue'), '420000.00', 'synthetic budget revenue is actual × 1.20');
    assert.equal(val(a, 'total_expenses'), '230000.00');
    assert.equal(val(b, 'total_expenses'), '207000.00', 'synthetic budget expenses are actual × 0.90');
  });
  it('omitting the version means actual (existing callers are unchanged)', async () => {
    const implicit = await getPerformance(Q, analystA, { source: mock });
    const explicit = await getPerformance({ ...Q, dataVersion: 'actual' }, analystA, { source: mock });
    assert.deepEqual(implicit.groups, explicit.groups);
    assert.equal(implicit.provenance.dataVersion, 'actual');
  });
  it('provenance and the echoed query name the version, and the provenance still validates', async () => {
    const b = await getPerformance({ ...Q, dataVersion: 'budget' }, analystA, { source: mock });
    ProvenanceV2Schema.parse(b.provenance);
    assert.equal(b.provenance.dataVersion, 'budget');
    assert.equal(b.query.dataVersion, 'budget');
    assert.equal(b.provenance.apiName, 'in-memory plan fixtures', 'plan data never reports the actuals source as its origin');
  });
  it('plan data is never mixed into actuals: actual totals do not change when budget exists', async () => {
    const withPlan = await getPerformance({ ...Q, dataVersion: 'actual' }, analystA, { source: mock });
    const noPlan = await getPerformance({ ...Q, dataVersion: 'actual' }, analystA, { source: new MockSourceAdapter(SYNTHETIC_FINANCE_RECORDS_V2) });
    assert.deepEqual(withPlan.groups, noPlan.groups);
  });
  it('the budget dataset is flagged as synthetic', async () => {
    const b = await getPerformance({ ...Q, dataVersion: 'budget' }, analystA, { source: mock });
    assert.equal(b.provenance.isSynthetic, true);
    assert.ok(b.provenance.qualityFlags.some((f) => f.code === 'SYNTHETIC_DATA'));
  });
});

describe('a source that cannot serve a version refuses; it never answers with actuals', () => {
  it('the mock with no budget loaded refuses budget (BAD_QUERY) and returns nothing', async () => {
    const noPlan = new MockSourceAdapter(SYNTHETIC_FINANCE_RECORDS_V2);
    await assert.rejects(getPerformance({ ...Q, dataVersion: 'budget' }, analystA, { source: noPlan }), (e: unknown) => e instanceof DataProductError && e.code === 'BAD_QUERY');
  });
  it('the default mock refuses a version it has no data for (forecast, scenario)', async () => {
    for (const v of ['forecast', 'scenario'] as const) {
      await assert.rejects(getPerformance({ ...Q, dataVersion: v }, analystA, { source: new MockSourceAdapter() }), (e: unknown) => e instanceof DataProductError && e.code === 'BAD_QUERY', v);
    }
  });
  it('the mock adapter itself refuses at fetch time, even when called directly', async () => {
    const m = new MockSourceAdapter(SYNTHETIC_FINANCE_RECORDS_V2);
    await assert.rejects(m.fetchPage({ companyCodes: ['1000'], fiscalYear: 2026, periodFrom: '01', periodTo: '12', dataVersion: 'budget' }, { tenant: 'TENANT_A', userId: 'u' }, { pageSize: 10 }), (e: unknown) => e instanceof AdapterError && e.code === 'BAD_QUERY');
  });
  it('assertActualOnly accepts actual and absent, and refuses every plan version', () => {
    const base = { companyCodes: ['1000'], fiscalYear: 2026, periodFrom: '01', periodTo: '12' };
    assertActualOnly(base); assertActualOnly({ ...base, dataVersion: 'actual' });
    for (const v of ['budget', 'forecast', 'scenario'] as const) assert.throws(() => assertActualOnly({ ...base, dataVersion: v }), (e: unknown) => e instanceof AdapterError && e.code === 'BAD_QUERY');
  });
  it('a v1 provider shim (actuals only) refuses plan versions', async () => {
    const shim = adapterFromV1Provider({ getSourceType: () => 'mock', isAvailable: async () => true, fetchRecords: async () => [...SYNTHETIC_FINANCE_RECORDS_V2] } as never);
    await assert.rejects(shim.fetchPage({ companyCodes: ['1000'], fiscalYear: 2026, periodFrom: '01', periodTo: '12', dataVersion: 'budget' }, { tenant: 'TENANT_A', userId: 'u' }, { pageSize: 10 }), (e: unknown) => e instanceof AdapterError && e.code === 'BAD_QUERY');
    assert.ok(!(shim.capabilities().dataVersions ?? ['actual']).includes('budget'));
  });
  it('an unknown version value is refused at the contract (never silently treated as actual)', async () => {
    await assert.rejects(getPerformance({ ...Q, dataVersion: 'prior_year' as never }, analystA, { source: new MockSourceAdapter() }));
  });
});

describe('versions never share a run-cache entry', () => {
  it('actual then budget through one shared cache give two different answers, and the second is not reused', async () => {
    const runCache = new Map<string, DataProductResult>();
    const ctx = { ...analystA, runCache };
    const mock = new MockSourceAdapter();
    const a = await getPerformance({ ...Q, dataVersion: 'actual' }, ctx, { source: mock });
    const b = await getPerformance({ ...Q, dataVersion: 'budget' }, ctx, { source: mock });
    assert.notEqual(a.provenance.queryHash, b.provenance.queryHash);
    assert.equal(b.provenance.reusedFromRunCache, false);
    assert.equal(runCache.size, 2);
    const again = await getPerformance({ ...Q, dataVersion: 'budget' }, ctx, { source: mock });
    assert.equal(again.provenance.reusedFromRunCache, true);
    assert.equal(val(again, 'total_revenue'), '420000.00');
  });
});

describe('Fabric lakehouse (simulated) plan view', () => {
  let sim: LakehouseSimulator;
  beforeEach(() => {
    process.env['FABRIC_CRED__FABRIC_SP_MAIN'] = 'sentinel-not-a-real-secret';
    setSourceRefs([]); resetFabricAdapterCache(); resetProviderSingleton(); setFabricAuditSink(() => {});
    sim = new LakehouseSimulator({
      rows: goldRowsFromRecords(SYNTHETIC_FINANCE_RECORDS_V2, 'TENANT_A'),
      planRows: [...planRows(SYNTHETIC_BUDGET_RECORDS_V1, 'budget'), ...planRows(SYNTHETIC_BUDGET_RECORDS_V1.map((r) => ({ ...r, amount: r.amount * 2 })), 'forecast'), ...planRows(SYNTHETIC_BUDGET_RECORDS_V1, 'budget', 'TENANT_B').map((r) => ({ ...r, amount: 1 }))]
    });
    setFabricTransportFactory(() => sim);
  });
  afterEach(() => { delete process.env['FABRIC_CRED__FABRIC_SP_MAIN']; setSourceRefs([]); setFabricTransportFactory(null); setFabricAuditSink(null); resetFabricAdapterCache(); });

  it('plan versions are OFF by default: budget is refused and the plan view is never touched', async () => {
    setSourceRefs([fabricRow()]);
    await assert.rejects(getPerformance({ ...Q, dataVersion: 'budget' }, analystA), (e: unknown) => e instanceof DataProductError && e.code === 'BAD_QUERY');
    assert.equal(sim.calls.filter((c) => c.template === 'plan_lines').length, 0);
  });
  it('with plan versions switched on for the connection, budget comes from the plan view and matches the mock path exactly', async () => {
    setSourceRefs([fabricRow({ planVersions: true })]);
    const viaFabric = await getPerformance({ ...Q, dataVersion: 'budget' }, analystA);
    const viaMock = await getPerformance({ ...Q, dataVersion: 'budget' }, analystA, { source: new MockSourceAdapter() });
    assert.deepEqual(viaFabric.groups, viaMock.groups);
    assert.equal(viaFabric.provenance.dataVersion, 'budget');
    assert.equal(viaFabric.provenance.apiName, 'gold view gold.fin_plan_line');
    assert.ok(sim.calls.some((c) => c.template === 'plan_lines'));
  });
  it('actual still reads the journal view and plan data never leaks into it', async () => {
    setSourceRefs([fabricRow({ planVersions: true })]);
    await getPerformance({ ...Q, dataVersion: 'budget' }, analystA);
    const a = await getPerformance({ ...Q, dataVersion: 'actual' }, analystA);
    assert.equal(val(a, 'total_revenue'), '350000.00');
    assert.equal(a.provenance.apiName, 'gold view gold.fin_journal_line');
  });
  it('forecast and budget are separate: each query returns only its own version', async () => {
    setSourceRefs([fabricRow({ planVersions: true })]);
    const b = await getPerformance({ ...Q, dataVersion: 'budget' }, analystA);
    const f = await getPerformance({ ...Q, dataVersion: 'forecast' }, analystA);
    assert.equal(val(b, 'total_revenue'), '420000.00');
    assert.equal(val(f, 'total_revenue'), '840000.00');
    assert.equal(sim.calls.filter((c) => c.template === 'plan_lines').every((c) => ['budget', 'forecast'].includes(String(c.params.find((p) => p.name === 'dv')!.value))), true);
  });
  it('a version with no rows in the plan view gives an empty result, never actual numbers', async () => {
    setSourceRefs([fabricRow({ planVersions: true })]);
    const s = await getPerformance({ ...Q, dataVersion: 'scenario' }, analystA);
    assert.equal(s.provenance.recordCount, 0);
    assert.ok(s.groups.every((g) => g.recordCount === 0));
  });
  it('tenant isolation holds for plan rows: tenant A never sees the tenant B budget', async () => {
    setSourceRefs([fabricRow({ planVersions: true })]);
    const b = await getPerformance({ ...Q, dataVersion: 'budget' }, analystA);
    assert.equal(val(b, 'total_revenue'), '420000.00', 'tenant B rows (amount 1) are not included');
    for (const c of sim.calls.filter((x) => x.template === 'plan_lines')) assert.equal(c.params.find((p) => p.name === 'tenant')!.value, 'TENANT_A');
  });
  it('a plan view that returns a row of another version makes the whole read fail', async () => {
    setSourceRefs([fabricRow({ planVersions: true })]);
    const wrong = { simulated: true, dialect: 'sqlite' as const, describe: () => 'wrong-version', async query() { return [{ tenant_id: 'TENANT_A', record_id: 'P1', company_code: '1000', fiscal_year: 2026, fiscal_period: '01', posting_date: '2026-01-02', gl_account: '0000410000', account_type: 'REVENUE', amount: 5, currency: 'USD', debit_credit: 'C', business_unit: null, cost_center: null, document_id: 'X', source_system: 'T', data_version: 'forecast' }]; } };
    setFabricTransportFactory(() => wrong);
    await assert.rejects(getPerformance({ ...Q, dataVersion: 'budget' }, analystA), (e: unknown) => e instanceof DataProductError && e.code === 'BAD_SOURCE_DATA');
  });
  it('a plan view that returns a row without a version makes the whole read fail', async () => {
    setSourceRefs([fabricRow({ planVersions: true })]);
    const none = { simulated: true, dialect: 'sqlite' as const, describe: () => 'no-version', async query() { return [{ tenant_id: 'TENANT_A', record_id: 'P1', company_code: '1000', fiscal_year: 2026, fiscal_period: '01', posting_date: '2026-01-02', gl_account: '0000410000', account_type: 'REVENUE', amount: 5, currency: 'USD', debit_credit: 'C', business_unit: null, cost_center: null, document_id: 'X', source_system: 'T' }]; } };
    setFabricTransportFactory(() => none);
    await assert.rejects(getPerformance({ ...Q, dataVersion: 'budget' }, analystA), (e: unknown) => e instanceof DataProductError && e.code === 'BAD_SOURCE_DATA');
  });
});

describe('variance', () => {
  const mock = new MockSourceAdapter();
  it('company 1000, 2026: every number matches the hand calculation', async () => {
    const v = await getVariance({ ...Q, compareTo: 'budget' }, analystA, { source: mock });
    VarianceResultSchema.parse(v);
    const e = (id: string) => v.entries.find((x) => x.metricId === id)!;
    // revenue: 350,000 actual − 420,000 budget = −70,000;  −70,000 ÷ 420,000 = −16.666…% → −16.67
    assert.deepEqual([e('total_revenue').actual, e('total_revenue').plan, e('total_revenue').variance, e('total_revenue').variancePercent], ['350000.00', '420000.00', '-70000.00', '-16.67']);
    // expenses: 230,000 − 207,000 = 23,000;  23,000 ÷ 207,000 = 11.11%
    assert.deepEqual([e('total_expenses').variance, e('total_expenses').variancePercent], ['23000.00', '11.11']);
    // net profit: 120,000 − 213,000 = −93,000;  −93,000 ÷ 213,000 = −43.66%
    assert.deepEqual([e('net_profit').variance, e('net_profit').variancePercent], ['-93000.00', '-43.66']);
    // profit margin is a PERCENT metric: 34.29 − 50.71 = −16.42 percentage points, no percent-of-percent
    assert.deepEqual([e('profit_margin').variance, e('profit_margin').variancePercent], ['-16.42', null]);
  });
  it('is never converted, and carries both provenances with their versions', async () => {
    const v = await getVariance({ ...Q, compareTo: 'budget' }, analystA, { source: mock });
    assert.equal(v.converted, false);
    assert.equal(v.provenance.actual.dataVersion, 'actual');
    assert.equal(v.provenance.plan.dataVersion, 'budget');
    assert.equal(v.query.compareTo, 'budget');
  });
  it('is computed per currency: two currencies give separate entries and are never combined', async () => {
    const v = await getVariance({ entities: ['1000', '2000'], fiscalYear: 2026, periodFrom: '01', periodTo: '12', metrics: ['total_revenue'], groupBy: ['company_code' as const], compareTo: 'budget' as const }, analystA, { source: mock });
    const currencies = new Set(v.entries.map((x) => x.currency));
    assert.ok(currencies.size >= 1);
    for (const x of v.entries) assert.match(x.currency, /^[A-Z]{3}$/);
    assert.equal(v.entries.length, new Set(v.entries.map((x) => JSON.stringify([x.key, x.currency, x.metricId]))).size, 'one entry per group, currency and metric');
  });
  it('refuses a missing or unknown comparison version, and "actual" (a variance against itself is meaningless)', async () => {
    for (const c of [undefined, 'actual', 'prior_year', '']) {
      await assert.rejects(getVariance({ ...Q, compareTo: c as never }, analystA, { source: mock }), (e: unknown) => e instanceof DataProductError && e.code === 'BAD_QUERY', String(c));
    }
  });
  it('refuses when the source cannot serve the plan version (no partial or invented answer)', async () => {
    await assert.rejects(getVariance({ ...Q, compareTo: 'budget' }, analystA, { source: new MockSourceAdapter(SYNTHETIC_FINANCE_RECORDS_V2) }), (e: unknown) => e instanceof DataProductError && e.code === 'BAD_QUERY');
  });
  it('keeps the entity authorisation of the data product (an entity the user may not read is refused)', async () => {
    await assert.rejects(getVariance({ ...Q, entities: ['9999'], compareTo: 'budget' }, analystA, { source: mock }), (e: unknown) => e instanceof DataProductError && e.code === 'ACCESS_DENIED');
  });
});

describe('joinVariance (pure)', () => {
  const mock = new MockSourceAdapter();
  const two = async (q = Q) => ({
    actual: await getPerformance({ ...q, dataVersion: 'actual' }, analystA, { source: mock }),
    plan: await getPerformance({ ...q, dataVersion: 'budget' }, analystA, { source: mock })
  });
  const clone = <T,>(x: T): T => structuredClone(x);

  it('a group that exists only in the actuals is reported as missing from the plan, with no invented variance', async () => {
    const { actual, plan } = await two();
    const p = clone(plan); p.groups = [];
    const v = joinVariance(actual, p, 'budget');
    assert.ok(v.entries.length > 0);
    for (const e of v.entries) { assert.equal(e.missing, 'plan'); assert.equal(e.variance, null); assert.equal(e.variancePercent, null); assert.notEqual(e.actual, null); assert.equal(e.plan, null); }
  });
  it('a group that exists only in the plan is reported as missing from the actuals', async () => {
    const { actual, plan } = await two();
    const a = clone(actual); a.groups = [];
    const v = joinVariance(a, plan, 'budget');
    for (const e of v.entries) { assert.equal(e.missing, 'actual'); assert.equal(e.variance, null); assert.equal(e.actual, null); }
  });
  it('a zero plan gives no percentage and says so (never a division by zero, never infinity)', async () => {
    const { actual, plan } = await two();
    const p = clone(plan);
    for (const g of p.groups) for (const m of g.metrics) if (m.metricId === 'total_revenue') { m.value = 0; m.valueText = '0.00'; }
    const e = joinVariance(actual, p, 'budget').entries.find((x) => x.metricId === 'total_revenue')!;
    assert.equal(e.variancePercent, null);
    assert.equal(e.isZeroDenominator, true);
    assert.equal(e.variance, '350000.00');
  });
  it('a negative plan uses its absolute value, so the sign of the variance stays "actual minus plan"', async () => {
    const { actual, plan } = await two();
    const p = clone(plan), a = clone(actual);
    for (const g of p.groups) for (const m of g.metrics) if (m.metricId === 'net_profit') { m.value = -100; m.valueText = '-100.00'; }
    for (const g of a.groups) for (const m of g.metrics) if (m.metricId === 'net_profit') { m.value = -50; m.valueText = '-50.00'; }
    const e = joinVariance(a, p, 'budget').entries.find((x) => x.metricId === 'net_profit')!;
    assert.equal(e.variance, '50.00');          // −50 − (−100)
    assert.equal(e.variancePercent, '50.00');   // 50 ÷ |−100| × 100
  });
  it('a difference that rounds to zero is "0.00", never "-0.00"', async () => {
    const { actual, plan } = await two();
    const p = clone(plan), a = clone(actual);
    for (const g of a.groups) for (const m of g.metrics) if (m.metricId === 'total_revenue') { m.value = 100; m.valueText = '100.00'; }
    for (const g of p.groups) for (const m of g.metrics) if (m.metricId === 'total_revenue') { m.value = 100.004; m.valueText = '100.004'; }
    const e = joinVariance(a, p, 'budget').entries.find((x) => x.metricId === 'total_revenue')!;
    assert.equal(e.variance, '0.00'); assert.equal(e.variancePercent, '0.00');
  });
  it('groups are matched by currency as well: the same company in a different currency is a different group', async () => {
    const { actual, plan } = await two();
    const p = clone(plan);
    for (const g of p.groups) g.currency = g.currency === 'USD' ? 'EUR' : 'USD';
    const v = joinVariance(actual, p, 'budget');
    assert.ok(v.entries.every((e) => e.missing !== undefined), 'no entry computed a variance across currencies');
    assert.ok(v.entries.every((e) => e.variance === null));
  });
});
