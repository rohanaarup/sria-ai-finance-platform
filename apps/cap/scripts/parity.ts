/**
 * KPI parity run (G2-13): golden examples ↔ engine ↔ BI model, within the file's tolerance.
 *
 *   node apps/cap/scripts/parity.ts --simulate [--golden tests/parity/golden-kpis.synthetic.json] [--out result.md]
 *   node apps/cap/scripts/parity.ts --live  [--golden file] [--out result.md]      (needs a real Power BI model: see below)
 *
 * --simulate evaluates the exported definitions locally. It is labelled SIMULATED and is never evidence
 * about Power BI. --live uses the Power BI Execute Queries API with a service principal and needs:
 *   POWERBI_WORKSPACE_ID, POWERBI_DATASET_ID, POWERBI_TENANT_ID, POWERBI_CLIENT_ID   (non-secret ids)
 *   FABRIC_CRED__POWERBI                                                              (the client secret value, local env only)
 * Without them the run is BLOCKED (exit 2). Exit codes: 0 all checks pass, 1 a check fails, 2 blocked.
 * Golden examples marked SYNTHETIC_PROVISIONAL cannot support a sign-off (the report says so).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SYNTHETIC_FINANCE_RECORDS_V2 } from '@sria/contracts';
import { ensureSemanticLoaded, getSemanticCatalog } from '../srv/semantic/runtime.ts';
import { buildBiExport } from '../srv/semantic/bi-export.ts';
import { runParity, renderParityReport, SimulatedMeasureClient, PowerBiExecuteQueriesClient } from '../srv/semantic/parity.ts';
import type { GoldenExample, GoldenFile, BiQueryClient } from '../srv/semantic/parity.ts';
import { getPerformance } from '../srv/dataproduct/financial-performance.ts';
import { MockSourceAdapter } from '../srv/lib/providers/adapter-contract.ts';
import { ClientCredentialsTokenSource, EnvSecretSource } from '../srv/lib/providers/fabric/token-source.ts';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const METRICS = ['total_revenue', 'total_expenses', 'net_profit', 'profit_margin'];

/** The engine side: the real data product over the synthetic fixtures. */
export async function engineValues(ex: GoldenExample): Promise<Record<string, string>> {
  const r = await getPerformance(
    { entities: [ex.entity], fiscalYear: ex.fiscalYear, periodFrom: ex.periodFrom, periodTo: ex.periodTo, metrics: METRICS, groupBy: ['company_code'] },
    { tenant: ex.tenant, userId: 'parity', roles: ['FinanceAnalyst'] }, { source: new MockSourceAdapter(), tier: 'local', audit: () => {} }
  );
  const g = r.groups.find((x) => x.key.companyCode === ex.entity && x.currency === ex.currency);
  return Object.fromEntries((g?.metrics ?? []).map((m) => [m.metricId, m.valueText]));
}

async function main() {
  const args = process.argv.slice(2);
  const opt = (n: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
  const blocked = (m: string): never => { console.error(`BLOCKED: ${m}`); process.exit(2); };
  const simulate = args.includes('--simulate'), live = args.includes('--live');
  if (simulate === live) return blocked('choose exactly one of --simulate or --live');
  const goldenPath = opt('golden') ? resolve(opt('golden')!) : resolve(REPO_ROOT, 'tests/parity/golden-kpis.synthetic.json');
  const golden = JSON.parse(readFileSync(goldenPath, 'utf8')) as GoldenFile;
  await ensureSemanticLoaded();
  const exp = buildBiExport(getSemanticCatalog(), { tier: 'local' });
  let bi: BiQueryClient;
  if (simulate) bi = new SimulatedMeasureClient(exp, SYNTHETIC_FINANCE_RECORDS_V2);
  else {
    const e = process.env;
    for (const k of ['POWERBI_WORKSPACE_ID', 'POWERBI_DATASET_ID', 'POWERBI_TENANT_ID', 'POWERBI_CLIENT_ID']) if (!e[k]) return blocked(`${k} is not set (see the header of this script and guides G-PBI-1 / G-PBI-2)`);
    bi = new PowerBiExecuteQueriesClient({
      workspaceId: e['POWERBI_WORKSPACE_ID']!, datasetId: e['POWERBI_DATASET_ID']!, exp,
      // CANDIDATE audience until the first live run confirms it
      tokenSource: new ClientCredentialsTokenSource({ tenantId: e['POWERBI_TENANT_ID']!, clientId: e['POWERBI_CLIENT_ID']!, credentialRef: 'powerbi', scope: 'https://analysis.windows.net/powerbi/api/.default', secrets: new EnvSecretSource() })
    });
  }
  let rows;
  try {
    rows = await runParity({ golden, metricIds: METRICS, engine: engineValues, bi, units: Object.fromEntries(exp.measures.map((m) => [m.metricId, m.unit])) });
  } catch (e) { return blocked((e as Error).message); }
  const md = renderParityReport(rows, { date: new Date().toISOString().slice(0, 10), goldenStatus: golden.status, biDescription: bi.describe(), biSimulated: bi.simulated, tolerance: golden.tolerance });
  if (opt('out')) writeFileSync(resolve(opt('out')!), md); else console.log(md);
  process.exit(rows.length && rows.every((r) => r.status === 'PASS') ? 0 : 1);
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
