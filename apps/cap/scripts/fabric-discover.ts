/**
 * Fabric discovery (G2-12): record what the lakehouse's gold view REALLY contains, and run a small
 * READ-ONLY live conformance subset, so the gold-layer contract rests on evidence, not assumption.
 *
 * What it does (all read-only):
 *   1. catalog lookup of the gold view's columns (no data rows) and a comparison with the gold contract;
 *   2. with --tenant: a few live checks through the real adapter: reachability, a tenant-scoped read that
 *      maps cleanly, an unknown-tenant read that must return NOTHING (isolation), and a refused hostile plan.
 *      It prints counts and pass/fail only: never a row value.
 *
 * Usage (from the repository root, after completing docs/data/PLATFORM-CONNECTIVITY-RUNBOOK.md steps 1–4):
 *   node apps/cap/scripts/fabric-discover.ts [--endpoint REF] [--tenant TENANT_ID --company 1000 --year 2026] [--out evidence.md]
 *
 * Configuration comes from the same variables the backend uses (FABRIC_ENDPOINTS, FABRIC_ALLOWED_HOSTS,
 * FABRIC_GOLD_VIEW, FABRIC_CRED__<ALIAS>); nothing secret is accepted on the command line or written out.
 * Exit code: 0 = contract columns present and every live check passed; 1 = a mismatch or failed check;
 *            2 = BLOCKED (not configured, driver not installed, no credential, platform refused or unreachable).
 */
import { writeFileSync, readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoldJournalLineRowSchema } from '@sria/contracts';
import { AdapterError } from '../srv/lib/providers/adapter-contract.ts';
import type { FinanceSourceAdapter } from '../srv/lib/providers/adapter-contract.ts';
import { buildSchemaDiscovery } from '../srv/dataproduct/platform/query-builder.ts';
import type { SqlTransport, SqlRow } from '../srv/lib/providers/fabric/sql-transport.ts';

export interface ColumnInfo { name: string; dataType: string; nullable: boolean }
export interface LiveCheck { name: string; ok: boolean; detail: string }

/** The columns the adapter selects: exactly the gold row contract. */
export const CONTRACT_COLUMNS: readonly string[] = Object.keys(GoldJournalLineRowSchema.shape);

export function columnsFromRows(rows: SqlRow[]): ColumnInfo[] {
  return rows.map((r) => ({ name: String(r['COLUMN_NAME'] ?? ''), dataType: String(r['DATA_TYPE'] ?? 'unknown').toLowerCase(), nullable: String(r['IS_NULLABLE'] ?? '').toUpperCase() === 'YES' }));
}

export function compareColumns(cols: readonly ColumnInfo[]): { present: ColumnInfo[]; missing: string[]; extra: string[] } {
  const have = new Set(cols.map((c) => c.name));
  return {
    present: CONTRACT_COLUMNS.filter((c) => have.has(c)).map((c) => cols.find((x) => x.name === c)!),
    missing: CONTRACT_COLUMNS.filter((c) => !have.has(c)),
    extra: cols.filter((c) => !CONTRACT_COLUMNS.includes(c.name)).map((c) => c.name)
  };
}

/** Read-only live checks through a real (or simulated) adapter. Prints counts and outcomes only. */
export async function runLiveChecks(adapter: FinanceSourceAdapter, opts: { tenant: string; company: string; year: number }): Promise<LiveCheck[]> {
  const out: LiveCheck[] = [];
  const check = async (name: string, f: () => Promise<string>) => {
    try { out.push({ name, ok: true, detail: await f() }); } catch (e) { out.push({ name, ok: false, detail: e instanceof AdapterError ? `[${e.code}] ${e.message}` : 'unexpected failure' }); }
  };
  const q = { companyCodes: [opts.company], fiscalYear: opts.year, periodFrom: '01', periodTo: '16' };
  await check('platform reachable (constant probe, reads no table)', async () => { if (!(await adapter.isAvailable())) throw new AdapterError('UNAVAILABLE', 'the probe failed'); return 'reachable'; });
  await check('tenant-scoped read maps cleanly to the finance record contract', async () => {
    const p = await adapter.fetchPage(q, { tenant: opts.tenant, userId: 'discover' }, { pageSize: 5 });
    return `${p.records.length} row(s) returned on the first page; ${p.records.length ? 'mapping succeeded' : 'no rows for this tenant/company/year: confirm the seeded data'}`;
  });
  await check('an unknown tenant sees nothing (isolation)', async () => {
    const p = await adapter.fetchPage(q, { tenant: 'NO_SUCH_TENANT_FOR_DISCOVERY', userId: 'discover' }, { pageSize: 5 });
    if (p.records.length) throw new AdapterError('SOURCE_ERROR', `ISOLATION BREACH: ${p.records.length} row(s) returned for a tenant that does not exist`);
    return '0 rows, as required';
  });
  await check('a hostile request is refused before reaching the platform', async () => {
    try { await adapter.fetchPage({ ...q, companyCodes: ["1000' OR '1'='1"] }, { tenant: opts.tenant, userId: 'discover' }, { pageSize: 5 }); } catch (e) {
      if (e instanceof AdapterError && e.code === 'BAD_QUERY') return 'refused with BAD_QUERY';
      throw e;
    }
    throw new AdapterError('SOURCE_ERROR', 'a hostile request was NOT refused');
  });
  return out;
}

export function renderFabricEvidence(cols: readonly ColumnInfo[], meta: { view: string; source: string; date: string; simulated: boolean }, checks: readonly LiveCheck[] = []): { md: string; ok: boolean } {
  const cmp = compareColumns(cols);
  const failed = checks.filter((c) => !c.ok);
  let md = `## Gold view evidence (${meta.date})\n\nSource: ${meta.source}\n\n`;
  md += meta.simulated ? '**SIMULATED: this run used the local lakehouse simulator. It is NOT evidence about a real Fabric tenant.**\n\n' : 'LIVE run against a real lakehouse (read-only).\n\n';
  md += `- View: \`${meta.view}\`\n- Columns found: ${cols.length}\n- Contract columns present: ${cmp.present.length} of ${CONTRACT_COLUMNS.length}\n\n`;
  md += '| Contract column | Present | Data type | Nullable |\n|---|---|---|---|\n';
  for (const name of CONTRACT_COLUMNS) { const c = cols.find((x) => x.name === name); md += `| \`${name}\` | ${c ? 'yes' : '**NO**'} | ${c?.dataType ?? '—'} | ${c ? (c.nullable ? 'yes' : 'no') : '—'} |\n`; }
  md += cmp.missing.length
    ? `\n**Missing contract columns (${cmp.missing.length}): ${cmp.missing.join(', ')}.** The adapter cannot read this view until they exist (see docs/data/GOLD-LAYER-CONTRACT.md).\n`
    : '\nEvery contract column is present.\n';
  if (cmp.extra.length) md += `\nOther columns in the view (not read by the adapter): ${cmp.extra.join(', ')}\n`;
  if (checks.length) {
    md += '\n### Read-only live checks\n\n| Check | Result | Detail |\n|---|---|---|\n';
    for (const c of checks) md += `| ${c.name} | ${c.ok ? 'PASS' : '**FAIL**'} | ${c.detail.replace(/\|/g, '/')} |\n`;
    md += failed.length ? `\n**${failed.length} check(s) failed: the live criterion stays PENDING.**\n` : meta.simulated ? '\nAll checks passed on the SIMULATOR only: the live criterion stays PENDING.\n' : '\nAll live checks passed.\n';
  }
  return { md, ok: cmp.missing.length === 0 && failed.length === 0 };
}

async function main() {
  const args = process.argv.slice(2);
  const opt = (n: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
  const { loadConfig } = await import('../srv/lib/config/app-config.ts');
  const { createFabricTransport } = await import('../srv/lib/providers/fabric/index.ts');
  const { FabricLakehouseAdapter } = await import('../srv/lib/providers/fabric/fabric-adapter.ts');
  const blocked = (m: string): never => { console.error(`BLOCKED: ${m}`); process.exit(2); };
  let cfg;
  try { cfg = loadConfig(); } catch (e) { return blocked((e as Error).message); }
  const endpoint = opt('endpoint') ?? cfg.fabric.defaultEndpoint;
  let transport: SqlTransport;
  try { transport = createFabricTransport(endpoint, undefined, cfg); } catch (e) { return blocked((e as Error).message); }
  let columns: ColumnInfo[];
  try { columns = columnsFromRows(await transport.query(buildSchemaDiscovery(cfg.fabric.goldView, transport.dialect ?? 'tsql'), { timeoutMs: 20_000 })); } catch (e) {
    return blocked(e instanceof AdapterError ? `[${e.code}] ${e.message}` : 'the catalog lookup failed');
  }
  if (!columns.length) return blocked(`the view "${cfg.fabric.goldView}" has no columns or does not exist in the lakehouse`);
  let checks: LiveCheck[] = [];
  if (opt('tenant')) {
    const adapter = new FabricLakehouseAdapter({ transport, view: cfg.fabric.goldView, dialect: transport.dialect ?? 'tsql' });
    checks = await runLiveChecks(adapter, { tenant: opt('tenant')!, company: opt('company') ?? '1000', year: Number(opt('year') ?? new Date().getFullYear()) });
  }
  const { md, ok } = renderFabricEvidence(columns, { view: cfg.fabric.goldView, source: `endpoint alias ${endpoint}`, date: new Date().toISOString().slice(0, 10), simulated: transport.simulated }, checks);
  if (opt('out')) {
    const out = resolve(opt('out')!);
    writeFileSync(out, (existsSync(out) ? readFileSync(out, 'utf8').replace(/\s*$/, '\n\n') : '') + md);
  } else console.log(md);
  process.exit(ok ? 0 : 1);
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
