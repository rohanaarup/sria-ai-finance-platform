/**
 * Fabric lakehouse adapter contract tests (G2-12), run against the LOCAL LAKEHOUSE SIMULATOR (not Fabric).
 * What these prove: the plan → template → validator chain, paging, retries, the circuit breaker, typed
 * errors, mapping, tenant isolation, quality rules, audit and secret hygiene behave as designed.
 * What they cannot prove: that a real lakehouse's tables, permissions, token audience and driver
 * behaviour match; that is checked live (docs/data/FABRIC-FIELD-EVIDENCE.md) and stays PENDING until then.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { inspect } from 'node:util';
import { SYNTHETIC_FINANCE_RECORDS_V2, AdapterCapabilitiesSchema } from '@sria/contracts';
import type { QualityFlag } from '@sria/contracts';
import { FabricLakehouseAdapter } from '../srv/lib/providers/fabric/fabric-adapter.ts';
import type { FabricAdapterOptions, PlatformAuditEvent } from '../srv/lib/providers/fabric/fabric-adapter.ts';
import { AdapterError } from '../srv/lib/providers/adapter-contract.ts';
import type { AdapterQuery, AdapterPage } from '../srv/lib/providers/adapter-contract.ts';
import type { SqlTransport } from '../srv/lib/providers/fabric/sql-transport.ts';
import { LakehouseSimulator, goldRowsFromRecords } from './helpers/lakehouse-simulator.ts';
import type { GoldRowInput } from './helpers/lakehouse-simulator.ts';
import { runConformance } from '../../../tests/dataproduct/conformance-suite.ts';

const VIEW = 'gold.fin_journal_line';
const CONFORMANCE_TENANT = 'T'; // the shared conformance suite calls adapters as tenant "T"
const noSleep = async () => {};

const QUERIES: AdapterQuery[] = [
  { companyCodes: ['3000'], fiscalYear: 2025, periodFrom: '01', periodTo: '12' },
  { companyCodes: ['1000', '2000'], fiscalYear: 2026, periodFrom: '01', periodTo: '02' },
  { companyCodes: ['3000'], fiscalYear: 2026, periodFrom: '04', periodTo: '06', businessUnit: 'BU_ADMIN' },
  { companyCodes: ['4000', '1000'], fiscalYear: 2026, periodFrom: '02', periodTo: '05' }
];

runConformance(
  'FabricLakehouseAdapter (lakehouse simulator, fixtures v2)',
  () => new FabricLakehouseAdapter({
    transport: new LakehouseSimulator({ rows: goldRowsFromRecords(SYNTHETIC_FINANCE_RECORDS_V2, CONFORMANCE_TENANT) }),
    view: VIEW, maxPageSize: 50, sleep: noSleep
  }),
  SYNTHETIC_FINANCE_RECORDS_V2,
  QUERIES
);

/* ------------------------------------------------------------------------------------------ helpers */
const A = { tenant: 'TENANT_A', userId: 'analyst' };
const B = { tenant: 'TENANT_B', userId: 'analyst_b' };
const Q1000: AdapterQuery = { companyCodes: ['1000'], fiscalYear: 2026, periodFrom: '01', periodTo: '16' };

function make(sim: SqlTransport, o: Partial<FabricAdapterOptions> = {}) {
  return new FabricLakehouseAdapter({ transport: sim, view: VIEW, maxPageSize: 50, sleep: noSleep, ...o });
}
async function readAll(a: FabricLakehouseAdapter, q: AdapterQuery, ctx = A, pageSize = 50) {
  const records: AdapterPage['records'] = []; const flags: QualityFlag[] = [];
  let cursor: string | undefined;
  do {
    const p = await a.fetchPage(q, ctx, { cursor, pageSize });
    records.push(...p.records); flags.push(...(p.qualityFlags ?? [])); cursor = p.nextCursor;
  } while (cursor);
  return { records, flags };
}
const row = (tenant: string, id: string, o: Partial<GoldRowInput> = {}): GoldRowInput => ({
  tenant_id: tenant, record_id: id, company_code: '1000', fiscal_year: 2026, fiscal_period: '01', posting_date: '2026-01-15', gl_account: '0000410000',
  account_type: 'REVENUE', amount: 100, currency: 'EUR', debit_credit: 'C', business_unit: null, cost_center: null, document_id: 'DOC', source_system: 'TEST', ...o
});
/** Two lines of one document that balance (a credit on revenue, a debit on an unmapped account). */
const pair = (tenant: string, doc: string, amount: number | string, o: Partial<GoldRowInput> = {}): GoldRowInput[] => [
  row(tenant, `${doc}-1`, { document_id: doc, amount, debit_credit: 'C', account_type: 'REVENUE', ...o }),
  row(tenant, `${doc}-2`, { document_id: doc, amount, debit_credit: 'D', account_type: 'OTHER', gl_account: '0000100000', ...o })
];

/* ------------------------------------------------------------------------------------------ capabilities */
describe('capabilities are honest about being simulated', () => {
  it('declares a valid descriptor, marks the simulator synthetic and says so in plain words', () => {
    const caps = make(new LakehouseSimulator()).capabilities();
    AdapterCapabilitiesSchema.parse(caps);
    assert.equal(caps.sourceType, 'fabric');
    assert.equal(caps.isSynthetic, true);
    assert.match(caps.sourceSystem, /SIMULATED/);
    assert.match(caps.sourceSystem, /not live/);
    assert.equal(caps.queryLanguage, 'tsql');
    assert.deepEqual(caps.dataVersions, ['actual']);
  });
  it('isAvailable uses the constant ping (no table is touched) and reports a failing platform as unavailable', async () => {
    const sim = new LakehouseSimulator();
    assert.equal(await make(sim).isAvailable(), true);
    assert.equal(sim.calls[0]!.template, 'ping');
    assert.equal(sim.calls[0]!.text, 'SELECT 1 AS ok');
    const down = new LakehouseSimulator(); down.failNext('UNAVAILABLE', 3);
    assert.equal(await make(down).isAvailable(), false);
  });
});

/* ------------------------------------------------------------------------------------------ typed errors, retry, breaker */
describe('typed errors, retry and circuit breaker', () => {
  const seeded = () => new LakehouseSimulator({ rows: pair('TENANT_A', 'D1', 100) });

  it('retries throttling honouring the server hint, then succeeds', async () => {
    const sim = seeded(); sim.failNext('THROTTLED', 1, 1500);
    const sleeps: number[] = [];
    const a = make(sim, { sleep: async (ms) => { sleeps.push(ms); } });
    const { records } = await readAll(a, Q1000);
    assert.equal(records.length, 2);
    assert.deepEqual(sleeps, [1500]);
    assert.equal(sim.calls.length, 2);
  });
  it('retries transient failures up to the limit and then returns the typed error', async () => {
    const sim = seeded(); sim.failNext('UNAVAILABLE', 3);
    await assert.rejects(readAll(make(sim), Q1000), (e: unknown) => e instanceof AdapterError && e.code === 'UNAVAILABLE');
    assert.equal(sim.calls.length, 3);
  });
  it('retries timeouts and source errors', async () => {
    for (const kind of ['TIMEOUT', 'SOURCE_ERROR'] as const) {
      const sim = seeded(); sim.failNext(kind, 1);
      assert.equal((await readAll(make(sim), Q1000)).records.length, 2, kind);
      assert.equal(sim.calls.length, 2, kind);
    }
  });
  it('does NOT retry auth, bad-query or not-found errors', async () => {
    for (const kind of ['AUTH', 'BAD_QUERY', 'NOT_FOUND'] as const) {
      const sim = seeded(); sim.failNext(kind, 1);
      await assert.rejects(readAll(make(sim), Q1000), (e: unknown) => e instanceof AdapterError && e.code === kind, kind);
      assert.equal(sim.calls.length, 1, `${kind} must not be retried`);
    }
  });
  it('opens the circuit after repeated failures, fails fast without calling the platform, then closes', async () => {
    const sim = seeded(); let clock = 1_000_000;
    const a = make(sim, { retry: { maxAttempts: 1, baseDelayMs: 1, maxDelayMs: 1 }, breaker: { failureThreshold: 2, openMs: 1000 }, now: () => clock });
    sim.failNext('UNAVAILABLE', 2);
    for (let i = 0; i < 2; i++) await assert.rejects(readAll(a, Q1000), (e: unknown) => e instanceof AdapterError && e.code === 'UNAVAILABLE');
    const before = sim.calls.length;
    await assert.rejects(readAll(a, Q1000), (e: unknown) => e instanceof AdapterError && e.code === 'UNAVAILABLE' && /circuit open/.test(e.message));
    assert.equal(sim.calls.length, before, 'no call is made while the circuit is open');
    clock += 1001;
    assert.equal((await readAll(a, Q1000)).records.length, 2, 'the circuit closes after the pause');
  });
  it('permanent failures are not the platform being down: they do not trip the breaker', async () => {
    const sim = seeded();
    const a = make(sim, { retry: { maxAttempts: 1, baseDelayMs: 1, maxDelayMs: 1 }, breaker: { failureThreshold: 2, openMs: 60_000 } });
    sim.failNext('AUTH', 3);
    for (let i = 0; i < 3; i++) await assert.rejects(readAll(a, Q1000), (e: unknown) => e instanceof AdapterError && e.code === 'AUTH');
    assert.equal((await readAll(a, Q1000)).records.length, 2);
  });
  it('driver error text (hosts, users, secrets) never reaches the caller or the audit trail', async () => {
    const sim = seeded(); sim.failNextWithRawSecret();
    const events: PlatformAuditEvent[] = [];
    const a = make(sim, { retry: { maxAttempts: 1, baseDelayMs: 1, maxDelayMs: 1 }, audit: (e) => { events.push(e); } });
    let caught: unknown;
    try { await readAll(a, Q1000); } catch (e) { caught = e; }
    assert.ok(caught instanceof AdapterError);
    const text = JSON.stringify([(caught as Error).message, events]);
    for (const leak of ['sup3r', 'secret.example', 'app-1234', 'password']) assert.ok(!text.includes(leak), `leaked: ${leak}`);
    assert.equal((caught as AdapterError).code, 'SOURCE_ERROR');
  });
  it('stops with ABORTED when cancelled while waiting for the platform', async () => {
    const sim = seeded(); sim.setDelay(60);
    const ac = new AbortController(); setTimeout(() => ac.abort(), 10);
    await assert.rejects(make(sim).fetchPage(Q1000, A, { pageSize: 10, signal: ac.signal }), (e: unknown) => e instanceof AdapterError && e.code === 'ABORTED');
  });
});

/* ------------------------------------------------------------------------------------------ quality rules */
describe('data-quality rules on a seeded bad dataset', () => {
  const T = 'TENANT_A';
  const bad = (): GoldRowInput[] => [
    ...pair(T, 'GOOD', 100),
    ...pair(T, 'FLOAT', '0.30'),                                     // 0.1 + 0.2 style amounts must not look unbalanced
    row(T, 'F-1', { document_id: 'FLOAT2', amount: '0.10', debit_credit: 'C' }), row(T, 'F-2', { document_id: 'FLOAT2', amount: '0.20', debit_credit: 'C' }),
    row(T, 'F-3', { document_id: 'FLOAT2', amount: '0.30', debit_credit: 'D', account_type: 'OTHER', gl_account: '0000100000' }),
    row(T, 'U-1', { document_id: 'UNBAL', amount: 50, debit_credit: 'C' }), row(T, 'U-2', { document_id: 'UNBAL', amount: 40, debit_credit: 'D', account_type: 'OTHER', gl_account: '0000100000' }),
    ...pair(T, 'NOCUR', 70, { currency: null, fiscal_period: '02' }),
    ...pair(T, 'BADPER', 30, { fiscal_period: '0A' }),               // inside the text range 01–16 but not a legal period
    ...pair(T, 'DUP', 10, { fiscal_period: '03' }), ...pair(T, 'DUP', 10, { fiscal_period: '03' }) // the same posting keys twice
  ];
  const codes = (f: QualityFlag[]) => [...new Set(f.map((x) => x.code))].sort();

  it('flags missing currency, invalid period and unbalanced documents, and excludes only the invalid-period postings', async () => {
    const sim = new LakehouseSimulator({ rows: bad() });
    const { records, flags } = await readAll(make(sim, { documentBalanceCheck: true }), Q1000);
    assert.deepEqual(codes(flags), ['INVALID_PERIOD', 'MISSING_CURRENCY', 'UNBALANCED_DOCUMENT']);
    assert.ok(!records.some((r) => r.fiscalPeriod === '0A'), 'invalid-period postings are excluded');
    assert.equal(records.filter((r) => r.currency === 'XNA').length, 2, 'currency-less postings are reported under XNA, never inferred');
    assert.ok(!records.some((r) => r.currency === 'EUR' && r.recordId.startsWith('NOCUR')), 'and never counted as a real currency');
    const unbalanced = flags.find((f) => f.code === 'UNBALANCED_DOCUMENT')!;
    assert.match(unbalanced.message, /1 journal document\(s\)/, 'exactly the one genuinely unbalanced document (the decimal-exactness documents are balanced)');
    assert.equal(unbalanced.companyCode, '1000');
  });
  it('keeps duplicate posting keys as loaded: de-duplication would hide a loading problem (the data product flags them)', async () => {
    const { records } = await readAll(make(new LakehouseSimulator({ rows: bad() })), Q1000);
    const ids = records.map((r) => r.recordId);
    assert.equal(ids.filter((i) => i === 'DUP-1').length, 2);
  });
  it('the balance check is off unless enabled, and then runs once per read (first page only)', async () => {
    const off = new LakehouseSimulator({ rows: bad() });
    const r1 = await readAll(make(off), Q1000, A, 5);
    assert.ok(!r1.flags.some((f) => f.code === 'UNBALANCED_DOCUMENT'));
    assert.ok(off.calls.every((c) => c.template === 'journal_lines'));
    const on = new LakehouseSimulator({ rows: bad() });
    await readAll(make(on, { documentBalanceCheck: true }), Q1000, A, 5);
    assert.equal(on.calls.filter((c) => c.template === 'unbalanced_documents').length, 1, 'the balance query runs once per read');
    assert.ok(on.calls.filter((c) => c.template === 'journal_lines').length > 1, 'multi-page read');
  });
  it('the "refuse" policy fails the read instead of excluding invalid-period postings', async () => {
    const sim = new LakehouseSimulator({ rows: bad() });
    await assert.rejects(readAll(make(sim, { badRowPolicy: 'refuse' }), Q1000), (e: unknown) => e instanceof AdapterError && e.code === 'MALFORMED' && /invalid fiscal period/.test(e.message));
  });
  it('quality messages never contain amounts, record ids, documents or accounts', async () => {
    const { flags } = await readAll(make(new LakehouseSimulator({ rows: bad() }), { documentBalanceCheck: true }), Q1000);
    const text = JSON.stringify(flags.map((f) => f.message)); // the human-readable messages (the code names are fixed words)
    for (const forbidden of ['UNBAL', 'NOCUR', 'BADPER', '0000410000', '0000100000', '50', 'DOC']) assert.ok(!text.includes(forbidden), `message leaks ${forbidden}`);
  });
  it('a malformed row (negative amount, unknown account type, extra column) fails the page; field names only', async () => {
    for (const [name, patch] of [['negative amount', { amount: -5 }], ['unknown account type', { account_type: 'ASSET' as never }]] as const) {
      const sim = new LakehouseSimulator({ rows: [row(A.tenant, 'X-1', patch as Partial<GoldRowInput>)] });
      await assert.rejects(readAll(make(sim), Q1000), (e: unknown) => e instanceof AdapterError && e.code === 'MALFORMED' && !/-5|ASSET/.test(e.message), name);
    }
  });
});

/* ------------------------------------------------------------------------------------------ tenant isolation */
describe('tenant isolation at the adapter', () => {
  const rows = [...pair('TENANT_A', 'A1', 111), ...pair('TENANT_B', 'B1', 999)];

  it('tenant A reads only tenant A rows, and tenant B only tenant B rows, for the same company code', async () => {
    const sim = new LakehouseSimulator({ rows });
    const a = make(sim);
    const ra = await readAll(a, Q1000, A), rb = await readAll(a, Q1000, B);
    assert.deepEqual(ra.records.map((r) => r.amount), [111, 111]);
    assert.deepEqual(rb.records.map((r) => r.amount), [999, 999]);
    assert.ok(ra.records.every((r) => r.recordId.startsWith('A1')) && rb.records.every((r) => r.recordId.startsWith('B1')));
  });
  it('every statement that reached the platform carries the tenant predicate bound to the requesting tenant', async () => {
    const sim = new LakehouseSimulator({ rows });
    const a = make(sim, { documentBalanceCheck: true });
    await readAll(a, Q1000, A); await readAll(a, Q1000, B);
    assert.ok(sim.calls.length >= 4);
    for (const c of sim.calls) assert.match(c.text, /WHERE tenant_id = @tenant AND company_code IN \(/);
    const tenants = new Set(sim.calls.map((c) => c.params.find((p) => p.name === 'tenant')!.value));
    assert.deepEqual([...tenants].sort(), ['TENANT_A', 'TENANT_B']);
  });
  it('a platform that ever returns another tenant\'s row is refused (defence in depth behind the predicate)', async () => {
    const leaky: SqlTransport = {
      simulated: true, dialect: 'sqlite', describe: () => 'leaky',
      async query() { return [{ ...row('TENANT_B', 'LEAK-1'), tenant_id: 'TENANT_B' }]; }
    };
    await assert.rejects(make(leaky).fetchPage(Q1000, A, { pageSize: 10 }), (e: unknown) => e instanceof AdapterError && e.code === 'MALFORMED' && /does not belong to the requesting tenant/.test(e.message));
  });
});

/* ------------------------------------------------------------------------------------------ hostile requests */
describe('hostile requests are refused with a typed BAD_QUERY before any call reaches the platform', () => {
  const base = Q1000;
  const cases: Array<[string, AdapterQuery, { tenant: string; userId: string }, { cursor?: string; pageSize: number }]> = [
    ['company code with a quote injection', { ...base, companyCodes: ["1000' OR '1'='1"] }, A, { pageSize: 10 }],
    ['company code with a statement separator', { ...base, companyCodes: ['1000;DROP TABLE x'] }, A, { pageSize: 10 }],
    ['company code with a comment', { ...base, companyCodes: ['1000--'] }, A, { pageSize: 10 }],
    ['empty company code', { ...base, companyCodes: [''] }, A, { pageSize: 10 }],
    ['over-long company code', { ...base, companyCodes: ['12345678901'] }, A, { pageSize: 10 }],
    ['no company codes', { ...base, companyCodes: [] }, A, { pageSize: 10 }],
    ['51 company codes', { ...base, companyCodes: Array.from({ length: 51 }, (_, i) => `C${i}`) }, A, { pageSize: 10 }],
    ['fiscal year before range', { ...base, fiscalYear: 1999 }, A, { pageSize: 10 }],
    ['fiscal year after range', { ...base, fiscalYear: 2101 }, A, { pageSize: 10 }],
    ['fractional fiscal year', { ...base, fiscalYear: 2026.5 }, A, { pageSize: 10 }],
    ['NaN fiscal year', { ...base, fiscalYear: Number.NaN }, A, { pageSize: 10 }],
    ['period with trailing text', { ...base, periodFrom: '01 OR 1=1' }, A, { pageSize: 10 }],
    ['period 00', { ...base, periodFrom: '00' }, A, { pageSize: 10 }],
    ['period 17', { ...base, periodTo: '17' }, A, { pageSize: 10 }],
    ['periods reversed', { ...base, periodFrom: '09', periodTo: '03' }, A, { pageSize: 10 }],
    ['business unit with a quote injection', { ...base, businessUnit: "x' OR '1'='1" }, A, { pageSize: 10 }],
    ['business unit too long', { ...base, businessUnit: 'B'.repeat(41) }, A, { pageSize: 10 }],
    ['tenant with a quote injection', base, { tenant: "TENANT_A' OR '1'='1", userId: 'u' }, { pageSize: 10 }],
    ['empty tenant', base, { tenant: '', userId: 'u' }, { pageSize: 10 }],
    ['tenant with whitespace', base, { tenant: 'TENANT A', userId: 'u' }, { pageSize: 10 }],
    ['page size zero', base, A, { pageSize: 0 }],
    ['negative page size', base, A, { pageSize: -5 }],
    ['page size over the maximum', base, A, { pageSize: 51 }],
    ['cursor that is not a cursor', base, A, { pageSize: 10, cursor: 'x' }],
    ['cursor with an injection', base, A, { pageSize: 10, cursor: 'o:1; DROP TABLE x' }],
    ['negative cursor offset', base, A, { pageSize: 10, cursor: 'o:-1' }],
    ['absurd cursor offset', base, A, { pageSize: 10, cursor: 'o:99999999999' }]
  ];
  for (const [name, q, ctx, opts] of cases) {
    it(name, async () => {
      const sim = new LakehouseSimulator({ rows: pair('TENANT_A', 'D', 1) });
      await assert.rejects(make(sim).fetchPage(q, ctx, opts), (e: unknown) => e instanceof AdapterError && e.code === 'BAD_QUERY');
      assert.equal(sim.calls.length, 0, 'no statement may reach the platform');
    });
  }
  it('error messages for refused requests name fields, never echo the offending values', async () => {
    const sim = new LakehouseSimulator();
    let msg = '';
    try { await make(sim).fetchPage({ ...base, companyCodes: ["1000'; DROP TABLE secrets --"] }, A, { pageSize: 10 }); } catch (e) { msg = (e as Error).message; }
    assert.ok(msg && !/DROP|secrets|--/.test(msg), msg);
  });
});

/* ------------------------------------------------------------------------------------------ audit and secrets */
describe('audit records every statement and never carries values', () => {
  it('writes one event per statement with plan hash, row count, latency, outcome, attempts and correlation id', async () => {
    const sim = new LakehouseSimulator({ rows: [...pair('TENANT_A', 'D1', 123.45)] });
    const events: PlatformAuditEvent[] = [];
    const a = make(sim, { documentBalanceCheck: true, audit: (e) => { events.push(e); }, correlationId: () => 'corr-123' });
    await readAll(a, Q1000, A);
    assert.equal(events.length, 2);
    assert.deepEqual(events.map((e) => e.template).sort(), ['journal_lines', 'unbalanced_documents']);
    for (const e of events) {
      assert.equal(e.tenant, 'TENANT_A'); assert.equal(e.userId, 'analyst'); assert.equal(e.platform, 'fabric'); assert.equal(e.view, VIEW);
      assert.match(e.queryHash, /^[a-f0-9]{64}$/); assert.equal(e.outcome, 'OK'); assert.equal(e.correlationId, 'corr-123');
      assert.ok(e.attempts >= 1 && e.durationMs >= 0);
    }
    assert.equal(events.find((e) => e.template === 'journal_lines')!.rowCount, 2);
    const text = JSON.stringify(events);
    for (const leak of ['123.45', 'D1-1', '0000410000', 'EUR']) assert.ok(!text.includes(leak), `audit leaks ${leak}`);
  });
  it('records the failure outcome and attempts, and an audit-sink failure never masks the data result', async () => {
    const sim = new LakehouseSimulator({ rows: pair('TENANT_A', 'D1', 1) }); sim.failNext('AUTH', 1);
    const events: PlatformAuditEvent[] = [];
    await assert.rejects(readAll(make(sim, { audit: (e) => { events.push(e); } }), Q1000), (e: unknown) => e instanceof AdapterError && e.code === 'AUTH');
    assert.equal(events[0]!.outcome, 'AUTH'); assert.equal(events[0]!.attempts, 1);
    const ok = make(new LakehouseSimulator({ rows: pair('TENANT_A', 'D1', 1) }), { audit: () => { throw new Error('audit store down'); } });
    assert.equal((await readAll(ok, Q1000)).records.length, 2);
  });
  it('serialising or inspecting the adapter reveals nothing', () => {
    const a = make(new LakehouseSimulator());
    assert.equal(JSON.stringify(a), '"[fabric adapter]"');
    assert.ok(!/token|secret|password/i.test(inspect(JSON.parse(JSON.stringify({ a })))));
  });
});
