/**
 * KPI parity (G2-13): the same KPI computed by the engine and by a BI model must agree, within an
 * agreed tolerance, with Finance-owned golden examples. Three-way comparison:
 *
 *      golden (expected)  ←→  engine (AGENT SRIA)  ←→  BI client (Power BI model, or a local simulation)
 *
 * Clients:
 *  - SimulatedMeasureClient: evaluates the exported definitions locally (bi-export.ts). SIMULATED:
 *    it proves the export means what the engine means, not that a Power BI model does.
 *  - PowerBiExecuteQueriesClient: calls the Power BI REST "Execute Queries" API (read-only DAX). Built
 *    to Microsoft's documented request shape and limits; NOT tested live (no Power BI model exists yet).
 *    It is a TEST/SCRIPT path only and is never part of the product runtime.
 *
 * Safety: every value interpolated into DAX is validated by a strict pattern first (no quotes can pass);
 * the token comes from a TokenSource and is never logged; response bodies are never copied into errors.
 */
import type { FinanceRecord } from '@sria/contracts';
import { AdapterError } from '../lib/providers/adapter-contract.ts';
import type { TokenSource } from '../lib/providers/fabric/token-source.ts';
import { dec, roundTo } from '../lib/finance/decimal.ts';
import type { BiExport } from './bi-export.ts';
import { evaluateExport } from './bi-export.ts';

export interface GoldenExample {
  id: string; description: string; tenant: string; entity: string; fiscalYear: number; periodFrom: string; periodTo: string; currency: string;
  /** metricId → exact decimal string, computed independently of the engine */
  expected: Record<string, string>;
}
export interface GoldenFile {
  version: '1';
  /** SYNTHETIC_PROVISIONAL until the Finance owner signs; only FINANCE_SIGNED counts as evidence for sign-off. */
  status: 'SYNTHETIC_PROVISIONAL' | 'FINANCE_SIGNED';
  tolerance: { currency: string; percent: string };
  signedBy?: string;
  examples: GoldenExample[];
}

export interface BiQueryClient {
  /** true for local simulations: never evidence about a real BI model */
  readonly simulated: boolean;
  describe(): string;
  evaluate(ex: GoldenExample, metricIds: readonly string[]): Promise<Record<string, string>>;
}

export type ParityStatus = 'PASS' | 'FAIL';
export interface ParityRow {
  id: string; metricId: string; expected: string; engine: string | null; bi: string | null; status: ParityStatus; cause?: string;
}

const within = (a: string | null, b: string | null, tol: string): boolean => a !== null && b !== null && dec(a).minus(dec(b)).abs().lte(dec(tol));

export async function runParity(opts: {
  golden: GoldenFile; metricIds: readonly string[];
  engine: (ex: GoldenExample) => Promise<Record<string, string>>;
  bi: BiQueryClient;
  /** metricId → unit, to pick the tolerance */
  units: Record<string, 'CURRENCY' | 'PERCENT'>;
}): Promise<ParityRow[]> {
  const rows: ParityRow[] = [];
  for (const ex of opts.golden.examples) {
    const eng = await opts.engine(ex).catch(() => ({} as Record<string, string>));
    const bi = await opts.bi.evaluate(ex, opts.metricIds).catch(() => ({} as Record<string, string>));
    for (const id of opts.metricIds) {
      if (!(id in ex.expected)) continue;
      const tol = opts.units[id] === 'PERCENT' ? opts.golden.tolerance.percent : opts.golden.tolerance.currency;
      const e = ex.expected[id]!, g = eng[id] ?? null, b = bi[id] ?? null;
      const causes: string[] = [];
      if (!within(g, e, tol)) causes.push('ENGINE_VS_GOLDEN');
      if (!within(b, e, tol)) causes.push('BI_VS_GOLDEN');
      if (!within(g, b, tol)) causes.push('ENGINE_VS_BI');
      rows.push({ id: ex.id, metricId: id, expected: e, engine: g, bi: b, status: causes.length ? 'FAIL' : 'PASS', ...(causes.length ? { cause: causes.join(' + ') } : {}) });
    }
  }
  return rows;
}

export function renderParityReport(rows: readonly ParityRow[], meta: { date: string; goldenStatus: string; biDescription: string; biSimulated: boolean; tolerance: { currency: string; percent: string } }): string {
  const fail = rows.filter((r) => r.status === 'FAIL');
  let md = `## KPI parity run ${meta.date}\n\n`;
  md += meta.biSimulated ? '**SIMULATED: the BI side is a local evaluation of the exported definitions, not a Power BI model. This is not evidence about Power BI.**\n\n' : 'LIVE: the BI side is a real Power BI semantic model.\n\n';
  md += meta.goldenStatus === 'FINANCE_SIGNED' ? 'Golden examples: signed by Finance.\n\n' : '**Golden examples: SYNTHETIC and PROVISIONAL. They are not signed by Finance, so this run cannot support a sign-off.**\n\n';
  md += `BI source: ${meta.biDescription}\nTolerance: ${meta.tolerance.currency} (currency metrics), ${meta.tolerance.percent} (percent metrics)\n\nChecks: ${rows.length} · passed: ${rows.length - fail.length} · failed: ${fail.length}\n\n`;
  md += '| Example | Metric | Golden | Engine | BI | Result | Cause |\n|---|---|---|---|---|---|---|\n';
  for (const r of rows) md += `| ${r.id} | ${r.metricId} | ${r.expected} | ${r.engine ?? '—'} | ${r.bi ?? '—'} | ${r.status === 'PASS' ? 'PASS' : '**FAIL**'} | ${r.cause ?? ''} |\n`;
  return md;
}

/* ------------------------------------------------------------------ clients */

export class SimulatedMeasureClient implements BiQueryClient {
  readonly simulated = true;
  private readonly exp: BiExport;
  private readonly rows: readonly FinanceRecord[];
  constructor(exp: BiExport, rows: readonly FinanceRecord[]) { this.exp = exp; this.rows = rows; }
  describe() { return 'local evaluation of the exported measure definitions (SIMULATED, not DAX)'; }
  async evaluate(ex: GoldenExample, metricIds: readonly string[]): Promise<Record<string, string>> {
    const scope = this.rows.filter((r) => r.companyCode === ex.entity && r.fiscalYear === ex.fiscalYear && r.fiscalPeriod >= ex.periodFrom && r.fiscalPeriod <= ex.periodTo && r.currency === ex.currency);
    const values = evaluateExport(this.exp, scope);
    const out: Record<string, string> = {};
    for (const id of metricIds) { const v = values.get(id), m = this.exp.measures.find((x) => x.metricId === id); if (v && m) out[id] = roundTo(v, m.decimals).toFixed(m.decimals); }
    return out;
  }
}

const GUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const POWERBI_HOST = 'api.powerbi.com';

export interface PowerBiClientOptions {
  workspaceId: string; datasetId: string; exp: BiExport; tokenSource: TokenSource;
  fetchImpl?: typeof fetch;
  /** Microsoft documents 120 query requests per minute per user: stay well below it. */
  minIntervalMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

/** Build the read-only DAX for one example and metric. Every interpolated value is pattern-checked first. */
export function buildParityDax(exp: BiExport, ex: GoldenExample, metricIds: readonly string[]): string {
  const need = (ok: boolean, what: string) => { if (!ok) throw new AdapterError('BAD_QUERY', `The parity example has an invalid ${what}.`); };
  need(/^[A-Za-z0-9_.-]{1,100}$/.test(ex.tenant), 'tenant'); need(/^[A-Za-z0-9_]{1,10}$/.test(ex.entity), 'company code');
  need(Number.isInteger(ex.fiscalYear) && ex.fiscalYear >= 2000 && ex.fiscalYear <= 2100, 'fiscal year');
  need(/^(0[1-9]|1[0-6])$/.test(ex.periodFrom) && /^(0[1-9]|1[0-6])$/.test(ex.periodTo), 'period'); need(/^[A-Z]{3}$/.test(ex.currency), 'currency');
  const t = `'${exp.table}'`;
  const filters = [`${t}[tenant_id] = "${ex.tenant}"`, `${t}[company_code] = "${ex.entity}"`, `${t}[fiscal_year] = ${ex.fiscalYear}`, `${t}[fiscal_period] >= "${ex.periodFrom}"`, `${t}[fiscal_period] <= "${ex.periodTo}"`, `${t}[currency] = "${ex.currency}"`].join(', ');
  const cols = metricIds.map((id, i) => {
    const m = exp.measures.find((x) => x.metricId === id);
    if (!m) throw new AdapterError('BAD_QUERY', `Metric ${id} is not in the export.`);
    return `"m${i}", CALCULATE([${m.name}], ${filters})`;
  });
  return `EVALUATE ROW(${cols.join(', ')})`;
}

export class PowerBiExecuteQueriesClient implements BiQueryClient {
  readonly simulated = false;
  private readonly o: PowerBiClientOptions;
  private last = 0;
  constructor(options: PowerBiClientOptions) {
    if (!GUID.test(options.workspaceId) || !GUID.test(options.datasetId)) throw new AdapterError('BAD_QUERY', 'Workspace and dataset ids must be GUIDs.');
    this.o = options;
  }
  describe() { return 'Power BI Execute Queries API (live)'; }
  async evaluate(ex: GoldenExample, metricIds: readonly string[]): Promise<Record<string, string>> {
    const dax = buildParityDax(this.o.exp, ex, metricIds);
    const wait = (this.o.minIntervalMs ?? 550) - (Date.now() - this.last);
    if (wait > 0) await (this.o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms))))(wait);
    this.last = Date.now();
    const token = await this.o.tokenSource.getToken();
    let res: Response;
    try {
      res = await (this.o.fetchImpl ?? fetch)(`https://${POWERBI_HOST}/v1.0/myorg/groups/${this.o.workspaceId}/datasets/${this.o.datasetId}/executeQueries`, {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ queries: [{ query: dax }], serializerSettings: { includeNulls: true } })
      });
    } catch { throw new AdapterError('UNAVAILABLE', 'Power BI could not be reached.'); }
    if (res.status === 401 || res.status === 403) throw new AdapterError('AUTH', 'Power BI rejected the application\'s permissions (service principal setting, workspace role or dataset permission).');
    if (res.status === 429) throw new AdapterError('THROTTLED', 'Power BI is throttling requests (documented limit: 120 query requests per minute per user).');
    if (res.status === 400) throw new AdapterError('BAD_QUERY', 'Power BI rejected the query (a measure or column may not exist in the model, or the model uses row-level security, which service principals cannot query).');
    if (res.status >= 500) throw new AdapterError('UNAVAILABLE', 'Power BI is temporarily unavailable.');
    if (res.status !== 200) throw new AdapterError('SOURCE_ERROR', 'Unexpected response from Power BI.');
    let body: { results?: Array<{ tables?: Array<{ rows?: Array<Record<string, unknown>> }> }> };
    try { body = await res.json() as typeof body; } catch { throw new AdapterError('MALFORMED', 'Power BI returned an unreadable response.'); }
    const row = body.results?.[0]?.tables?.[0]?.rows?.[0];
    if (!row) throw new AdapterError('MALFORMED', 'Power BI returned no result row.');
    const out: Record<string, string> = {};
    metricIds.forEach((id, i) => {
      const key = Object.keys(row).find((k) => k === `[m${i}]` || k === `m${i}` || k.endsWith(`[m${i}]`));
      const v = key === undefined ? undefined : row[key];
      const m = this.o.exp.measures.find((x) => x.metricId === id)!;
      if (typeof v === 'number' || (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v))) out[id] = roundTo(dec(v), m.decimals).toFixed(m.decimals);
    });
    return out;
  }
  toJSON() { return '[power bi client]'; }
}
