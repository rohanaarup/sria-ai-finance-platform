/**
 * Templated query builder (G2-12, ADR-023).
 *
 * The ONLY place SQL text is produced. Every statement is assembled from fixed fragments:
 *  - one allowlisted view (the gold layer view, from configuration, never from a request),
 *  - a fixed column list per template (columns come from the gold-layer contract, never from input),
 *  - a mandatory tenant predicate and a mandatory company-code predicate,
 *  - values only as bound parameters (@name), never as literals,
 *  - a mandatory row window (paging).
 * Two dialects share one template: 'tsql' for the Fabric SQL analytics endpoint and 'sqlite' for the
 * in-memory simulator, so the simulator runs the same logic that production runs.
 */
import { QueryPlanSchema, GOLD_FIN_JOURNAL_LINE_COLUMNS } from '@sria/contracts';
import type { QueryPlan } from '@sria/contracts';
import { planHash } from './query-plan.ts';

export type Dialect = 'tsql' | 'sqlite';
export interface SqlParam { name: string; type: 'int' | 'string'; value: number | string }
export interface BuiltStatement {
  template: QueryPlan['template'] | 'ping' | 'schema_discovery';
  dialect: Dialect;
  text: string;
  params: SqlParam[];
  /** sha256 of the plan values (audit). Empty for the constant ping statement. */
  planHash: string;
  view: string;
}

/** Same pattern as FABRIC_GOLD_VIEW; checked again here so the builder is safe on its own. */
export const VIEW_PATTERN = /^[a-z][a-z0-9_]{0,40}(\.[a-z][a-z0-9_]{0,60})?$/;

/** journal_lines select list = the gold row contract, in a fixed order. */
export const JOURNAL_SELECT_COLUMNS: readonly string[] = [
  'tenant_id', ...Object.keys(GOLD_FIN_JOURNAL_LINE_COLUMNS.contract), 'document_id', 'source_system'
];
/** plan_lines select list = the journal columns plus the plan version the row belongs to. */
export const PLAN_SELECT_COLUMNS: readonly string[] = [...JOURNAL_SELECT_COLUMNS, 'data_version'];
const IMBALANCE_EXPR = "ROUND(SUM(CASE WHEN debit_credit = 'D' THEN amount ELSE -amount END), 2)";
/** unbalanced_documents select list (fixed). */
export const UNBALANCED_SELECT_LIST = ['company_code', 'document_id', 'currency', `${IMBALANCE_EXPR} AS imbalance`, 'MIN(fiscal_period) AS fiscal_period'] as const;
export const IMBALANCE_HAVING = `${IMBALANCE_EXPR} <> 0`;

const paging = (d: Dialect) => d === 'tsql' ? 'OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY' : 'LIMIT @limit OFFSET @offset';

/** Build the statement for a plan. Re-validates the plan; throws ZodError for anything outside the schema. */
export function buildStatement(planInput: unknown, opts: { dialect: Dialect; view: string }): BuiltStatement {
  const plan = QueryPlanSchema.parse(planInput);
  if (!VIEW_PATTERN.test(opts.view)) throw new Error('view name is not an allowlisted identifier');
  const params: SqlParam[] = [{ name: 'tenant', type: 'string', value: plan.tenantId }];
  const entityNames = plan.entities.map((e, i) => { params.push({ name: `e${i}`, type: 'string', value: e }); return `@e${i}`; });
  params.push({ name: 'fy', type: 'int', value: plan.fiscalYear }, { name: 'pf', type: 'string', value: plan.periodFrom }, { name: 'pt', type: 'string', value: plan.periodTo });
  let businessUnit = '';
  if (plan.businessUnit !== undefined) { params.push({ name: 'bu', type: 'string', value: plan.businessUnit }); businessUnit = ' AND business_unit = @bu'; }
  if (plan.template === 'plan_lines') params.push({ name: 'dv', type: 'string', value: plan.dataVersion! });
  params.push({ name: 'limit', type: 'int', value: plan.limit }, { name: 'offset', type: 'int', value: plan.offset });

  const where = `WHERE tenant_id = @tenant AND company_code IN (${entityNames.join(', ')}) AND fiscal_year = @fy AND fiscal_period >= @pf AND fiscal_period <= @pt`;
  let text: string;
  if (plan.template === 'journal_lines') {
    text = `SELECT ${JOURNAL_SELECT_COLUMNS.join(', ')} FROM ${opts.view} ${where}${businessUnit} ` +
      `ORDER BY company_code, fiscal_period, document_id, record_id, gl_account, amount, debit_credit ${paging(opts.dialect)}`;
  } else if (plan.template === 'plan_lines') {
    text = `SELECT ${PLAN_SELECT_COLUMNS.join(', ')} FROM ${opts.view} ${where}${businessUnit} AND data_version = @dv ` +
      `ORDER BY company_code, fiscal_period, document_id, record_id, gl_account, amount, debit_credit ${paging(opts.dialect)}`;
  } else {
    text = `SELECT ${UNBALANCED_SELECT_LIST.join(', ')} FROM ${opts.view} ${where} AND document_id IS NOT NULL ` +
      `GROUP BY company_code, document_id, currency HAVING ${IMBALANCE_HAVING} ORDER BY company_code, document_id ${paging(opts.dialect)}`;
  }
  return { template: plan.template, dialect: opts.dialect, text, params, planHash: planHash(plan), view: opts.view };
}

/**
 * Column metadata of the gold view, for the discovery script (docs/data/FABRIC-FIELD-EVIDENCE.md).
 * Reads the catalog, never a data row, so it carries no tenant predicate; it is a fixed text with two
 * bound names and is checked by exact comparison in the validator. The adapter never builds it.
 */
export const SCHEMA_DISCOVERY_TEXT = 'SELECT COLUMN_NAME, DATA_TYPE, IS_NULLABLE FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = @schema AND TABLE_NAME = @table ORDER BY ORDINAL_POSITION';
export function buildSchemaDiscovery(view: string, dialect: Dialect): BuiltStatement {
  if (!VIEW_PATTERN.test(view)) throw new Error('view name is not an allowlisted identifier');
  const [schema, table] = view.includes('.') ? view.split('.') as [string, string] : ['dbo', view];
  return { template: 'schema_discovery', dialect, text: SCHEMA_DISCOVERY_TEXT, params: [{ name: 'schema', type: 'string', value: schema }, { name: 'table', type: 'string', value: table }], planHash: '', view };
}

/** The only statements that are not data queries: a constant reachability probe and the catalog lookup above. */
export function buildPing(dialect: Dialect): BuiltStatement {
  return { template: 'ping', dialect, text: 'SELECT 1 AS ok', params: [], planHash: '', view: '' };
}
