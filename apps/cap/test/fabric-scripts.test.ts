/**
 * Discovery, gold reconciliation and the seed export (G2-12). All runs here use the LAKEHOUSE SIMULATOR
 * and say so: they prove the scripts' logic, not the behaviour of a real Fabric tenant.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SYNTHETIC_FINANCE_RECORDS_V2, GoldJournalLineRowSchema } from '@sria/contracts';
import type { FinanceRecord } from '@sria/contracts';
import { FabricLakehouseAdapter } from '../srv/lib/providers/fabric/fabric-adapter.ts';
import { buildSchemaDiscovery } from '../srv/dataproduct/platform/query-builder.ts';
import { validateStatement, QueryPolicyError } from '../srv/dataproduct/platform/query-validator.ts';
import { LakehouseSimulator, goldRowsFromRecords } from './helpers/lakehouse-simulator.ts';
import { columnsFromRows, compareColumns, runLiveChecks, renderFabricEvidence, CONTRACT_COLUMNS } from '../scripts/fabric-discover.ts';
import { parseReferenceCsv, referenceFromRecords, referenceCsv, reconcileGold, renderGoldLog, readGold, totalsByGroup } from '../scripts/reconcile-gold.ts';
import { goldSeedCsv } from '../scripts/export-gold-seed.ts';

const here = dirname(fileURLToPath(import.meta.url));
const CAP = resolve(here, '..');
const VIEW = 'gold.fin_journal_line';
const TENANT = 'TENANT_A';
const adapterOver = (sim: LakehouseSimulator) => new FabricLakehouseAdapter({ transport: sim, view: VIEW, maxPageSize: 100, sleep: async () => {} });
const seeded = () => new LakehouseSimulator({ rows: goldRowsFromRecords(SYNTHETIC_FINANCE_RECORDS_V2, TENANT) });

describe('fabric-discover: column evidence', () => {
  it('reads the gold view\'s columns from the catalog statement and finds every contract column', async () => {
    const sim = seeded();
    const rows = await sim.query(buildSchemaDiscovery(VIEW, 'sqlite'), { timeoutMs: 1000 });
    const cols = columnsFromRows(rows);
    const cmp = compareColumns(cols);
    assert.deepEqual(cmp.missing, []); assert.deepEqual(cmp.extra, []);
    assert.equal(cmp.present.length, CONTRACT_COLUMNS.length);
    const { md, ok } = renderFabricEvidence(cols, { view: VIEW, source: 'test', date: '2026-12-03', simulated: true });
    assert.ok(ok); assert.match(md, /SIMULATED: this run used the local lakehouse simulator\. It is NOT evidence about a real Fabric tenant/);
    assert.match(md, /Every contract column is present/);
  });
  it('reports missing and extra columns and fails', () => {
    const cols = columnsFromRows([{ COLUMN_NAME: 'tenant_id', DATA_TYPE: 'varchar', IS_NULLABLE: 'NO' }, { COLUMN_NAME: 'record_id', DATA_TYPE: 'varchar', IS_NULLABLE: 'YES' }, { COLUMN_NAME: 'salary', DATA_TYPE: 'int', IS_NULLABLE: 'YES' }]);
    const { md, ok } = renderFabricEvidence(cols, { view: VIEW, source: 'test', date: '2026-12-03', simulated: false });
    assert.equal(ok, false);
    assert.match(md, /\*\*Missing contract columns \(\d+\)/); assert.match(md, /Other columns in the view \(not read by the adapter\): salary/);
    assert.match(md, /LIVE run against a real lakehouse/);
  });
  it('the catalog statement is exact text, takes only a schema and a table, and any alteration is refused', () => {
    const s = buildSchemaDiscovery(VIEW, 'tsql');
    validateStatement(s, { expectedTenant: '', allowedView: VIEW });
    const refuse = (mut: (x: typeof s) => void) => { const c = structuredClone(s); mut(c); assert.throws(() => validateStatement(c, { expectedTenant: '', allowedView: VIEW }), (e: unknown) => e instanceof QueryPolicyError && e.rule === 'discovery'); };
    refuse((c) => { c.text += ' OR 1=1'; });
    refuse((c) => { c.text = c.text.replace('INFORMATION_SCHEMA.COLUMNS', 'sys.sql_logins'); });
    refuse((c) => { c.params.push({ name: 'x', type: 'string', value: 'y' }); });
    refuse((c) => { c.params[0]!.value = "gold'; DROP TABLE x"; });
    assert.throws(() => buildSchemaDiscovery("gold.x'; --", 'tsql'));
  });
  it('the contract column list is the gold row schema', () => { assert.deepEqual([...CONTRACT_COLUMNS].sort(), Object.keys(GoldJournalLineRowSchema.shape).sort()); });
});

describe('fabric-discover: read-only live checks (against the simulator)', () => {
  it('passes on a healthy lakehouse and prints counts only', async () => {
    const checks = await runLiveChecks(adapterOver(seeded()), { tenant: TENANT, company: '1000', year: 2026 });
    assert.equal(checks.length, 4);
    assert.ok(checks.every((c) => c.ok), JSON.stringify(checks));
    assert.match(checks[1]!.detail, /\d+ row\(s\) returned/);
    const { md, ok } = renderFabricEvidence(columnsFromRows([]), { view: VIEW, source: 'sim', date: 'd', simulated: true }, checks);
    assert.match(md, /All checks passed on the SIMULATOR only: the live criterion stays PENDING/); assert.equal(ok, false, 'no columns were supplied, so the run cannot be ok');
    assert.ok(!/\d{5,}\.\d{2}/.test(JSON.stringify(checks)), 'no amounts are printed');
  });
  it('fails loudly when the platform leaks another tenant\'s rows (isolation check)', async () => {
    const leaky = { simulated: true, dialect: 'sqlite' as const, describe: () => 'leaky', async query() { return goldRowsFromRecords(SYNTHETIC_FINANCE_RECORDS_V2.slice(0, 2), 'NO_SUCH_TENANT_FOR_DISCOVERY'); } };
    const checks = await runLiveChecks(new FabricLakehouseAdapter({ transport: leaky as never, view: VIEW }), { tenant: TENANT, company: '1000', year: 2026 });
    assert.ok(checks.some((c) => !c.ok), JSON.stringify(checks));
  });
  it('reports an unreachable platform and an authorisation failure as failed checks, not crashes', async () => {
    const sim = seeded(); sim.failNext('UNAVAILABLE', 9);
    const down = await runLiveChecks(new FabricLakehouseAdapter({ transport: sim, view: VIEW, sleep: async () => {}, retry: { maxAttempts: 1, baseDelayMs: 1, maxDelayMs: 1 } }), { tenant: TENANT, company: '1000', year: 2026 });
    assert.equal(down[0]!.ok, false);
    const sim2 = seeded(); sim2.failNext('AUTH', 9);
    const denied = await runLiveChecks(adapterOver(sim2), { tenant: TENANT, company: '1000', year: 2026 });
    assert.ok(denied.some((c) => !c.ok && /\[AUTH\]/.test(c.detail)));
  });
});

describe('reconcile-gold', () => {
  const entities = ['1000', '2000', '3000', '4000'];
  const goldOf = (sim: LakehouseSimulator) => readGold(adapterOver(sim), { tenant: TENANT, entities, year: 2026 });
  const ref = () => referenceFromRecords(SYNTHETIC_FINANCE_RECORDS_V2.filter((r) => r.fiscalYear === 2026));

  it('every group matches when gold equals the independent reference, and the report says SIMULATED', async () => {
    const gold = await goldOf(seeded());
    const rows = reconcileGold(gold, ref());
    assert.ok(rows.length >= 8 && rows.every((r) => r.status === 'MATCH'), JSON.stringify(rows.filter((r) => r.status !== 'MATCH')));
    const md = renderGoldLog(rows, { date: '2026-12-03', simulated: true, source: 'sim', reference: 'fixtures' });
    assert.match(md, /SIMULATED \(local lakehouse simulator, not Fabric\)/); assert.match(md, /NOT a live reconciliation/); assert.match(md, /A live run against the Finance reference is still required/);
  });
  it('a one-cent difference in a single posting is caught for exactly that group', async () => {
    const rows = goldRowsFromRecords(SYNTHETIC_FINANCE_RECORDS_V2, TENANT);
    const i = rows.findIndex((r) => r.company_code === '3000' && r.fiscal_year === 2026 && r.account_type === 'REVENUE' && r.debit_credit === 'C');
    assert.ok(i >= 0, 'test data has a 2026 revenue credit for company 3000');
    rows[i] = { ...rows[i]!, amount: Number(rows[i]!.amount) + 0.01 };
    const result = reconcileGold(await goldOf(new LakehouseSimulator({ rows })), ref());
    const bad = result.filter((r) => r.status !== 'MATCH');
    assert.equal(bad.length, 1);
    assert.deepEqual([bad[0]!.companyCode, bad[0]!.accountGroup, bad[0]!.status, bad[0]!.creditDiff, bad[0]!.debitDiff], ['3000', 'REVENUE', 'MISMATCH', '0.01', '0.00']);
    assert.match(renderGoldLog(result, { date: 'd', simulated: false, source: 's', reference: 'r' }), /LIVE\n[\s\S]*Every difference must be explained and closed/);
  });
  it('postings loaded twice, missing groups and a different currency are reported as such', async () => {
    const base = goldRowsFromRecords(SYNTHETIC_FINANCE_RECORDS_V2, TENANT);
    const doubled = new LakehouseSimulator({ rows: [...base, base.find((r) => r.company_code === '2000' && r.account_type === 'REVENUE')!] });
    const r1 = reconcileGold(await goldOf(doubled), ref());
    assert.deepEqual(r1.filter((r) => r.status === 'MISMATCH').map((r) => [r.companyCode, r.accountGroup]), [['2000', 'REVENUE']]);
    const noGold = reconcileGold((await goldOf(seeded())).filter((r) => r.companyCode !== '4000'), ref());
    assert.ok(noGold.some((r) => r.companyCode === '4000' && r.status === 'MISSING_IN_GOLD'));
    const noRef = reconcileGold(await goldOf(seeded()), ref().filter((r) => r.companyCode !== '4000'));
    assert.ok(noRef.some((r) => r.companyCode === '4000' && r.status === 'MISSING_IN_REFERENCE'));
    const eurAsUsd = (await goldOf(seeded())).map((r) => r.companyCode === '3000' ? { ...r, currency: 'USD' } : r);
    const cur = reconcileGold(eurAsUsd, ref());
    assert.ok(cur.some((r) => r.companyCode === '3000' && r.currency === 'EUR' && r.status === 'MISSING_IN_GOLD') && cur.some((r) => r.companyCode === '3000' && r.currency === 'USD' && r.status === 'MISSING_IN_REFERENCE'));
  });
  it('decimal sums are exact (0.1 + 0.2 style amounts reconcile to the cent)', () => {
    const recs: FinanceRecord[] = ['0.10', '0.20'].map((a, i) => ({ recordId: `R${i}`, companyCode: '1000', fiscalYear: 2026, fiscalPeriod: '01', postingDate: '2026-01-01', glAccount: '410000', accountType: 'REVENUE' as const, amount: Number(a), currency: 'EUR', debitCredit: 'C' as const }));
    const t = [...totalsByGroup(recs).values()][0]!;
    assert.equal(t.credit.toFixed(2), '0.30');
    const rows = reconcileGold(recs, [{ companyCode: '1000', fiscalYear: 2026, accountGroup: 'REVENUE', currency: 'EUR', debitTotal: '0.00', creditTotal: '0.30' }]);
    assert.equal(rows[0]!.status, 'MATCH');
  });
  it('the exported reference CSV parses and reconciles the seeded gold layer exactly (the path used for a live check of the seed)', async () => {
    const csv = referenceCsv(referenceFromRecords(SYNTHETIC_FINANCE_RECORDS_V2.filter((r) => r.fiscalYear === 2026)));
    const rows = reconcileGold(await goldOf(seeded()), parseReferenceCsv(csv));
    assert.ok(rows.length >= 8 && rows.every((r) => r.status === 'MATCH'));
  });
  it('the reference CSV is validated (header, columns, groups, decimals)', () => {
    const ok = 'companyCode;fiscalYear;accountGroup;currency;debitTotal;creditTotal\n1000;2026;REVENUE;EUR;0.00;150000.00\n';
    assert.equal(parseReferenceCsv(ok)[0]!.creditTotal, '150000.00');
    for (const bad of ['a;b\n1;2', ok.replace('REVENUE', 'ASSET'), ok.replace('150000.00', '150,000.00'), ok.replace('EUR', 'euro'), ok.replace('2026', '26'), ok.replace('0.00;150000.00', '-1.00;5')]) assert.throws(() => parseReferenceCsv(bad));
  });
});

describe('seed export', () => {
  it('writes every synthetic record in gold-contract column order, with the tenant id, and round-trips exactly', () => {
    const csv = goldSeedCsv(SYNTHETIC_FINANCE_RECORDS_V2, TENANT);
    const lines = csv.trim().split('\n');
    assert.equal(lines.length, SYNTHETIC_FINANCE_RECORDS_V2.length + 1);
    assert.deepEqual(lines[0]!.split(','), ['tenant_id', ...Object.keys(GoldJournalLineRowSchema.shape).filter((k) => k !== 'tenant_id')].sort((a, b) => (Object.keys(GoldJournalLineRowSchema.shape).indexOf(a) - Object.keys(GoldJournalLineRowSchema.shape).indexOf(b))));
    const r0 = lines[1]!.split(',');
    assert.equal(r0[0], TENANT); assert.equal(r0[r0.length - 1], 'SYNTHETIC_FIXTURES_V2'); assert.equal(r0[4], '01', 'the fiscal period keeps its leading zero');
    assert.throws(() => goldSeedCsv(SYNTHETIC_FINANCE_RECORDS_V2, "A'; DROP"));
  });
});

describe('command-line behaviour and exit codes', () => {
  const run = (script: string, args: string[], env: Record<string, string> = {}) => spawnSync(process.execPath, [resolve(CAP, 'scripts', script), ...args], { cwd: CAP, encoding: 'utf8', env: { ...process.env, ...env } });
  it('reconcile-gold --simulate exits 0 and labels the run SIMULATED; with a seeded one-cent defect it exits 1', () => {
    const ok = run('reconcile-gold.ts', ['--simulate']);
    assert.equal(ok.status, 0, ok.stderr); assert.match(ok.stdout, /SIMULATED/);
    const bad = run('reconcile-gold.ts', ['--simulate', '--seed-defect']);
    assert.equal(bad.status, 1); assert.match(bad.stdout, /MISMATCH/);
  });
  it('fabric-discover with nothing configured is BLOCKED (exit 2), says why, and prints no secret', () => {
    const r = run('fabric-discover.ts', [], { FABRIC_CRED__DEFAULT: 'sup3r-s3cret-sentinel-1' });
    assert.equal(r.status, 2); assert.match(r.stderr, /BLOCKED: .*not configured/);
    assert.ok(!(r.stdout + r.stderr).includes('sup3r'));
  });
  it('reconcile-gold in live mode without its inputs is BLOCKED (exit 2)', () => {
    const r = run('reconcile-gold.ts', []);
    assert.equal(r.status, 2); assert.match(r.stderr, /BLOCKED: usage/);
  });
});
