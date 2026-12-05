/**
 * G2-15 platform fault injection and load. Everything here runs on SYNTHETIC data against the SIMULATED
 * lakehouse (no network, no real platform), in the PRODUCTION tier setting.
 *
 * What this proves: when the platform is down, throttling, rejecting credentials, slow, or fails halfway,
 * the data product answers with a clear typed error, never with partial numbers and never with mock or
 * stale data; the circuit breaker protects the platform and recovers; no secret reaches an error; and under
 * concurrent load across two tenants there is no cross-tenant bleed and no wrong answer.
 * What it does NOT prove: real latency, real throttling behaviour, real token expiry or real capacity (GAP-29, GAP-33).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { SYNTHETIC_FINANCE_RECORDS_V2, SYNTHETIC_BUDGET_RECORDS_V1 } from '@sria/contracts';
import type { DataProductResult } from '@sria/contracts';
import { getPerformance, DataProductError } from '../../apps/cap/srv/dataproduct/financial-performance.ts';
import { setAccessRows } from '../../apps/cap/srv/dataproduct/access.ts';
import { getVariance } from '../../apps/cap/srv/dataproduct/variance.ts';
import { FabricLakehouseAdapter } from '../../apps/cap/srv/lib/providers/fabric/fabric-adapter.ts';
import type { SqlTransport, SqlRow } from '../../apps/cap/srv/lib/providers/fabric/sql-transport.ts';
import { LakehouseSimulator, goldRowsFromRecords } from '../../apps/cap/test/helpers/lakehouse-simulator.ts';
import { SemanticCatalog } from '../../apps/cap/srv/semantic/catalog.ts';
import { loadSeedRows } from '../../apps/cap/srv/semantic/runtime.ts';

/**
 * TEST-ONLY catalog in which every metric is APPROVED. In the real catalog no metric is Finance-approved yet (GAP-19), so the
 * production tier correctly refuses every read (see the first test). These tests need reads to reach the platform to study faults.
 */
function approvedCatalog() {
  const rows = structuredClone(loadSeedRows());
  for (const v of rows.versions) v.status = 'APPROVED';
  return new SemanticCatalog(rows);
}

// Deterministic test grants: both tenants' analysts may read company 1000 (the shipped seed grants tenant B only company 2000).
setAccessRows([
  { tenantId: 'TENANT_A', principalType: 'ROLE', principalId: 'FinanceAnalyst', companyCode: '1000' },
  { tenantId: 'TENANT_B', principalType: 'ROLE', principalId: 'FinanceAnalyst', companyCode: '1000' }
]);

const VIEW = 'gold.fin_journal_line';
const ALL = ['total_revenue', 'total_expenses', 'net_profit', 'profit_margin'];
const Q = { entities: ['1000'], fiscalYear: 2026, periodFrom: '01', periodTo: '12', metrics: ALL, groupBy: ['company_code' as const] };
const ctxFor = (tenant: string) => ({ tenant, userId: 'analyst', roles: ['FinanceAnalyst'] });
const A = ctxFor('TENANT_A');
const opts = (source: FabricLakehouseAdapter, extra: Record<string, unknown> = {}) => ({ source, tier: 'production' as const, catalog: approvedCatalog(), ...extra });
const val = (r: DataProductResult, id: string) => r.groups[0]!.metrics.find((m) => m.metricId === id)!.valueText;

/** Wraps a transport and fails data calls (not schema discovery) from a chosen call number onwards. */
class FaultingTransport implements SqlTransport {
  readonly simulated = true; readonly dialect = 'sqlite' as const;
  dataCalls = 0; failFrom = Infinity; failUntil = Infinity; kind: 'UNAVAILABLE' | 'AUTH' | 'THROTTLED' = 'UNAVAILABLE';
  readonly inner: LakehouseSimulator;
  constructor(inner: LakehouseSimulator) { this.inner = inner; }
  describe() { return this.inner.describe(); }
  async query(stmt: Parameters<SqlTransport['query']>[0], o: Parameters<SqlTransport['query']>[1]): Promise<SqlRow[]> {
    if (stmt.template !== 'schema_discovery') {
      this.dataCalls++;
      if (this.dataCalls >= this.failFrom && this.dataCalls < this.failUntil) { this.inner.failNext(this.kind, 1); }
    }
    return this.inner.query(stmt, o);
  }
}

const seeded = (tenant = 'TENANT_A') => new LakehouseSimulator({
  rows: goldRowsFromRecords(SYNTHETIC_FINANCE_RECORDS_V2, tenant),
  planRows: goldRowsFromRecords(SYNTHETIC_BUDGET_RECORDS_V1, tenant).map((r) => ({ ...r, data_version: 'budget' as const }))
});
const adapter = (t: SqlTransport, o: Record<string, unknown> = {}) => new FabricLakehouseAdapter({
  transport: t, view: VIEW, maxPageSize: 50, sleep: async () => {}, retry: { maxAttempts: 3, baseDelayMs: 1, maxDelayMs: 5 }, ...o
});

describe('G2-15 production tier and unapproved metrics', () => {
  it('with the real catalog (no Finance-approved metric yet, GAP-19) the production tier refuses the read before it reaches the platform', async () => {
    const sim = seeded(); const tr = new FaultingTransport(sim); const a = adapter(tr);
    await assert.rejects(getPerformance(Q, A, { source: a, tier: 'production' }), (e: unknown) => e instanceof DataProductError && /not approved and effective for the 'production' environment/.test(e.message));
    assert.equal(tr.dataCalls, 0, 'the platform was never contacted');
  });
});

describe('G2-15 fault injection: platform outage', () => {
  it('a sustained outage is a clear typed error with no data, the circuit then protects the platform, and the system recovers', async () => {
    let clock = 1_000_000;
    const sim = seeded(); const tr = new FaultingTransport(sim); const a = adapter(tr, { breaker: { failureThreshold: 2, openMs: 30_000 }, now: () => clock, retry: { maxAttempts: 1, baseDelayMs: 1, maxDelayMs: 1 } });
    tr.failFrom = 1; tr.failUntil = 3; tr.kind = 'UNAVAILABLE'; // the first two data calls fail
    for (let i = 0; i < 2; i++) {
      await assert.rejects(getPerformance(Q, A, opts(a)), (e: unknown) => e instanceof DataProductError && e.code === 'SOURCE_UNAVAILABLE' && /\[UNAVAILABLE\]/.test(e.message));
    }
    const before = tr.dataCalls;
    await assert.rejects(getPerformance(Q, A, opts(a)), (e: unknown) => e instanceof DataProductError && e.code === 'SOURCE_UNAVAILABLE' && /circuit open/.test(e.message));
    assert.equal(tr.dataCalls, before, 'an open circuit makes no call to the platform');
    clock += 31_000; // the pause ends
    const ok = await getPerformance(Q, A, opts(a));
    assert.equal(val(ok, 'total_revenue'), '350000.00');
    assert.equal(ok.provenance.sourceType, 'fabric', 'the answer comes from the platform adapter');
    assert.notEqual(ok.provenance.sourceType, 'mock', 'and is never the mock fallback');
    assert.equal(ok.provenance.isSynthetic, true, 'a SIMULATED lakehouse is labelled synthetic, never live');
  });
  it('a failed read never returns mock or stale data, even with a successful earlier read for the same question', async () => {
    const sim = seeded(); const tr = new FaultingTransport(sim); const a = adapter(tr, { retry: { maxAttempts: 1, baseDelayMs: 1, maxDelayMs: 1 }, breaker: { failureThreshold: 100, openMs: 1 } });
    const first = await getPerformance(Q, A, opts(a));
    assert.equal(val(first, 'total_revenue'), '350000.00');
    tr.failFrom = tr.dataCalls + 1; tr.failUntil = Infinity;
    // a NEW request (no run cache) must fail, not replay the earlier answer
    await assert.rejects(getPerformance(Q, A, opts(a)), (e: unknown) => e instanceof DataProductError && e.code === 'SOURCE_UNAVAILABLE');
  });
});

describe('G2-15 fault injection: credentials and tokens', () => {
  it('a rejected or expired credential is reported as AUTH after one attempt, does not trip the breaker, and says nothing secret', async () => {
    const sim = seeded(); const tr = new FaultingTransport(sim); const a = adapter(tr, { breaker: { failureThreshold: 2, openMs: 60_000 } });
    tr.failFrom = 1; tr.failUntil = 4; tr.kind = 'AUTH';
    for (let i = 0; i < 3; i++) {
      await assert.rejects(getPerformance(Q, A, opts(a)), (e: unknown) => e instanceof DataProductError && e.code === 'SOURCE_UNAVAILABLE' && /\[AUTH\]/.test(e.message));
    }
    assert.equal(tr.dataCalls, 3, 'permanent failures are not retried');
    const ok = await getPerformance(Q, A, opts(a)); // credential fixed: works, so the breaker never opened
    assert.equal(val(ok, 'total_revenue'), '350000.00');
  });
  it('a raw driver error that quotes a secret never reaches the caller', async () => {
    const sim = seeded(); sim.failNextWithRawSecret();
    const a = adapter(sim, { retry: { maxAttempts: 1, baseDelayMs: 1, maxDelayMs: 1 } });
    await assert.rejects(getPerformance(Q, A, opts(a)), (e: unknown) => {
      const m = (e as Error).message; return e instanceof DataProductError && !/sup3r|app-1234|secret\.example/.test(m);
    });
  });
});

describe('G2-15 fault injection: throttling, slowness and partial results', () => {
  it('throttling with a Retry-After is waited out (capped) and then answered correctly', async () => {
    const sim = seeded(); sim.failNext('THROTTLED', 2, 1500);
    const waits: number[] = [];
    const a = adapter(sim, { sleep: async (ms: number) => { waits.push(ms); }, retry: { maxAttempts: 3, baseDelayMs: 1, maxDelayMs: 1000 } });
    const r = await getPerformance(Q, A, opts(a));
    assert.equal(val(r, 'total_revenue'), '350000.00');
    assert.deepEqual(waits, [1000, 1000], 'the platform asked for 1.5 s; the cap is 1 s');
  });
  it('throttling that never clears ends as a typed error, not as partial data', async () => {
    const sim = seeded(); sim.failNext('THROTTLED', 10, 1);
    const a = adapter(sim, { retry: { maxAttempts: 3, baseDelayMs: 1, maxDelayMs: 2 }, breaker: { failureThreshold: 100, openMs: 1 } });
    await assert.rejects(getPerformance(Q, A, opts(a)), (e: unknown) => e instanceof DataProductError && e.code === 'SOURCE_UNAVAILABLE' && /\[THROTTLED\]/.test(e.message));
  });
  it('a platform slower than the bound is cut off with a TIMEOUT, within the bound plus a small margin', async () => {
    const sim = seeded(); sim.setDelay(400);
    const a = adapter(sim, { callTimeoutMs: 5000 });
    const t0 = Date.now();
    await assert.rejects(getPerformance(Q, A, opts(a, { bounds: { timeoutMs: 60 } })), (e: unknown) => e instanceof DataProductError && e.code === 'TIMEOUT');
    assert.ok(Date.now() - t0 < 2000);
  });
  it('a failure on the second page fails the whole read: partial numbers are never returned', async () => {
    const sim = seeded(); const tr = new FaultingTransport(sim);
    const a = adapter(tr, { maxPageSize: 1, retry: { maxAttempts: 1, baseDelayMs: 1, maxDelayMs: 1 }, breaker: { failureThreshold: 100, openMs: 1 } });
    tr.failFrom = 2; // page 1 succeeds, page 2 fails
    await assert.rejects(getPerformance(Q, A, opts(a)), (e: unknown) => e instanceof DataProductError && e.code === 'SOURCE_UNAVAILABLE');
    assert.ok(tr.dataCalls >= 2, 'the read really was paged');
  });
  it('a variance whose plan read fails is a failure, not half an answer', async () => {
    const sim = seeded(); const tr = new FaultingTransport(sim);
    const a = adapter(tr, { planVersions: true, retry: { maxAttempts: 1, baseDelayMs: 1, maxDelayMs: 1 }, breaker: { failureThreshold: 100, openMs: 1 } });
    // the actual read makes its data calls first; fail everything after the first complete read
    const probe = await getPerformance(Q, A, opts(a)); void probe;
    tr.failFrom = tr.dataCalls + 2; tr.failUntil = Infinity; // call +1 = the actual half of the variance, call +2 onwards = the plan half
    await assert.rejects(getVariance({ ...Q, compareTo: 'budget' }, A, opts(a)), (e: unknown) => e instanceof DataProductError && e.code === 'SOURCE_UNAVAILABLE');
  });
});

describe('G2-15 load: concurrent reads across two tenants (simulated lakehouse)', () => {
  const percentile = (xs: number[], p: number) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)]!; };

  it('300 concurrent reads: 100% correct, no cross-tenant bleed, latency measured', async () => {
    // one lakehouse holding BOTH tenants' rows; tenant B's revenue is deliberately different (x2)
    const rowsA = goldRowsFromRecords(SYNTHETIC_FINANCE_RECORDS_V2, 'TENANT_A');
    const rowsB = goldRowsFromRecords(SYNTHETIC_FINANCE_RECORDS_V2, 'TENANT_B').map((r) => ({ ...r, amount: Number(r.amount) * 2 }));
    const sim = new LakehouseSimulator({ rows: [...rowsA, ...rowsB] });
    const a = adapter(sim);
    const N = 300; const lat: number[] = []; let wrong = 0, failed = 0;
    await Promise.all(Array.from({ length: N }, async (_, i) => {
      const tenant = i % 2 === 0 ? 'TENANT_A' : 'TENANT_B'; const t0 = performance.now();
      try {
        const r = await getPerformance(Q, ctxFor(tenant), opts(a));
        lat.push(performance.now() - t0);
        if (val(r, 'total_revenue') !== (tenant === 'TENANT_A' ? '350000.00' : '700000.00')) wrong++;
      } catch { failed++; }
    }));
    const p50 = percentile(lat, 0.5), p95 = percentile(lat, 0.95);
    console.log(`[G2-15 load] simulated lakehouse, ${N} concurrent reads: ok=${lat.length} failed=${failed} wrong=${wrong} p50=${p50.toFixed(1)}ms p95=${p95.toFixed(1)}ms`);
    assert.equal(wrong, 0, 'no wrong number and no cross-tenant bleed'); assert.equal(failed, 0);
    assert.ok(p95 < 5000, `p95 ${p95.toFixed(0)} ms is inside the D-20 end-to-end p95 target of 5000 ms (simulator, no network)`);
  });

  it('with 20% of platform calls failing, every answer that is returned is still correct and every failure is typed', async () => {
    const sim = seeded(); const tr = new FaultingTransport(sim);
    const a = adapter(tr, { retry: { maxAttempts: 1, baseDelayMs: 1, maxDelayMs: 1 }, breaker: { failureThreshold: 1000, openMs: 1 } });
    // fail one in five data calls
    const orig = tr.query.bind(tr); let n = 0;
    tr.query = async (s, o) => { if (s.template !== 'schema_discovery' && ++n % 5 === 0) sim.failNext('UNAVAILABLE', 1); return orig(s, o); };
    const N = 100; let ok = 0, typed = 0, other = 0, wrong = 0;
    await Promise.all(Array.from({ length: N }, async () => {
      try { const r = await getPerformance(Q, A, opts(a)); ok++; if (val(r, 'total_revenue') !== '350000.00') wrong++; }
      catch (e) { if (e instanceof DataProductError && e.code === 'SOURCE_UNAVAILABLE') typed++; else other++; }
    }));
    console.log(`[G2-15 load] 20% injected platform failures, ${N} reads: ok=${ok} typedFailures=${typed} other=${other} wrong=${wrong}`);
    assert.equal(wrong, 0); assert.equal(other, 0); assert.ok(typed > 0 && ok > 0, 'both outcomes occurred, so the test exercised failure handling');
    assert.equal(ok + typed, N);
  });
});
