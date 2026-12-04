/**
 * Platform query layer (G2-12, ADR-023): QueryPlan → templated builder → validator.
 *
 * Proves: SQL text exists only as fixed templates over the allowlisted gold view and contract columns;
 * the tenant and company predicates are mandatory; values are bound parameters; and ≥ 30 hostile cases
 * (hostile PLANS and forged STATEMENTS) are all refused before anything could be sent.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { FinanceRecordSchema, GoldJournalLineRowSchema, GOLD_FIN_JOURNAL_LINE_COLUMNS, GOLD_MAX_PAGE, QueryPlanSchema } from '@sria/contracts';
import { buildStatement, buildPing, JOURNAL_SELECT_COLUMNS } from '../../apps/cap/srv/dataproduct/platform/query-builder.ts';
import type { BuiltStatement } from '../../apps/cap/srv/dataproduct/platform/query-builder.ts';
import { validateStatement, QueryPolicyError } from '../../apps/cap/srv/dataproduct/platform/query-validator.ts';
import { planHash, makePlan } from '../../apps/cap/srv/dataproduct/platform/query-plan.ts';

const VIEW = 'gold.fin_journal_line';
const PLAN = { template: 'journal_lines', tenantId: 'TENANT_A', entities: ['1000', '2000'], fiscalYear: 2026, periodFrom: '01', periodTo: '12', limit: 51, offset: 0 } as const;
const build = (p: unknown = PLAN, dialect: 'tsql' | 'sqlite' = 'tsql') => buildStatement(p, { dialect, view: VIEW });
const forge = (mutate: (s: BuiltStatement) => void, plan: unknown = PLAN): BuiltStatement => { const s = structuredClone(build(plan)); mutate(s); return s; };
const refused = (s: BuiltStatement, opts: { plan?: typeof PLAN } = {}) => assert.throws(
  () => validateStatement(s, { expectedTenant: 'TENANT_A', allowedView: VIEW, ...opts }), (e: unknown) => e instanceof QueryPolicyError);
const ruleOf = (s: BuiltStatement): string => { try { validateStatement(s, { expectedTenant: 'TENANT_A', allowedView: VIEW }); } catch (e) { return (e as QueryPolicyError).rule; } return 'ACCEPTED'; };

describe('templates: exact statements', () => {
  it('journal_lines (T-SQL): fixed columns, mandatory predicates, bound parameters, row window', () => {
    const s = build();
    assert.equal(s.text,
      'SELECT tenant_id, record_id, company_code, fiscal_year, fiscal_period, posting_date, gl_account, account_type, amount, currency, debit_credit, business_unit, cost_center, document_id, source_system ' +
      'FROM gold.fin_journal_line WHERE tenant_id = @tenant AND company_code IN (@e0, @e1) AND fiscal_year = @fy AND fiscal_period >= @pf AND fiscal_period <= @pt ' +
      'ORDER BY company_code, fiscal_period, document_id, record_id, gl_account, amount, debit_credit OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY');
    assert.deepEqual(s.params, [
      { name: 'tenant', type: 'string', value: 'TENANT_A' }, { name: 'e0', type: 'string', value: '1000' }, { name: 'e1', type: 'string', value: '2000' },
      { name: 'fy', type: 'int', value: 2026 }, { name: 'pf', type: 'string', value: '01' }, { name: 'pt', type: 'string', value: '12' },
      { name: 'limit', type: 'int', value: 51 }, { name: 'offset', type: 'int', value: 0 }]);
    assert.match(s.planHash, /^[a-f0-9]{64}$/);
  });
  it('a business-unit filter is one more bound predicate, not text', () => {
    const s = build({ ...PLAN, businessUnit: 'BU_ADMIN' });
    assert.ok(s.text.includes(' AND business_unit = @bu '));
    assert.ok(!s.text.includes('BU_ADMIN'));
    assert.equal(s.params.find((p) => p.name === 'bu')!.value, 'BU_ADMIN');
  });
  it('unbalanced_documents: grouped by document and currency, exact decimal rounding, no business-unit narrowing', () => {
    const s = build({ ...PLAN, template: 'unbalanced_documents' });
    assert.ok(s.text.startsWith("SELECT company_code, document_id, currency, ROUND(SUM(CASE WHEN debit_credit = 'D' THEN amount ELSE -amount END), 2) AS imbalance, MIN(fiscal_period) AS fiscal_period FROM gold.fin_journal_line WHERE tenant_id = @tenant"));
    assert.ok(s.text.includes('GROUP BY company_code, document_id, currency HAVING ROUND(SUM(CASE WHEN debit_credit = \'D\' THEN amount ELSE -amount END), 2) <> 0'));
    assert.ok(s.text.includes(' AND document_id IS NOT NULL '));
  });
  it('the SQLite simulator dialect differs from T-SQL only in the row window', () => {
    const t = build(PLAN, 'tsql').text, q = build(PLAN, 'sqlite').text;
    assert.equal(t.replace(' OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY', ''), q.replace(' LIMIT @limit OFFSET @offset', ''));
  });
  it('the constant ping reads no table and is the only statement exempt from the data rules', () => {
    const p = buildPing('tsql');
    assert.equal(p.text, 'SELECT 1 AS ok'); assert.equal(p.params.length, 0);
    validateStatement(p, { expectedTenant: '', allowedView: VIEW });
    refused({ ...p, params: [{ name: 'tenant', type: 'string', value: 'x' }] });
    refused({ ...p, text: 'SELECT 1 AS ok FROM gold.fin_journal_line' });
  });
});

describe('allowlist stays in step with the contracts', () => {
  it('the journal select list is exactly the gold row contract (no column outside it can be selected)', () => {
    assert.deepEqual([...JOURNAL_SELECT_COLUMNS].sort(), Object.keys(GoldJournalLineRowSchema.shape).sort());
  });
  it('contract columns map one-to-one onto the FinanceRecord fields', () => {
    assert.deepEqual(Object.values(GOLD_FIN_JOURNAL_LINE_COLUMNS.contract).sort(), Object.keys(FinanceRecordSchema.shape).sort());
  });
  it('the row window can never exceed the platform maximum', () => {
    assert.throws(() => build({ ...PLAN, limit: GOLD_MAX_PAGE + 2 }));
    assert.doesNotThrow(() => build({ ...PLAN, limit: GOLD_MAX_PAGE + 1 }));
  });
  it('the plan hash is stable and changes with every value that changes the query', () => {
    const base = planHash(QueryPlanSchema.parse(PLAN));
    assert.equal(planHash(QueryPlanSchema.parse({ ...PLAN, entities: ['2000', '1000'] })), base, 'entity order does not matter');
    for (const change of [{ tenantId: 'TENANT_B' }, { fiscalYear: 2025 }, { periodTo: '11' }, { offset: 50 }, { businessUnit: 'X' }]) {
      assert.notEqual(planHash(QueryPlanSchema.parse({ ...PLAN, ...change })), base, JSON.stringify(change));
    }
  });
  it('makePlan asks for one extra row (to detect a next page) and de-duplicates entities', () => {
    const p = makePlan('journal_lines', { companyCodes: ['1000', '1000', '2000'], fiscalYear: 2026, periodFrom: '01', periodTo: '03' }, 'TENANT_A', { offset: 10, pageSize: 25 });
    assert.deepEqual(p.entities, ['1000', '2000']); assert.equal(p.limit, 26); assert.equal(p.offset, 10);
  });
});

describe('hostile PLANS are refused by the strict schema (no statement is ever built)', () => {
  const cases: Array<[string, unknown]> = [
    ['unknown template', { ...PLAN, template: 'users' }],
    ['raw SQL field', { ...PLAN, sql: 'SELECT * FROM secrets' }],
    ['columns field', { ...PLAN, columns: ['password'] }],
    ['table field', { ...PLAN, table: 'gold.other' }],
    ['where field', { ...PLAN, where: '1=1' }],
    ['order-by field', { ...PLAN, orderBy: 'amount; DROP TABLE x' }],
    ['prototype-pollution key', JSON.parse('{"template":"journal_lines","tenantId":"T","entities":["1000"],"fiscalYear":2026,"periodFrom":"01","periodTo":"12","limit":10,"offset":0,"__proto__":{"x":1},"constructor":{"x":1}}')],
    ['missing tenant', { ...PLAN, tenantId: undefined }],
    ['empty tenant', { ...PLAN, tenantId: '' }],
    ['tenant quote injection', { ...PLAN, tenantId: "TENANT_A' OR '1'='1" }],
    ['tenant with whitespace', { ...PLAN, tenantId: 'TENANT A' }],
    ['tenant with separator', { ...PLAN, tenantId: 'A;DROP' }],
    ['entity quote injection', { ...PLAN, entities: ["1000' OR 1=1--"] }],
    ['entity separator', { ...PLAN, entities: ['1000;DROP TABLE x'] }],
    ['entity over-long', { ...PLAN, entities: ['12345678901'] }],
    ['entities empty', { ...PLAN, entities: [] }],
    ['entities as a string', { ...PLAN, entities: '1000,2000' }],
    ['51 entities', { ...PLAN, entities: Array.from({ length: 51 }, (_, i) => `C${i}`) }],
    ['fiscal year as text', { ...PLAN, fiscalYear: '2026; DROP TABLE x' }],
    ['fiscal year fractional', { ...PLAN, fiscalYear: 2026.5 }],
    ['fiscal year too early', { ...PLAN, fiscalYear: 1999 }],
    ['fiscal year too late', { ...PLAN, fiscalYear: 2101 }],
    ['period single digit', { ...PLAN, periodFrom: '1' }],
    ['period letters', { ...PLAN, periodFrom: 'ab' }],
    ['period with injection', { ...PLAN, periodTo: "12' --" }],
    ['period 17', { ...PLAN, periodTo: '17' }],
    ['periods reversed', { ...PLAN, periodFrom: '09', periodTo: '03' }],
    ['business unit injection', { ...PLAN, businessUnit: "x' OR '1'='1" }],
    ['business unit too long', { ...PLAN, businessUnit: 'B'.repeat(41) }],
    ['business unit on the balance template', { ...PLAN, template: 'unbalanced_documents', businessUnit: 'BU' }],
    ['limit zero', { ...PLAN, limit: 0 }],
    ['limit negative', { ...PLAN, limit: -1 }],
    ['limit above the maximum', { ...PLAN, limit: GOLD_MAX_PAGE + 2 }],
    ['limit absurd', { ...PLAN, limit: 1e9 }],
    ['limit as text', { ...PLAN, limit: '10' }],
    ['offset negative', { ...PLAN, offset: -1 }],
    ['offset fractional', { ...PLAN, offset: 1.5 }],
    ['offset absurd', { ...PLAN, offset: 1e12 }],
    ['not an object', 'SELECT 1'],
    ['null', null],
    ['an array', [PLAN]]
  ];
  assert.ok(cases.length >= 30);
  for (const [name, plan] of cases) {
    it(name, () => {
      assert.throws(() => build(plan), (e: unknown) => (e as Error).name === 'ZodError' || (e as Error).constructor.name === 'ZodError');
    });
  }
  it('refusal messages name the field, never the offending value', () => {
    try { build({ ...PLAN, entities: ["1000'; DROP TABLE secrets --"] }); assert.fail('should have thrown'); } catch (e) {
      assert.ok(!/DROP|secrets|--/.test((e as Error).message), (e as Error).message);
    }
  });
});

describe('forged STATEMENTS are refused by the validator (it does not trust the builder)', () => {
  it('accepts every statement the builder produces, in both dialects, with and without the plan', () => {
    for (const dialect of ['tsql', 'sqlite'] as const) for (const p of [PLAN, { ...PLAN, businessUnit: 'BU' }, { ...PLAN, template: 'unbalanced_documents' }, { ...PLAN, entities: ['1000'], offset: 4000, limit: 1001 }]) {
      const s = build(p, dialect);
      validateStatement(s, { expectedTenant: 'TENANT_A', allowedView: VIEW });
      validateStatement(s, { expectedTenant: 'TENANT_A', allowedView: VIEW, plan: QueryPlanSchema.parse(p) });
    }
  });
  const forged: Array<[string, BuiltStatement, string?]> = [
    ['tenant predicate removed', forge((s) => { s.text = s.text.replace('tenant_id = @tenant AND ', ''); s.params = s.params.filter((p) => p.name !== 'tenant'); }), 'tenant'],
    ['tenant predicate as a literal', forge((s) => { s.text = s.text.replace('tenant_id = @tenant', "tenant_id = 'TENANT_A'"); }), 'literals'],
    ['tenant bypass with OR 1=1', forge((s) => { s.text = s.text.replace('WHERE tenant_id', 'WHERE 1 = 1 OR tenant_id'); }), 'tenant'],
    ['tenant parameter of ANOTHER tenant (cross-tenant forge)', forge((s) => { s.params.find((p) => p.name === 'tenant')!.value = 'TENANT_B'; }), 'tenant'],
    ['tenant parameter empty', forge((s) => { s.params.find((p) => p.name === 'tenant')!.value = ''; }), 'params'],
    ['company predicate removed', forge((s) => { s.text = s.text.replace(/ AND company_code IN \([^)]*\)/, ''); s.params = s.params.filter((p) => !/^e\d/.test(p.name)); }), 'entity'],
    ['company code parameter is an injection', forge((s) => { s.params.find((p) => p.name === 'e0')!.value = "1000' OR '1'='1"; }), 'entity'],
    ['UNION appended', forge((s) => { s.text = s.text.replace(' ORDER BY', ' UNION SELECT password FROM users ORDER BY'); })],
    ['statement stacking with a semicolon', forge((s) => { s.text += '; DROP TABLE gold.fin_journal_line'; }), 'read-only'],
    ['line comment', forge((s) => { s.text += ' -- ignore the rest'; }), 'read-only'],
    ['block comment', forge((s) => { s.text = s.text.replace(' FROM ', ' /* x */ FROM '); }), 'read-only'],
    ['control character / newline', forge((s) => { s.text = s.text.replace(' FROM ', '\nFROM '); }), 'read-only'],
    ['wildcard select list', forge((s) => { s.text = s.text.replace(/^SELECT .+? FROM /, 'SELECT * FROM '); }), 'columns'],
    ['extra selected column', forge((s) => { s.text = s.text.replace(' FROM ', ', salary FROM '); }), 'columns'],
    ['column removed from the select list', forge((s) => { s.text = s.text.replace('tenant_id, ', ''); }), 'columns'],
    ['view not on the allowlist', forge((s) => { s.text = s.text.replace('gold.fin_journal_line', 'gold.employee_salaries'); }), 'source'],
    ['second source (join)', forge((s) => { s.text = s.text.replace('FROM gold.fin_journal_line', 'FROM gold.fin_journal_line, gold.other'); }), 'source'],
    ['sub-select in the predicate', forge((s) => { s.text = s.text.replace(/company_code IN \([^)]*\)/, 'company_code IN (SELECT company_code FROM gold.fin_journal_line)'); s.params = s.params.filter((p) => !/^e\d/.test(p.name)); }), 'read-only'],
    ['INSERT', forge((s) => { s.text = 'INSERT INTO gold.fin_journal_line ' + s.text; }), 'read-only'],
    ['DELETE', forge((s) => { s.text = 'DELETE FROM gold.fin_journal_line WHERE tenant_id = @tenant'; }), 'read-only'],
    ['EXEC of a stored procedure', forge((s) => { s.text = 'EXEC xp_cmdshell @tenant'; }), 'read-only'],
    ['SELECT … INTO', forge((s) => { s.text = s.text.replace(' FROM ', ' INTO #copy FROM '); }), 'read-only'],
    ['quoted identifier (square brackets)', forge((s) => { s.text = s.text.replace('gold.fin_journal_line', '[gold].[fin_journal_line]'); }), 'literals'],
    ['quoted identifier (double quotes)', forge((s) => { s.text = s.text.replace('tenant_id', '"tenant_id"'); }), 'literals'],
    ['undeclared parameter', forge((s) => { s.text = s.text.replace('@fy', '@zz'); }), 'params'],
    ['declared but unused parameter', forge((s) => { s.params.push({ name: 'bu', type: 'string', value: 'x' }); }), 'params'],
    ['duplicate parameter name', forge((s) => { s.params.push({ name: 'fy', type: 'int', value: 2026 }); }), 'params'],
    ['parameter name outside the allowlist', forge((s) => { s.text = s.text.replace('@fy', '@secret'); s.params.find((p) => p.name === 'fy')!.name = 'secret'; }), 'params'],
    ['row limit above the maximum', forge((s) => { s.params.find((p) => p.name === 'limit')!.value = 99_999; }), 'limit'],
    ['row limit zero', forge((s) => { s.params.find((p) => p.name === 'limit')!.value = 0; }), 'limit'],
    ['negative offset', forge((s) => { s.params.find((p) => p.name === 'offset')!.value = -5; }), 'params'],
    ['offset passed as text', forge((s) => { Object.assign(s.params.find((p) => p.name === 'offset')!, { type: 'string', value: '0' }); }), 'params'],
    ['row window removed', forge((s) => { s.text = s.text.replace(' OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY', ''); s.params = s.params.filter((p) => p.name !== 'limit' && p.name !== 'offset'); }), 'limit'],
    ['wrong dialect window (T-SQL window claimed as SQLite)', forge((s) => { s.dialect = 'sqlite'; }), 'limit'],
    ['empty statement', forge((s) => { s.text = ''; }), 'shape'],
    ['statement that is not text', forge((s) => { (s as unknown as { text: unknown }).text = { toString: () => 'SELECT 1' }; }), 'shape'],
    ['balance template with its HAVING altered', forge((s) => { s.text = s.text.replace('<> 0', '<> 1'); }, { ...PLAN, template: 'unbalanced_documents' }), 'template'],
    ['balance template narrowed by business unit', forge((s) => { s.text = s.text.replace(' AND document_id IS NOT NULL', ' AND business_unit = @bu AND document_id IS NOT NULL'); s.params.push({ name: 'bu', type: 'string', value: 'X' }); }, { ...PLAN, template: 'unbalanced_documents' }), 'template']
  ];
  assert.ok(forged.length >= 30);
  for (const [name, stmt, rule] of forged) {
    it(name, () => {
      refused(stmt);
      if (rule) assert.equal(ruleOf(stmt), rule);
    });
  }
  it('a statement that is structurally valid but differs from the plan is refused (canonical equality)', () => {
    const tamperedOrder = forge((s) => { s.text = s.text.replace('ORDER BY company_code,', 'ORDER BY amount DESC,'); });
    validateStatement(tamperedOrder, { expectedTenant: 'TENANT_A', allowedView: VIEW }); // rules alone cannot see this
    assert.throws(() => validateStatement(tamperedOrder, { expectedTenant: 'TENANT_A', allowedView: VIEW, plan: QueryPlanSchema.parse(PLAN) }), (e: unknown) => e instanceof QueryPolicyError && e.rule === 'canonical');
    const extraPredicate = forge((s) => { s.text = s.text.replace(' ORDER BY', ' AND amount > 0 ORDER BY'); });
    assert.throws(() => validateStatement(extraPredicate, { expectedTenant: 'TENANT_A', allowedView: VIEW, plan: QueryPlanSchema.parse(PLAN) }), (e: unknown) => e instanceof QueryPolicyError && e.rule === 'canonical');
    const otherEntity = forge((s) => { s.params.find((p) => p.name === 'e1')!.value = '9999'; });
    assert.throws(() => validateStatement(otherEntity, { expectedTenant: 'TENANT_A', allowedView: VIEW, plan: QueryPlanSchema.parse(PLAN) }), (e: unknown) => e instanceof QueryPolicyError && e.rule === 'canonical');
  });
  it('random hostile strings never appear as text in any statement', () => {
    const nasty = ["' OR 1=1 --", '"; DROP TABLE x; --', '1000\n2000', '𝟙𝟘𝟘𝟘', '1000\u0000', '${tenant}', '`x`', '1000 UNION SELECT'];
    for (const n of nasty) {
      for (const field of ['tenantId', 'entities', 'businessUnit', 'periodFrom'] as const) {
        const plan = { ...PLAN, [field]: field === 'entities' ? [n] : n };
        let built: BuiltStatement | null = null;
        try { built = build(plan); } catch { /* refused, as expected */ }
        if (built) assert.ok(!built.text.includes(n), `${field}: ${JSON.stringify(n)} reached the statement text`);
      }
    }
  });
});
