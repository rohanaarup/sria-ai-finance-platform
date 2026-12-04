/**
 * Gold-layer reconciliation (G2-12): compare what the lakehouse gold view holds with an independent
 * REFERENCE, per account group, to the cent (exact decimals, no tolerance).
 *
 *   gold      = every posting the platform adapter returns for a tenant, company codes and year;
 *   reference = totals taken from the system of record: a Finance export of an S/4HANA report for a
 *               live run, or (while only mock data exists) totals computed straight from the synthetic
 *               fixtures, WITHOUT passing through the gold layer.
 *
 * Totals are kept as debit and credit sums per (company code, fiscal year, account group, currency).
 * A difference in either one, a group present on one side only, or a currency that differs is reported.
 * The report states its MODE in its first line: SIMULATED (local lakehouse simulator, synthetic reference)
 * is never presented as a live reconciliation.
 *
 * Reference CSV (semicolon separated, header required):
 *   companyCode;fiscalYear;accountGroup;currency;debitTotal;creditTotal
 *   1000;2026;REVENUE;EUR;0.00;150000.00
 * accountGroup is REVENUE, EXPENSE or OTHER (the gold layer's account type). Amounts are plain decimals.
 *
 * Usage:
 *   node apps/cap/scripts/reconcile-gold.ts --simulate [--seed-defect] [--out result.md]
 *   node apps/cap/scripts/reconcile-gold.ts --export-reference [--year 2026] --out reference.csv   (reference totals of the SYNTHETIC seed, for checking a lakehouse loaded from docs/data/seed)
 *   node apps/cap/scripts/reconcile-gold.ts --endpoint REF --tenant T --entities 1000,2000 --year 2026 --reference report.csv [--out result.md]
 * Exit code: 0 = every group matches; 1 = at least one difference; 2 = BLOCKED (not configured or unreachable).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FinanceRecord } from '@sria/contracts';
import { SYNTHETIC_FINANCE_RECORDS_V2 } from '@sria/contracts';
import { AdapterError } from '../srv/lib/providers/adapter-contract.ts';
import type { FinanceSourceAdapter } from '../srv/lib/providers/adapter-contract.ts';
import { dec, roundTo } from '../srv/lib/finance/decimal.ts';
import type { Dec } from '../srv/lib/finance/decimal.ts';

export type AccountGroup = 'REVENUE' | 'EXPENSE' | 'OTHER';
export interface ReferenceRow { companyCode: string; fiscalYear: number; accountGroup: AccountGroup; currency: string; debitTotal: string; creditTotal: string }
export type GoldReconStatus = 'MATCH' | 'MISMATCH' | 'MISSING_IN_GOLD' | 'MISSING_IN_REFERENCE';
export interface GoldReconRow { companyCode: string; fiscalYear: number; accountGroup: AccountGroup; currency: string; status: GoldReconStatus; goldDebit?: string; goldCredit?: string; refDebit?: string; refCredit?: string; debitDiff?: string; creditDiff?: string; goldCount?: number }

const GROUPS: readonly string[] = ['REVENUE', 'EXPENSE', 'OTHER'];

export function parseReferenceCsv(text: string): ReferenceRow[] {
  const lines = text.replace(/\r\n/g, '\n').split('\n').filter((l) => l.trim() && !l.startsWith('#'));
  const header = lines.shift()?.split(';').map((h) => h.trim());
  const want = ['companyCode', 'fiscalYear', 'accountGroup', 'currency', 'debitTotal', 'creditTotal'];
  if (!header || want.some((w, i) => header[i] !== w)) throw new Error(`CSV header must be: ${want.join(';')}`);
  return lines.map((l, n) => {
    const c = l.split(';').map((x) => x.trim());
    if (c.length !== 6) throw new Error(`Line ${n + 2}: expected 6 columns`);
    if (!/^\d{4}$/.test(c[1]!)) throw new Error(`Line ${n + 2}: invalid fiscal year`);
    if (!GROUPS.includes(c[2]!)) throw new Error(`Line ${n + 2}: accountGroup must be REVENUE, EXPENSE or OTHER`);
    if (!/^[A-Z]{3}$/.test(c[3]!)) throw new Error(`Line ${n + 2}: currency must be a 3-letter code`);
    for (const v of [c[4]!, c[5]!]) if (!/^\d+(\.\d+)?$/.test(v)) throw new Error(`Line ${n + 2}: "${v}" is not a plain non-negative decimal (use a dot, no thousands separators)`);
    return { companyCode: c[0]!, fiscalYear: Number(c[1]), accountGroup: c[2] as AccountGroup, currency: c[3]!, debitTotal: c[4]!, creditTotal: c[5]! };
  });
}

interface Totals { debit: Dec; credit: Dec; count: number }
const keyOf = (cc: string, fy: number, g: string, cur: string) => `${cc}|${fy}|${g}|${cur}`;

export function totalsByGroup(records: readonly FinanceRecord[]): Map<string, Totals & { companyCode: string; fiscalYear: number; accountGroup: AccountGroup; currency: string }> {
  const m = new Map<string, Totals & { companyCode: string; fiscalYear: number; accountGroup: AccountGroup; currency: string }>();
  for (const r of records) {
    const k = keyOf(r.companyCode, r.fiscalYear, r.accountType, r.currency);
    if (!m.has(k)) m.set(k, { debit: dec(0), credit: dec(0), count: 0, companyCode: r.companyCode, fiscalYear: r.fiscalYear, accountGroup: r.accountType, currency: r.currency });
    const t = m.get(k)!;
    if (r.debitCredit === 'D') t.debit = t.debit.plus(dec(r.amount)); else t.credit = t.credit.plus(dec(r.amount));
    t.count++;
  }
  return m;
}

/** An INDEPENDENT reference from raw records (used for simulated runs): it never passes through the gold layer. */
export function referenceFromRecords(records: readonly FinanceRecord[]): ReferenceRow[] {
  return [...totalsByGroup(records).values()].map((t) => ({ companyCode: t.companyCode, fiscalYear: t.fiscalYear, accountGroup: t.accountGroup, currency: t.currency, debitTotal: roundTo(t.debit, 2).toFixed(2), creditTotal: roundTo(t.credit, 2).toFixed(2) }));
}

export function reconcileGold(gold: readonly FinanceRecord[], reference: readonly ReferenceRow[]): GoldReconRow[] {
  const g = totalsByGroup(gold);
  const out: GoldReconRow[] = [];
  const seen = new Set<string>();
  for (const r of reference) {
    const k = keyOf(r.companyCode, r.fiscalYear, r.accountGroup, r.currency); seen.add(k);
    const t = g.get(k);
    const base = { companyCode: r.companyCode, fiscalYear: r.fiscalYear, accountGroup: r.accountGroup, currency: r.currency, refDebit: roundTo(dec(r.debitTotal), 2).toFixed(2), refCredit: roundTo(dec(r.creditTotal), 2).toFixed(2) };
    if (!t) { out.push({ ...base, status: 'MISSING_IN_GOLD' }); continue; }
    const gd = roundTo(t.debit, 2), gc = roundTo(t.credit, 2);
    const dd = gd.minus(roundTo(dec(r.debitTotal), 2)), cd = gc.minus(roundTo(dec(r.creditTotal), 2));
    out.push({ ...base, goldDebit: gd.toFixed(2), goldCredit: gc.toFixed(2), debitDiff: dd.toFixed(2), creditDiff: cd.toFixed(2), goldCount: t.count, status: dd.isZero() && cd.isZero() ? 'MATCH' : 'MISMATCH' });
  }
  for (const [k, t] of g) if (!seen.has(k)) out.push({ companyCode: t.companyCode, fiscalYear: t.fiscalYear, accountGroup: t.accountGroup, currency: t.currency, status: 'MISSING_IN_REFERENCE', goldDebit: roundTo(t.debit, 2).toFixed(2), goldCredit: roundTo(t.credit, 2).toFixed(2), goldCount: t.count });
  return out.sort((a, b) => keyOf(a.companyCode, a.fiscalYear, a.accountGroup, a.currency).localeCompare(keyOf(b.companyCode, b.fiscalYear, b.accountGroup, b.currency)));
}

export function renderGoldLog(rows: readonly GoldReconRow[], meta: { date: string; simulated: boolean; source: string; reference: string }): string {
  const bad = rows.filter((r) => r.status !== 'MATCH');
  let md = meta.simulated
    ? `## Gold reconciliation ${meta.date}: SIMULATED (local lakehouse simulator, not Fabric)\n\n**This run is NOT a live reconciliation and carries no evidential weight for the pilot.**\n\n`
    : `## Gold reconciliation ${meta.date}: LIVE\n\n`;
  md += `Gold source: ${meta.source}\nReference: ${meta.reference}\n\nGroups: ${rows.length} · matched: ${rows.length - bad.length} · differences: ${bad.length}\n\n`;
  md += '| Company | Year | Account group | Currency | Gold debit | Gold credit | Reference debit | Reference credit | Debit diff | Credit diff | Postings | Status |\n|---|---|---|---|---|---|---|---|---|---|---|---|\n';
  for (const r of rows) md += `| ${r.companyCode} | ${r.fiscalYear} | ${r.accountGroup} | ${r.currency} | ${r.goldDebit ?? '—'} | ${r.goldCredit ?? '—'} | ${r.refDebit ?? '—'} | ${r.refCredit ?? '—'} | ${r.debitDiff ?? '—'} | ${r.creditDiff ?? '—'} | ${r.goldCount ?? '—'} | ${r.status === 'MATCH' ? 'MATCH' : `**${r.status}**`} |\n`;
  md += bad.length
    ? '\n**Every difference must be explained and closed before the gold layer is used for the pilot.** Typical causes: a period or entity filter that differs, postings loaded twice, a currency mix, or a sign-convention difference.\n'
    : meta.simulated ? '\nAll groups match in the simulated run. A live run against the Finance reference is still required.\n' : '\nAll groups match to the cent. Awaiting Finance sign-off.\n';
  return md;
}

/** The reference in the CSV format parseReferenceCsv reads (for the synthetic seed: a Finance export in the live case). */
export function referenceCsv(rows: readonly ReferenceRow[]): string {
  const header = 'companyCode;fiscalYear;accountGroup;currency;debitTotal;creditTotal';
  return [header, ...rows.map((r) => [r.companyCode, r.fiscalYear, r.accountGroup, r.currency, r.debitTotal, r.creditTotal].join(';'))].join('\n') + '\n';
}

/** Read every page for the given scope from an adapter (what the data product does, without its calculations). */
export async function readGold(adapter: FinanceSourceAdapter, scope: { tenant: string; entities: string[]; year: number }): Promise<FinanceRecord[]> {
  const out: FinanceRecord[] = [];
  let cursor: string | undefined;
  do {
    const p = await adapter.fetchPage({ companyCodes: scope.entities, fiscalYear: scope.year, periodFrom: '01', periodTo: '16' }, { tenant: scope.tenant, userId: 'reconcile-gold' }, { cursor, pageSize: adapter.capabilities().maxPageSize });
    out.push(...p.records); cursor = p.nextCursor;
  } while (cursor);
  return out;
}

async function main() {
  const args = process.argv.slice(2);
  const opt = (n: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
  const flag = (n: string) => args.includes(`--${n}`);
  const blocked = (m: string): never => { console.error(`BLOCKED: ${m}`); process.exit(2); };
  const date = new Date().toISOString().slice(0, 10);
  let md: string, ok: boolean;
  if (flag('export-reference')) {
    const yr = Number(opt('year') ?? 2026);
    const csv = referenceCsv(referenceFromRecords(SYNTHETIC_FINANCE_RECORDS_V2.filter((r) => r.fiscalYear === yr)));
    if (opt('out')) writeFileSync(resolve(opt('out')!), csv); else console.log(csv);
    process.exit(0);
  }
  if (flag('simulate')) {
    const { LakehouseSimulator, goldRowsFromRecords } = await import('../test/helpers/lakehouse-simulator.ts');
    const { FabricLakehouseAdapter } = await import('../srv/lib/providers/fabric/fabric-adapter.ts');
    const tenant = 'SIMULATED_TENANT', entities = [...new Set(SYNTHETIC_FINANCE_RECORDS_V2.map((r) => r.companyCode))], year = 2026;
    const rows = goldRowsFromRecords(SYNTHETIC_FINANCE_RECORDS_V2, tenant);
    if (flag('seed-defect')) rows[0] = { ...rows[0]!, amount: Number(rows[0]!.amount) + 0.01 }; // a one-cent difference, to show detection
    const adapter = new FabricLakehouseAdapter({ transport: new LakehouseSimulator({ rows }), view: 'gold.fin_journal_line', maxPageSize: 500 });
    const gold = await readGold(adapter, { tenant, entities, year });
    const reference = referenceFromRecords(SYNTHETIC_FINANCE_RECORDS_V2.filter((r) => r.fiscalYear === year && entities.includes(r.companyCode)));
    const result = reconcileGold(gold, reference);
    md = renderGoldLog(result, { date, simulated: true, source: 'lakehouse simulator seeded from synthetic fixtures', reference: 'totals computed directly from the synthetic fixtures (not via the gold layer)' });
    ok = result.every((r) => r.status === 'MATCH');
  } else {
    const tenant = opt('tenant'), file = opt('reference'), entities = opt('entities')?.split(',').map((s) => s.trim()).filter(Boolean), year = Number(opt('year'));
    if (!tenant || !file || !entities?.length || !Number.isInteger(year)) return blocked('usage: --endpoint REF --tenant T --entities 1000,2000 --year 2026 --reference report.csv (or --simulate)');
    const { loadConfig } = await import('../srv/lib/config/app-config.ts');
    const { createFabricAdapter } = await import('../srv/lib/providers/fabric/index.ts');
    let adapter: FinanceSourceAdapter;
    try { adapter = createFabricAdapter({ alias: 'reconcile-gold', endpointRef: opt('endpoint') ?? null }, loadConfig()); } catch (e) { return blocked((e as Error).message); }
    let gold: FinanceRecord[];
    try { gold = await readGold(adapter, { tenant, entities, year }); } catch (e) { return blocked(e instanceof AdapterError ? `[${e.code}] ${e.message}` : 'the gold read failed'); }
    const result = reconcileGold(gold, parseReferenceCsv(readFileSync(resolve(file), 'utf8')));
    md = renderGoldLog(result, { date, simulated: adapter.capabilities().isSynthetic, source: adapter.capabilities().sourceSystem, reference: `file ${file}` });
    ok = result.every((r) => r.status === 'MATCH');
  }
  if (opt('out')) writeFileSync(resolve(opt('out')!), md); else console.log(md);
  process.exit(ok ? 0 : 1);
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
