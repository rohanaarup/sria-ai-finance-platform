/**
 * LakehouseSimulator (G2-12) — an in-memory stand-in for the Fabric SQL analytics endpoint, used by
 * CI and by every test in this phase. It is a SIMULATOR: results are always labelled synthetic and
 * nothing here proves behaviour against a real Fabric tenant (those checks stay PENDING until live).
 *
 * It runs the SAME statements the adapter generates (the 'sqlite' dialect of the same templates) on a
 * real SQL engine (node:sqlite), against a gold table created like a lakehouse table: no enforced
 * primary key, so duplicate posting keys can exist and be detected. It also counts and records every
 * statement so tests can prove that refused queries never reached the platform.
 */
import { DatabaseSync } from 'node:sqlite';
import type { FinanceRecord, GoldJournalLineRow, PlanVersion } from '@sria/contracts';
import { SqlTransportError } from '../../srv/lib/providers/fabric/errors.ts';
import type { SqlErrorKind } from '../../srv/lib/providers/fabric/errors.ts';
import { AdapterError } from '../../srv/lib/providers/adapter-contract.ts';
import type { SqlTransport, SqlRow } from '../../srv/lib/providers/fabric/sql-transport.ts';
import type { BuiltStatement } from '../../srv/dataproduct/platform/query-builder.ts';

export type GoldRowInput = Omit<GoldJournalLineRow, 'amount' | 'fiscal_year' | 'fiscal_period' | 'posting_date'> & {
  amount: number | string; fiscal_year: number; fiscal_period: string; posting_date: string;
};

export type GoldPlanRowInput = GoldRowInput & { data_version: PlanVersion };
const COLUMNS = ['tenant_id', 'record_id', 'company_code', 'fiscal_year', 'fiscal_period', 'posting_date', 'gl_account', 'account_type', 'amount', 'currency', 'debit_credit', 'business_unit', 'cost_center', 'document_id', 'source_system'] as const;

export class LakehouseSimulator implements SqlTransport {
  readonly simulated = true;
  readonly dialect = 'sqlite' as const;
  /** Every statement that reached the "platform", in order. Tests assert this stays empty for refused queries. */
  readonly calls: BuiltStatement[] = [];
  private readonly db: DatabaseSync;
  private readonly view: string;
  private readonly planView: string;
  private faults: Array<{ kind: SqlErrorKind; retryAfterMs?: number } | 'raw-secret-error'> = [];
  private delayMs = 0;

  constructor(opts: { view?: string; planView?: string; rows?: GoldRowInput[]; planRows?: GoldPlanRowInput[] } = {}) {
    this.view = opts.view ?? 'gold.fin_journal_line';
    this.planView = opts.planView ?? 'gold.fin_plan_line';
    this.db = new DatabaseSync(':memory:');
    const [schema, table] = this.view.includes('.') ? this.view.split('.') as [string, string] : ['main', this.view];
    if (schema !== 'main') this.db.exec(`ATTACH DATABASE ':memory:' AS ${schema}`);
    this.db.exec(`CREATE TABLE ${schema}.${table} (
      tenant_id TEXT NOT NULL, record_id TEXT, company_code TEXT, fiscal_year INTEGER, fiscal_period TEXT, posting_date TEXT,
      gl_account TEXT, account_type TEXT, amount NUMERIC, currency TEXT, debit_credit TEXT, business_unit TEXT, cost_center TEXT,
      document_id TEXT, source_system TEXT)`);
    const [ps, pt] = this.planView.split('.') as [string, string];
    this.db.exec(`CREATE TABLE ${ps}.${pt} (
      tenant_id TEXT NOT NULL, record_id TEXT, company_code TEXT, fiscal_year INTEGER, fiscal_period TEXT, posting_date TEXT,
      gl_account TEXT, account_type TEXT, amount NUMERIC, currency TEXT, debit_credit TEXT, business_unit TEXT, cost_center TEXT,
      document_id TEXT, source_system TEXT, data_version TEXT NOT NULL)`);
    if (opts.rows) this.seed(opts.rows);
    if (opts.planRows) this.seedPlan(opts.planRows);
  }

  describe(): string { return 'SIMULATED lakehouse (not live)'; }

  seed(rows: GoldRowInput[]): void {
    const ins = this.db.prepare(`INSERT INTO ${this.view} (${COLUMNS.join(', ')}) VALUES (${COLUMNS.map(() => '?').join(', ')})`);
    for (const r of rows) ins.run(...COLUMNS.map((c) => (r as Record<string, unknown>)[c] === undefined ? null : (r as Record<string, unknown>)[c] as string | number | null));
  }

  seedPlan(rows: GoldPlanRowInput[]): void {
    const cols = [...COLUMNS, 'data_version'] as const;
    const ins = this.db.prepare(`INSERT INTO ${this.planView} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`);
    for (const r of rows) ins.run(...cols.map((c) => (r as Record<string, unknown>)[c] === undefined ? null : (r as Record<string, unknown>)[c] as string | number | null));
  }

  /** Make the next `times` calls fail with a classified error. */
  failNext(kind: SqlErrorKind, times = 1, retryAfterMs?: number): void { for (let i = 0; i < times; i++) this.faults.push({ kind, retryAfterMs }); }
  /** Make the next call throw a raw driver-style error whose text contains a secret-looking string (to prove it never surfaces). */
  failNextWithRawSecret(): void { this.faults.push('raw-secret-error'); }
  setDelay(ms: number): void { this.delayMs = ms; }
  rowCount(): number { return (this.db.prepare(`SELECT COUNT(*) AS n FROM ${this.view}`).get() as { n: number }).n; }

  async query(stmt: BuiltStatement, opts: { signal?: AbortSignal; timeoutMs: number }): Promise<SqlRow[]> {
    this.calls.push(stmt);
    if (opts.signal?.aborted) throw new AdapterError('ABORTED', 'The request was cancelled.');
    if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
    if (opts.signal?.aborted) throw new AdapterError('ABORTED', 'The request was cancelled.');
    const fault = this.faults.shift();
    if (fault === 'raw-secret-error') throw new Error('Login failed for user app-1234 at host secret.example.invalid password=sup3r-s3cret-value');
    if (fault) throw new SqlTransportError(fault.kind, 'simulated fault', fault.retryAfterMs);
    if (stmt.template === 'schema_discovery') {
      const [schema, table] = this.view.includes('.') ? this.view.split('.') as [string, string] : ['main', this.view];
      const asked = Object.fromEntries(stmt.params.map((p) => [p.name, p.value]));
      if (asked['table'] !== table || (asked['schema'] !== schema && !(schema === 'main' && asked['schema'] === 'dbo'))) return [];
      return (this.db.prepare(`PRAGMA ${schema}.table_info(${table})`).all() as Array<{ name: string; type: string; notnull: number }>)
        .map((c) => ({ COLUMN_NAME: c.name, DATA_TYPE: c.type.toLowerCase(), IS_NULLABLE: c.notnull ? 'NO' : 'YES' }));
    }
    const bind = Object.fromEntries(stmt.params.map((p) => [p.name, p.value]));
    return this.db.prepare(stmt.text).all(bind) as SqlRow[];
  }
}

/** Gold rows for fixture records. Every record becomes its own single-line document (document balance check stays off for these). */
export function goldRowsFromRecords(records: readonly FinanceRecord[], tenant: string, source = 'FIXTURE'): GoldRowInput[] {
  return records.map((r) => ({
    tenant_id: tenant, record_id: r.recordId, company_code: r.companyCode, fiscal_year: r.fiscalYear, fiscal_period: r.fiscalPeriod,
    posting_date: r.postingDate, gl_account: r.glAccount, account_type: r.accountType, amount: r.amount, currency: r.currency,
    debit_credit: r.debitCredit, business_unit: r.businessUnit ?? null, cost_center: r.costCenter ?? null, document_id: `DOC-${r.recordId}`, source_system: source
  }));
}
