/**
 * Query / policy validator (G2-12, ADR-023).
 *
 * Runs on the FINAL statement, immediately before it is sent. It does not trust the builder: it
 * re-checks the text and parameters against hard rules, and (when the plan is supplied) requires
 * the statement to be identical to a fresh rebuild from that plan. Anything else is refused before
 * a connection is opened, so a forged or buggy statement can never reach the platform.
 *
 * Rules (each has a hostile test):
 *  - read-only: a single SELECT; no statement separators, comments, quotes, wildcards, sub-selects,
 *    set operators or any write / DDL / execute keyword;
 *  - exactly one source, and it is the allowlisted gold view;
 *  - the tenant predicate `tenant_id = @tenant` is present and bound to the verified tenant;
 *  - the company-code predicate is present and bound;
 *  - every value is a bound parameter of the expected type; the set of @names equals the set of params;
 *  - the selected columns are exactly the contract columns of the template;
 *  - a row window is present and within the limit.
 */
import { GOLD_MAX_PAGE } from '@sria/contracts';
import type { QueryPlan } from '@sria/contracts';
import { buildStatement, JOURNAL_SELECT_COLUMNS, PLAN_SELECT_COLUMNS, UNBALANCED_SELECT_LIST, IMBALANCE_HAVING, SCHEMA_DISCOVERY_TEXT } from './query-builder.ts';
import type { BuiltStatement } from './query-builder.ts';

export class QueryPolicyError extends Error {
  readonly rule: string;
  constructor(rule: string, message: string) {
    super(message);
    this.name = 'QueryPolicyError';
    this.rule = rule;
  }
}

const FORBIDDEN = /\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|EXEC|EXECUTE|MERGE|TRUNCATE|GRANT|REVOKE|UNION|INTERSECT|EXCEPT|INTO|OPENROWSET|OPENQUERY|OPENDATASOURCE|BULK|WAITFOR|SHUTDOWN|DECLARE|PRAGMA|ATTACH|DETACH)\b|\b(xp|sp)_/i;
const PARAM_NAME = /^(tenant|e\d{1,2}|fy|pf|pt|bu|dv|limit|offset)$/;
const INT_PARAMS = new Set(['fy', 'limit', 'offset']);

function fail(rule: string, message: string): never { throw new QueryPolicyError(rule, message); }

export interface ValidateOptions {
  /** The verified tenant of the request: the tenant parameter must equal it. */
  expectedTenant: string;
  /** The allowlisted gold view. */
  allowedView: string;
  /** When given, the statement must equal a fresh rebuild from this plan. */
  plan?: QueryPlan;
  maxLimit?: number;
}

export function validateStatement(stmt: BuiltStatement, opts: ValidateOptions): void {
  const text = stmt?.text;
  if (typeof text !== 'string' || !text.trim()) fail('shape', 'The statement is empty.');
  if (stmt.template === 'ping') {
    if (text !== 'SELECT 1 AS ok' || stmt.params.length) fail('ping', 'Only the constant reachability probe may bypass the data rules.');
    return;
  }
  if (stmt.template === 'schema_discovery') {
    // catalog lookup for the discovery script: exact text, exactly two bound names, nothing else
    if (text !== SCHEMA_DISCOVERY_TEXT) fail('discovery', 'The discovery statement is altered.');
    const names = stmt.params.map((p) => p.name).sort().join(',');
    if (names !== 'schema,table') fail('discovery', 'The discovery statement takes exactly a schema and a table.');
    for (const p of stmt.params) if (p.type !== 'string' || typeof p.value !== 'string' || !/^[a-z][a-z0-9_]{0,60}$/.test(p.value)) fail('discovery', `Parameter @${p.name} is not a plain identifier.`);
    return;
  }
  if (text.length > 4000) fail('shape', 'The statement is too long.');
  if (/;|--|\/\*|\*\/|[\u0000-\u001f]/.test(text)) fail('read-only', 'Statement separators, comments and control characters are not allowed.');
  const noKnownLiteral = text.replace(/'D'/g, '');
  if (/['"`\[\]]/.test(noKnownLiteral)) fail('literals', 'Values must be bound parameters; quotes and quoted identifiers are not allowed.');
  if (!/^SELECT\s/.test(text)) fail('read-only', 'Only a SELECT statement is allowed.');
  if (text.includes('*')) fail('columns', 'Wildcard selects are not allowed.');
  if (FORBIDDEN.test(text)) fail('read-only', 'The statement contains a write, schema or execute keyword.');
  if ((text.match(/\bSELECT\b/gi) ?? []).length !== 1) fail('read-only', 'Sub-selects are not allowed.');

  const from = [...text.matchAll(/\bFROM\s+([A-Za-z0-9_.]+)/g)];
  if (from.length !== 1) fail('source', 'Exactly one source is required.');
  if (from[0]![1] !== opts.allowedView) fail('source', 'The source is not the allowlisted gold view.');

  // parameters
  const names = [...text.matchAll(/@([A-Za-z0-9_]+)/g)].map((m) => m[1]!);
  const declared = stmt.params.map((p) => p.name);
  if (new Set(declared).size !== declared.length) fail('params', 'Duplicate parameter names.');
  for (const n of names) if (!declared.includes(n)) fail('params', `The statement uses an undeclared parameter @${n}.`);
  for (const p of stmt.params) {
    if (!PARAM_NAME.test(p.name)) fail('params', `Parameter @${p.name} is not allowed.`);
    if (!names.includes(p.name)) fail('params', `Parameter @${p.name} is declared but not used.`);
    if (INT_PARAMS.has(p.name)) {
      if (p.type !== 'int' || typeof p.value !== 'number' || !Number.isSafeInteger(p.value) || p.value < 0) fail('params', `Parameter @${p.name} must be a non-negative integer.`);
    } else if (p.type !== 'string' || typeof p.value !== 'string' || p.value.length === 0 || p.value.length > 100) fail('params', `Parameter @${p.name} must be a short non-empty string.`);
  }
  const get = (n: string) => stmt.params.find((p) => p.name === n)?.value;

  // tenancy and entity predicates
  if (!/\bWHERE tenant_id = @tenant AND /.test(text)) fail('tenant', 'The tenant predicate is missing.');
  // The allowlisted view must be followed DIRECTLY by the tenant predicate: no second source, comma join, JOIN or alias can sit in between.
  if (!text.includes(` FROM ${opts.allowedView} WHERE tenant_id = @tenant AND `)) fail('source', 'The source must be the single allowlisted view, directly followed by the tenant predicate.');
  if (get('tenant') !== opts.expectedTenant) fail('tenant', 'The tenant parameter does not match the verified tenant.');
  const inList = /\bcompany_code IN \((@e\d{1,2}(?:, @e\d{1,2})*)\)/.exec(text);
  if (!inList) fail('entity', 'The company-code predicate is missing.');
  for (const n of inList![1]!.split(', ').map((s) => s.slice(1))) {
    const v = get(n);
    if (typeof v !== 'string' || !/^[A-Za-z0-9_]{1,10}$/.test(v)) fail('entity', 'A company code is invalid.');
  }
  for (const n of ['fy', 'pf', 'pt']) if (!names.includes(n)) fail('predicate', `The ${n} predicate is missing.`);

  // row window
  const limit = get('limit'), max = (opts.maxLimit ?? GOLD_MAX_PAGE) + 1;
  const tail = stmt.dialect === 'tsql' ? 'OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY' : 'LIMIT @limit OFFSET @offset';
  if (!text.endsWith(' ' + tail)) fail('limit', 'A row window (paging) is required.');
  if (typeof limit !== 'number' || limit < 1 || limit > max) fail('limit', `The row limit must be between 1 and ${max}.`);

  // selected columns are exactly the contract's
  const m = /^SELECT (.+?) FROM /.exec(text);
  if (!m) fail('columns', 'The select list could not be read.');
  const allowedList = stmt.template === 'journal_lines' ? JOURNAL_SELECT_COLUMNS.join(', ') : stmt.template === 'plan_lines' ? PLAN_SELECT_COLUMNS.join(', ') : UNBALANCED_SELECT_LIST.join(', ');
  if (stmt.template === 'plan_lines') {
    const dv = get('dv');
    if (typeof dv !== 'string' || !['budget', 'forecast', 'scenario'].includes(dv)) fail('version', 'The plan version is not an allowed plan version.');
    if (!/ AND data_version = @dv ORDER BY /.test(text)) fail('version', 'The plan-version predicate is missing.');
  } else if (names.includes('dv')) fail('version', 'Only the plan template may carry a plan version.');
  if (m![1] !== allowedList) fail('columns', 'The selected columns are not the contract columns for this template.');
  if (stmt.template === 'unbalanced_documents' && !text.includes(` HAVING ${IMBALANCE_HAVING} `)) fail('template', 'The balance template is altered.');
  if (stmt.template === 'unbalanced_documents' && names.includes('bu')) fail('template', 'The balance check cannot be narrowed by business unit.');

  // canonical equality with a rebuild from the plan
  if (opts.plan) {
    const rebuilt = buildStatement(opts.plan, { dialect: stmt.dialect, view: opts.allowedView });
    if (rebuilt.text !== stmt.text) fail('canonical', 'The statement differs from the one built from the plan.');
    if (JSON.stringify(rebuilt.params) !== JSON.stringify(stmt.params)) fail('canonical', 'The parameters differ from those built from the plan.');
  }
}
