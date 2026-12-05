/**
 * Plan-version reads through the platform query layer (G2-13).
 * The plan template is a SECOND fixed template next to journal_lines. It reads only the plan view,
 * always carries the tenant, company and data_version predicates, and a forged or hostile statement
 * (or plan) that tries to reach another version, another view or another tenant is refused before send.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { QueryPlanSchema } from '@sria/contracts';
import { buildStatement, PLAN_SELECT_COLUMNS } from '../../apps/cap/srv/dataproduct/platform/query-builder.ts';
import type { BuiltStatement } from '../../apps/cap/srv/dataproduct/platform/query-builder.ts';
import { validateStatement, QueryPolicyError } from '../../apps/cap/srv/dataproduct/platform/query-validator.ts';
import { planHash, makePlan } from '../../apps/cap/srv/dataproduct/platform/query-plan.ts';

const VIEW = 'gold.fin_plan_line';
const PLAN = { template: 'plan_lines', tenantId: 'TENANT_A', entities: ['1000'], fiscalYear: 2026, periodFrom: '01', periodTo: '12', dataVersion: 'budget', limit: 51, offset: 0 } as const;
const build = (p: unknown = PLAN, dialect: 'tsql' | 'sqlite' = 'tsql') => buildStatement(p, { dialect, view: VIEW });
const forge = (mutate: (s: BuiltStatement) => void): BuiltStatement => { const s = structuredClone(build()); mutate(s); return s; };
const ruleOf = (s: BuiltStatement, opts: { plan?: unknown } = {}): string => {
  try { validateStatement(s, { expectedTenant: 'TENANT_A', allowedView: VIEW, ...(opts.plan ? { plan: opts.plan as never } : {}) }); } catch (e) { if (e instanceof QueryPolicyError) return e.rule; throw e; }
  return 'ACCEPTED';
};
const param = (s: BuiltStatement, name: string) => s.params.find((p) => p.name === name)!;

describe('plan_lines template', () => {
  it('has the exact fixed text: plan columns, tenant + company + version predicates, bound parameters', () => {
    const s = build();
    assert.equal(s.text,
      `SELECT ${PLAN_SELECT_COLUMNS.join(', ')} FROM gold.fin_plan_line WHERE tenant_id = @tenant AND company_code IN (@e0) AND fiscal_year = @fy AND fiscal_period >= @pf AND fiscal_period <= @pt AND data_version = @dv ` +
      'ORDER BY company_code, fiscal_period, document_id, record_id, gl_account, amount, debit_credit OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY');
    assert.equal(param(s, 'dv').value, 'budget');
    assert.ok(!s.text.includes('budget'), 'the version is a bound parameter, never text');
    assert.ok(PLAN_SELECT_COLUMNS.includes('data_version'));
  });
  it('a business-unit filter sits before the version predicate and is bound', () => {
    const s = build({ ...PLAN, businessUnit: 'BU_ADMIN' });
    assert.ok(s.text.includes(' AND business_unit = @bu AND data_version = @dv '));
    assert.ok(!s.text.includes('BU_ADMIN'));
  });
  it('the SQLite simulator dialect differs only in the row window', () => {
    assert.equal(build(PLAN, 'tsql').text.replace(' OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY', ''), build(PLAN, 'sqlite').text.replace(' LIMIT @limit OFFSET @offset', ''));
  });
  it('a valid built statement passes the independent validator, with and without the plan check', () => {
    assert.equal(ruleOf(build()), 'ACCEPTED');
    assert.equal(ruleOf(build(), { plan: PLAN }), 'ACCEPTED');
  });
  it('each plan version produces a different audit hash (a budget read is never audited as a forecast read)', () => {
    const h = (dataVersion: string) => planHash(QueryPlanSchema.parse({ ...PLAN, dataVersion }));
    assert.equal(new Set([h('budget'), h('forecast'), h('scenario')]).size, 3);
    assert.notEqual(h('budget'), planHash(QueryPlanSchema.parse({ ...PLAN, template: 'journal_lines', dataVersion: undefined })));
  });
  it('makePlan carries the version only for the plan template', () => {
    const q = { companyCodes: ['1000'], fiscalYear: 2026, periodFrom: '01', periodTo: '12', dataVersion: 'budget' as const };
    assert.equal(makePlan('plan_lines', q, 'TENANT_A', { offset: 0, pageSize: 50 }).dataVersion, 'budget');
    assert.equal(makePlan('journal_lines', q, 'TENANT_A', { offset: 0, pageSize: 50 }).dataVersion, undefined);
  });
});

describe('hostile PLANS are refused before a statement exists', () => {
  const bad: Array<[string, Record<string, unknown>]> = [
    ['plan_lines with no version', { dataVersion: undefined }],
    ['plan_lines asking for "actual" (actuals live in the journal view)', { dataVersion: 'actual' }],
    ['an unknown version', { dataVersion: 'prior_year' }],
    ['a version with SQL in it', { dataVersion: "budget' OR 1=1 --" }],
    ['a version with different case', { dataVersion: 'BUDGET' }],
    ['a version as an array', { dataVersion: ['budget', 'forecast'] }],
    ['a version as an empty string', { dataVersion: '' }],
    ['journal_lines carrying a version', { template: 'journal_lines' }],
    ['unbalanced_documents carrying a version', { template: 'unbalanced_documents' }],
    ['no tenant', { tenantId: '' }],
    ['no entities', { entities: [] }]
  ];
  for (const [name, patch] of bad) {
    it(name, () => {
      const plan = { ...PLAN, ...patch };
      assert.equal(QueryPlanSchema.safeParse(plan).success, false, 'the plan schema refuses it');
      assert.throws(() => build(plan), 'and so no statement can be built from it');
    });
  }
});

describe('forged STATEMENTS are refused by the validator', () => {
  it('the version parameter changed to "actual"', () => assert.equal(ruleOf(forge((s) => { param(s, 'dv').value = 'actual'; })), 'version'));
  it('the version parameter changed to an unknown version', () => assert.equal(ruleOf(forge((s) => { param(s, 'dv').value = 'prior_year'; })), 'version'));
  it('the version parameter carrying SQL', () => assert.notEqual(ruleOf(forge((s) => { param(s, 'dv').value = "budget' OR '1'='1"; })), 'ACCEPTED'));
  it('the version parameter as a number', () => assert.notEqual(ruleOf(forge((s) => { param(s, 'dv').value = 1; })), 'ACCEPTED'));
  it('the version parameter removed', () => assert.notEqual(ruleOf(forge((s) => { s.params = s.params.filter((p) => p.name !== 'dv'); })), 'ACCEPTED'));
  it('the version predicate removed from the text', () => assert.notEqual(ruleOf(forge((s) => { s.text = s.text.replace(' AND data_version = @dv', ''); })), 'ACCEPTED'));
  it('the version predicate weakened to an OR', () => assert.notEqual(ruleOf(forge((s) => { s.text = s.text.replace('AND data_version = @dv', 'OR data_version = @dv'); })), 'ACCEPTED'));
  it('the version predicate made always true', () => assert.notEqual(ruleOf(forge((s) => { s.text = s.text.replace('data_version = @dv', 'data_version = data_version'); })), 'ACCEPTED'));
  it('a second version parameter added', () => assert.notEqual(ruleOf(forge((s) => { s.params.push({ name: 'dv', type: 'string', value: 'forecast' }); })), 'ACCEPTED'));
  it('the actual journal view substituted for the plan view', () => assert.notEqual(ruleOf(forge((s) => { s.text = s.text.replace('gold.fin_plan_line', 'gold.fin_journal_line'); })), 'ACCEPTED'));
  it('a comma-joined second view', () => assert.notEqual(ruleOf(forge((s) => { s.text = s.text.replace('FROM gold.fin_plan_line', 'FROM gold.fin_plan_line, gold.fin_journal_line'); })), 'ACCEPTED'));
  it('a UNION with the journal view', () => assert.notEqual(ruleOf(forge((s) => { s.text += ' UNION SELECT * FROM gold.fin_journal_line'; })), 'ACCEPTED'));
  it('the tenant predicate removed', () => assert.notEqual(ruleOf(forge((s) => { s.text = s.text.replace('tenant_id = @tenant AND ', ''); })), 'ACCEPTED'));
  it('the tenant parameter pointing at another tenant', () => assert.notEqual(ruleOf(forge((s) => { param(s, 'tenant').value = 'TENANT_B'; })), 'ACCEPTED'));
  it('a column outside the plan select list', () => assert.notEqual(ruleOf(forge((s) => { s.text = s.text.replace('SELECT tenant_id,', 'SELECT * , tenant_id,'); })), 'ACCEPTED'));
  it('a plan statement checked against a plan that asks for a different version', () => {
    assert.equal(ruleOf(build(), { plan: { ...PLAN, dataVersion: 'forecast' } }), 'canonical');
  });
  it('a journal statement carrying a version parameter', () => {
    const j = buildStatement({ ...PLAN, template: 'journal_lines', dataVersion: undefined }, { dialect: 'tsql', view: 'gold.fin_journal_line' });
    j.params.push({ name: 'dv', type: 'string', value: 'budget' });
    assert.notEqual((() => { try { validateStatement(j, { expectedTenant: 'TENANT_A', allowedView: 'gold.fin_journal_line' }); return 'ACCEPTED'; } catch (e) { return (e as QueryPolicyError).rule; } })(), 'ACCEPTED');
  });
});
