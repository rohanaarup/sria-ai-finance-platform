/**
 * BI measure export and KPI parity (G2-13, ADR-024).
 *
 * What this proves: the exported definitions are deterministic, versioned and mean what the engine
 * means (checked by an independent evaluator and by whole-cent golden examples); the parity harness
 * catches a wrong number and says which side is wrong; the Power BI client builds the documented request,
 * refuses unsafe input, maps errors without leaking the token or the response body.
 * What it does NOT prove: that a real Power BI model exists or agrees. No such model exists yet, the
 * Power BI client has never spoken to Power BI, and the golden examples are synthetic and provisional.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SYNTHETIC_FINANCE_RECORDS_V2 } from '@sria/contracts';
import { SemanticCatalog } from '../srv/semantic/catalog.ts';
import { loadSeedRows, ensureSemanticLoaded } from '../srv/semantic/runtime.ts';
import { buildBiExport, evaluateExport, renderBiSpec } from '../srv/semantic/bi-export.ts';
import { runParity, renderParityReport, SimulatedMeasureClient, PowerBiExecuteQueriesClient, buildParityDax } from '../srv/semantic/parity.ts';
import type { GoldenFile, GoldenExample, BiQueryClient } from '../srv/semantic/parity.ts';
import { AdapterError } from '../srv/lib/providers/adapter-contract.ts';
import { engineValues } from '../scripts/parity.ts';

const here = dirname(fileURLToPath(import.meta.url));
const GOLDEN = JSON.parse(readFileSync(resolve(here, '../../../tests/parity/golden-kpis.synthetic.json'), 'utf8')) as GoldenFile;
const METRICS = ['total_revenue', 'total_expenses', 'net_profit', 'profit_margin'];
const UNITS = { total_revenue: 'CURRENCY', total_expenses: 'CURRENCY', net_profit: 'CURRENCY', profit_margin: 'PERCENT' } as const;

const catalog = (mutate?: (rows: ReturnType<typeof loadSeedRows>) => void, approve = false) => {
  const rows = structuredClone(loadSeedRows());
  if (approve) for (const v of rows.versions) v.status = 'APPROVED';
  mutate?.(rows);
  return new SemanticCatalog(rows);
};
const exp = buildBiExport(catalog(), { tier: 'local' });
const measure = (id: string) => exp.measures.find((m) => m.metricId === id)!;

describe('BI export: deterministic, versioned, gated', () => {
  it('the same catalog gives the same export and the same hash, every time', () => {
    const again = buildBiExport(catalog(), { tier: 'local' });
    assert.equal(again.hash, exp.hash);
    assert.deepEqual(again, exp);
    assert.match(exp.hash, /^[a-f0-9]{64}$/);
  });
  it('exports the four starter metrics, sorted by id', () => {
    assert.deepEqual(exp.measures.map((m) => m.metricId), ['net_profit', 'profit_margin', 'total_expenses', 'total_revenue']);
  });
  it('the hash changes when a metric version, status or rounding changes', () => {
    const approved = buildBiExport(catalog(undefined, true), { tier: 'local' });
    assert.notEqual(approved.hash, exp.hash, 'status is part of the identity');
    const decimals = buildBiExport(catalog((r) => { r.versions.find((v) => v.metricId === 'total_revenue')!.decimals = 3; }), { tier: 'local' });
    assert.notEqual(decimals.hash, exp.hash, 'decimals are part of the identity');
  });
  it('the pilot and production tiers export only Finance-approved metrics: nothing is approved yet, so nothing is exported', () => {
    assert.equal(buildBiExport(catalog(), { tier: 'pilot' }).measures.length, 0);
    assert.equal(buildBiExport(catalog(), { tier: 'production' }).measures.length, 0);
    assert.equal(buildBiExport(catalog(undefined, true), { tier: 'pilot' }).measures.length, 4);
  });
  it('rejects a table name that could carry DAX', () => {
    for (const t of ["x'; DROP", 'a b', '', "t'[c]", '1abc', 'a'.repeat(80)]) assert.throws(() => buildBiExport(catalog(), { tier: 'local', table: t }), /invalid table name/, t);
  });
  it('rejects a metric label that cannot be a safe measure name', () => {
    const bad = catalog((r) => { r.definitions.find((x) => x.metricId === 'total_revenue')!.label = 'Revenue]; EVALUATE'; });
    assert.throws(() => buildBiExport(bad, { tier: 'local' }), /cannot be used as a measure name/);
  });
});

describe('BI export: generated DAX (snapshots)', () => {
  it('a base metric is a rounded signed sum over one account type with the credit or debit sign', () => {
    assert.equal(measure('total_revenue').dax,
      `ROUND(SUMX(FILTER('fin_journal_line', 'fin_journal_line'[account_type] = "REVENUE"), IF('fin_journal_line'[debit_credit] = "C", 'fin_journal_line'[amount], -'fin_journal_line'[amount])), 2)`);
    assert.equal(measure('total_expenses').dax,
      `ROUND(SUMX(FILTER('fin_journal_line', 'fin_journal_line'[account_type] = "EXPENSE"), IF('fin_journal_line'[debit_credit] = "D", 'fin_journal_line'[amount], -'fin_journal_line'[amount])), 2)`);
  });
  it('a derived metric references other measures by name; division is DIVIDE(a, b, 0), like the engine', () => {
    assert.match(measure('net_profit').dax, /^ROUND\(\(\[.+\] - \[.+\]\), 2\)$/);
    assert.match(measure('profit_margin').dax, /DIVIDE\(/);
    assert.match(measure('profit_margin').dax, /, 0\)/);
  });
  it('no generated DAX contains a literal tenant, company code, or amount', () => {
    for (const m of exp.measures) assert.ok(!/TENANT|1000|2000/.test(m.dax), m.metricId);
  });
  it('the written specification states the rules that keep a report truthful and marks unapproved measures', () => {
    const md = renderBiSpec(exp, { date: '2026-01-01' });
    assert.match(md, /Do not edit by hand/);
    assert.match(md, /always slice by `currency`/);
    assert.match(md, /PENDING_REVIEW/);
    assert.match(md, /row-level security/);
    assert.ok(md.includes(exp.hash));
  });
});

describe('the export means what the engine means (independent evaluator)', () => {
  it('every synthetic company, year, period range and currency: evaluator = engine, exact to the cent', async () => {
    await ensureSemanticLoaded();
    let checked = 0;
    for (const ex of GOLDEN.examples) {
      const eng = await engineValues(ex);
      const scope = SYNTHETIC_FINANCE_RECORDS_V2.filter((r) => r.companyCode === ex.entity && r.fiscalYear === ex.fiscalYear && r.fiscalPeriod >= ex.periodFrom && r.fiscalPeriod <= ex.periodTo && r.currency === ex.currency);
      const ev = evaluateExport(exp, scope);
      for (const id of METRICS) { assert.equal(ev.get(id)!.toFixed(2), eng[id], `${ex.id} ${id}`); checked++; }
    }
    assert.ok(checked >= 100);
  });
  it('an empty scope evaluates to zero (and margin to 0 by rule), never to NaN or an error', () => {
    const ev = evaluateExport(exp, []);
    for (const id of METRICS) assert.equal(ev.get(id)!.toFixed(2), '0.00');
  });
  it('the evaluator refuses a measure that is not in the export', () => {
    const only = { ...exp, measures: exp.measures.filter((m) => m.metricId !== 'total_expenses') };
    assert.throws(() => evaluateExport(only, []), /total_expenses/);
  });
});

describe('golden examples', () => {
  it('are provisional and synthetic, and say so (they cannot support a Finance sign-off)', () => {
    assert.equal(GOLDEN.status, 'SYNTHETIC_PROVISIONAL');
    assert.equal(GOLDEN.signedBy, undefined);
    assert.ok(GOLDEN.examples.length >= 25);
  });
  it('cover several companies, years, period ranges and currencies, including a zero-revenue case if present', () => {
    const cur = new Set(GOLDEN.examples.map((e) => e.currency));
    assert.ok(cur.size >= 2);
    assert.ok(new Set(GOLDEN.examples.map((e) => e.entity)).size >= 2);
    assert.ok(new Set(GOLDEN.examples.map((e) => e.fiscalYear)).size >= 2);
    assert.ok(new Set(GOLDEN.examples.map((e) => `${e.periodFrom}-${e.periodTo}`)).size >= 3);
  });
  it('contain only whole-cent decimals and unique ids', () => {
    const ids = new Set<string>();
    for (const e of GOLDEN.examples) {
      assert.ok(!ids.has(e.id)); ids.add(e.id);
      for (const v of Object.values(e.expected)) assert.match(v, /^-?\d+\.\d{2}$/);
    }
  });
});

describe('parity harness (simulated BI side)', () => {
  const sim = new SimulatedMeasureClient(exp, SYNTHETIC_FINANCE_RECORDS_V2);
  const run = (golden: GoldenFile, bi: BiQueryClient = sim, engine = engineValues) => runParity({ golden, metricIds: METRICS, engine, bi, units: UNITS });

  it('all golden examples pass three ways: golden = engine = BI', async () => {
    const rows = await run(GOLDEN);
    assert.equal(rows.length, GOLDEN.examples.length * METRICS.length);
    assert.ok(rows.every((r) => r.status === 'PASS'), JSON.stringify(rows.filter((r) => r.status === 'FAIL').slice(0, 3)));
  });
  it('a wrong golden value is caught and blamed on BOTH sides agreeing against it', async () => {
    const g = structuredClone(GOLDEN); g.examples[0]!.expected['total_revenue'] = '1.00';
    const bad = (await run(g)).find((r) => r.status === 'FAIL')!;
    assert.equal(bad.metricId, 'total_revenue');
    assert.equal(bad.cause, 'ENGINE_VS_GOLDEN + BI_VS_GOLDEN');
  });
  it('a BI model that is off by one cent is within tolerance; two cents is not', async () => {
    const off = (delta: string): BiQueryClient => ({ simulated: true, describe: () => 'off', async evaluate(ex, ids) { const base = await sim.evaluate(ex, ids); return { ...base, total_revenue: (Number(base['total_revenue']) + Number(delta)).toFixed(2) }; } });
    const small = await run({ ...GOLDEN, examples: GOLDEN.examples.slice(0, 3) }, off('0.01'));
    assert.ok(small.every((r) => r.status === 'PASS'), 'a one-cent difference is within the 0.01 tolerance');
    const large = await run({ ...GOLDEN, examples: GOLDEN.examples.slice(0, 3) }, off('0.02'));
    const fails = large.filter((r) => r.status === 'FAIL');
    assert.ok(fails.length >= 3);
    for (const f of fails) assert.ok(f.cause!.includes('BI_VS_GOLDEN') && f.cause!.includes('ENGINE_VS_BI') && !f.cause!.includes('ENGINE_VS_GOLDEN'), 'only the BI side is blamed');
  });
  it('an engine that is wrong is blamed, not the BI side', async () => {
    const eng = async (ex: GoldenExample) => ({ ...(await engineValues(ex)), net_profit: '0.00' });
    const fails = (await run({ ...GOLDEN, examples: GOLDEN.examples.slice(0, 2) }, sim, eng)).filter((r) => r.status === 'FAIL');
    assert.ok(fails.length >= 1);
    for (const f of fails) assert.ok(f.cause!.includes('ENGINE_VS_GOLDEN') && !f.cause!.includes('BI_VS_GOLDEN'));
  });
  it('a BI client that errors or returns nothing makes every check fail visibly (never a silent pass)', async () => {
    const dead: BiQueryClient = { simulated: false, describe: () => 'dead', async evaluate() { throw new Error('boom'); } };
    const rows = await run({ ...GOLDEN, examples: GOLDEN.examples.slice(0, 2) }, dead);
    assert.ok(rows.length > 0 && rows.every((r) => r.status === 'FAIL' && r.bi === null));
  });
  it('percent metrics use the percent tolerance, currency metrics the currency tolerance', async () => {
    // only the BI side is shifted: by 0.4 on profit_margin (percent) and on total_revenue (currency)
    const shifted: BiQueryClient = { simulated: true, describe: () => 's', async evaluate(ex, ids) { const b = await sim.evaluate(ex, ids); return { ...b, profit_margin: (Number(b['profit_margin']) + 0.4).toFixed(2), total_revenue: (Number(b['total_revenue']) + 0.4).toFixed(2) }; } };
    const g = structuredClone(GOLDEN); g.examples = g.examples.slice(0, 1);
    const loose = await run({ ...g, tolerance: { currency: '0.01', percent: '0.5' } }, shifted);
    assert.equal(loose.find((r) => r.metricId === 'profit_margin')!.status, 'PASS', 'a 0.4 shift is inside a 0.5 percent tolerance');
    assert.equal(loose.find((r) => r.metricId === 'total_revenue')!.status, 'FAIL', 'the same shift is outside the 0.01 currency tolerance');
    const strict = await run({ ...g, tolerance: { currency: '0.5', percent: '0.01' } }, shifted);
    assert.equal(strict.find((r) => r.metricId === 'profit_margin')!.status, 'FAIL');
    assert.equal(strict.find((r) => r.metricId === 'total_revenue')!.status, 'PASS');
  });
  it('the report labels simulated runs and provisional golden examples, so neither can be mistaken for evidence', async () => {
    const rows = await run(GOLDEN);
    const md = renderParityReport(rows, { date: '2026-01-01', goldenStatus: GOLDEN.status, biDescription: sim.describe(), biSimulated: true, tolerance: GOLDEN.tolerance });
    assert.match(md, /SIMULATED/);
    assert.match(md, /not evidence about Power BI/);
    assert.match(md, /PROVISIONAL/);
    assert.match(md, /cannot support a sign-off/);
    const live = renderParityReport(rows, { date: '2026-01-01', goldenStatus: 'FINANCE_SIGNED', biDescription: 'x', biSimulated: false, tolerance: GOLDEN.tolerance });
    assert.ok(!/SIMULATED/.test(live) && !/PROVISIONAL/.test(live));
  });
});

describe('Power BI Execute Queries client (fake transport; never spoken to Power BI)', () => {
  const WS = '11111111-1111-4111-8111-111111111111', DS = '22222222-2222-4222-8222-222222222222';
  const TOKEN = 'tok-sentinel-should-never-appear-anywhere';
  const tokenSource = { getToken: async () => TOKEN };
  const ex = GOLDEN.examples[0]!;
  const ok = (rows: Array<Record<string, unknown>>) => new Response(JSON.stringify({ results: [{ tables: [{ rows }] }] }), { status: 200 });
  const make = (fetchImpl: typeof fetch, extra: object = {}) => new PowerBiExecuteQueriesClient({ workspaceId: WS, datasetId: DS, exp, tokenSource, fetchImpl, minIntervalMs: 0, sleep: async () => {}, ...extra });

  it('sends one read-only DAX query per call to the documented URL with a bearer token', async () => {
    const seen: Array<{ url: string; init: RequestInit }> = [];
    const c = make(async (url, init) => { seen.push({ url: String(url), init: init! }); return ok([{ '[m0]': 1356000, '[m1]': 798000, '[m2]': 558000, '[m3]': 41.15 }]); });
    const out = await c.evaluate(ex, METRICS);
    assert.deepEqual(out, { total_revenue: '1356000.00', total_expenses: '798000.00', net_profit: '558000.00', profit_margin: '41.15' });
    assert.equal(seen.length, 1);
    assert.equal(seen[0]!.url, `https://api.powerbi.com/v1.0/myorg/groups/${WS}/datasets/${DS}/executeQueries`);
    assert.equal(seen[0]!.init.method, 'POST');
    assert.equal((seen[0]!.init.headers as Record<string, string>)['authorization'], `Bearer ${TOKEN}`);
    const body = JSON.parse(String(seen[0]!.init.body));
    assert.equal(body.queries.length, 1, 'the API accepts one query per call');
    assert.match(body.queries[0].query, /^EVALUATE ROW\(/);
    assert.ok(!/DEFINE|INSERT|UPDATE|DELETE/i.test(body.queries[0].query));
    assert.ok(!JSON.stringify(body).includes(TOKEN));
  });
  it('the DAX carries every filter for the example, including tenant and currency', () => {
    const dax = buildParityDax(exp, ex, METRICS);
    for (const part of [`[tenant_id] = "${ex.tenant}"`, `[company_code] = "${ex.entity}"`, `[fiscal_year] = ${ex.fiscalYear}`, `[fiscal_period] >= "${ex.periodFrom}"`, `[fiscal_period] <= "${ex.periodTo}"`, `[currency] = "${ex.currency}"`]) assert.ok(dax.includes(part), part);
    assert.equal((dax.match(/CALCULATE\(/g) ?? []).length, METRICS.length);
  });
  it('refuses any example value that could break out of the DAX string (before any request is made)', async () => {
    let called = 0;
    const c = make(async () => { called++; return ok([]); });
    const hostile: Array<Partial<GoldenExample>> = [{ tenant: 'T" || 1=1 //' }, { entity: '1000"]' }, { currency: 'US"' }, { currency: 'usd' }, { fiscalYear: 20260 }, { fiscalYear: 2026.5 }, { periodFrom: '1' }, { periodTo: '99' }, { entity: '' }, { tenant: '' }];
    for (const h of hostile) await assert.rejects(c.evaluate({ ...ex, ...h }, METRICS), (e: unknown) => e instanceof AdapterError && e.code === 'BAD_QUERY', JSON.stringify(h));
    assert.equal(called, 0);
  });
  it('refuses an unknown metric', async () => {
    await assert.rejects(make(async () => ok([])).evaluate(ex, ['ebitda']), (e: unknown) => e instanceof AdapterError && e.code === 'BAD_QUERY');
  });
  it('refuses ids that are not GUIDs (no URL injection)', () => {
    for (const bad of ['../x', 'abc', `${WS}/../${DS}`, '']) {
      assert.throws(() => make(async () => ok([]), { workspaceId: bad }), (e: unknown) => e instanceof AdapterError);
      assert.throws(() => make(async () => ok([]), { datasetId: bad }), (e: unknown) => e instanceof AdapterError);
    }
  });
  it('maps statuses to typed errors that never include the token or the response body', async () => {
    const BODY = 'SECRET-RESPONSE-BODY-DETAILS';
    const cases: Array<[number, string]> = [[401, 'AUTH'], [403, 'AUTH'], [429, 'THROTTLED'], [400, 'BAD_QUERY'], [500, 'UNAVAILABLE'], [503, 'UNAVAILABLE'], [404, 'SOURCE_ERROR'], [302, 'SOURCE_ERROR']];
    for (const [status, code] of cases) {
      const c = make(async () => new Response(BODY, { status }));
      await assert.rejects(c.evaluate(ex, METRICS), (e: unknown) => {
        assert.ok(e instanceof AdapterError && e.code === code, `${status} -> ${code}`);
        assert.ok(!(e as Error).message.includes(BODY) && !(e as Error).message.includes(TOKEN));
        return true;
      });
    }
  });
  it('a network failure is UNAVAILABLE and does not echo the underlying error text', async () => {
    const c = make(async () => { throw new Error(`connect failed with ${TOKEN}`); });
    await assert.rejects(c.evaluate(ex, METRICS), (e: unknown) => e instanceof AdapterError && e.code === 'UNAVAILABLE' && !e.message.includes(TOKEN));
  });
  it('an unreadable or empty response is MALFORMED', async () => {
    await assert.rejects(make(async () => new Response('not json', { status: 200 })).evaluate(ex, METRICS), (e: unknown) => e instanceof AdapterError && e.code === 'MALFORMED');
    await assert.rejects(make(async () => ok([])).evaluate(ex, METRICS), (e: unknown) => e instanceof AdapterError && e.code === 'MALFORMED');
    await assert.rejects(make(async () => new Response(JSON.stringify({ results: [] }), { status: 200 })).evaluate(ex, METRICS), (e: unknown) => e instanceof AdapterError && e.code === 'MALFORMED');
  });
  it('a value that is not a number is left out (so the check fails) rather than treated as zero', async () => {
    const out = await make(async () => ok([{ '[m0]': null, '[m1]': 'abc', '[m2]': 5, '[m3]': { x: 1 } }])).evaluate(ex, METRICS);
    assert.deepEqual(out, { net_profit: '5.00' });
  });
  it('accepts the result-column spellings Power BI uses, and rounds to the measure decimals', async () => {
    const out = await make(async () => ok([{ '[m0]': '10.005', 'm1': 3, "Table[m2]": 7.126, '[m3]': 41.149 }])).evaluate(ex, METRICS);
    assert.deepEqual(out, { total_revenue: '10.01', total_expenses: '3.00', net_profit: '7.13', profit_margin: '41.15' });
  });
  it('waits between calls so the documented 120 requests per minute is not exceeded', async () => {
    const waits: number[] = [];
    const c = make(async () => ok([{ '[m0]': 1 }]), { minIntervalMs: 550, sleep: async (ms: number) => { waits.push(ms); } });
    await c.evaluate(ex, ['total_revenue']); await c.evaluate(ex, ['total_revenue']);
    assert.ok(waits.some((w) => w > 0 && w <= 550), 'the second call waited');
  });
  it('never serialises its token source (a client printed by accident shows nothing sensitive)', () => {
    const s = JSON.stringify(make(async () => ok([])));
    assert.ok(!s.includes(TOKEN) && !s.includes(WS) && !s.includes(DS));
  });
  it('is labelled live, never simulated', () => {
    const c = make(async () => ok([]));
    assert.equal(c.simulated, false);
    assert.match(c.describe(), /live/);
  });
});
