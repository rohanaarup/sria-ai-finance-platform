/**
 * Platform and BI tools (G2-14): list_data_sources, open_bi_report, get_variance_vs_plan and the new
 * dataVersion/source arguments of get_finance_metrics. SYNTHETIC data and in-memory registries only.
 *
 * Proves: a tenant sees only its own sources and reports; another tenant's alias or report answers
 * like one that does not exist; no endpoint, credential alias, link or token reaches model context;
 * hostile arguments are rejected before execution; a source that cannot serve a version refuses;
 * plans with the new tools pass the same validator and policy as every other tool.
 */
import { strict as assert } from 'node:assert';
import { describe, it, beforeEach, afterEach } from 'node:test';
import { createGovernedToolRegistry } from '../../../apps/cap/srv/agent/tools/index.ts';
import { extractAllowlistedDigest, formatDigestForModelContext } from '../../../apps/cap/srv/agent/tools/manifest.ts';
import { PlanValidator, PlanValidationError } from '../../../apps/cap/srv/agent/runtime/plan-validator.ts';
import { getPolicyDecisionPoint } from '../../../apps/cap/srv/agent/policy/decision-point.ts';
import { setSourceRefs } from '../../../apps/cap/srv/dataproduct/access.ts';
import type { SourceRefRow } from '../../../apps/cap/srv/dataproduct/access.ts';
import { setBiReports, resetBiReports } from '../../../apps/cap/srv/bi/bi-links.ts';
import { ensureSemanticLoaded } from '../../../apps/cap/srv/semantic/runtime.ts';

const A = { organizationId: 'TENANT_A', userId: 'alice', userRoles: ['FinanceAnalyst'] };
const B = { organizationId: 'TENANT_B', userId: 'bob', userRoles: ['FinanceAnalyst'] };
const NOROLE = { organizationId: 'TENANT_A', userId: 'eve', userRoles: ['ReadOnlyGuest'] };
const row = (tenant: string, alias: string, o: Partial<SourceRefRow> = {}): SourceRefRow => ({ tenantId: tenant, alias, sourceType: 'fabric', endpointRef: 'gold-main', credentialRef: 'fabric-sp-main', capabilities: '{}', status: 'ACTIVE', verified: false, ...o });
const report = (tenant: string, reportId: string, o: Record<string, unknown> = {}) => ({ tenantId: tenant, reportId, title: `Report ${reportId}`, platform: 'powerbi', url: `https://app.powerbi.com/groups/me/reports/${reportId}`, embeddable: false, allowedRoles: [], status: 'ACTIVE', ...o });
const reg = () => createGovernedToolRegistry();

beforeEach(async () => { await ensureSemanticLoaded(); setSourceRefs([]); resetBiReports(); });
afterEach(() => { setSourceRefs([]); resetBiReports(); });

describe('list_data_sources', () => {
  it('with no registry rows, lists the configured default source and the versions it can serve', async () => {
    const out = await reg().execute('list_data_sources', {}, A) as { sources: Array<Record<string, unknown>> };
    assert.equal(out.sources.length, 1);
    assert.deepEqual(out.sources[0], { alias: 'default', platformType: 'mock', label: 'Synthetic demo data', isSynthetic: true, verified: false, status: 'ACTIVE', dataVersions: ['actual', 'budget'], isDefault: true });
  });
  it('lists only the caller\'s tenant\'s sources, and a tenant never sees another tenant\'s alias', async () => {
    setSourceRefs([row('TENANT_A', 'a-lake'), row('TENANT_B', 'b-lake')]);
    const a = await reg().execute('list_data_sources', {}, A) as { sources: Array<{ alias: string }> };
    const b = await reg().execute('list_data_sources', {}, B) as { sources: Array<{ alias: string }> };
    assert.deepEqual(a.sources.map((s) => s.alias), ['a-lake']);
    assert.deepEqual(b.sources.map((s) => s.alias), ['b-lake']);
  });
  it('never returns an endpoint, credential alias, host or capability JSON, in the result or the model digest', async () => {
    setSourceRefs([row('TENANT_A', 'a-lake', { capabilities: '{"planVersions":true}' })]);
    const r = reg();
    const out = await r.execute('list_data_sources', {}, A);
    const digest = JSON.stringify(extractAllowlistedDigest(r.get('list_data_sources')!, out as never));
    for (const s of [JSON.stringify(out), digest, formatDigestForModelContext(r.get('list_data_sources')!, out as never)]) {
      assert.ok(!/gold-main|fabric-sp-main|endpointRef|credentialRef|planVersions|capabilities/.test(s), s);
    }
  });
  it('advertises plan versions only for a connection that has them switched on', async () => {
    setSourceRefs([row('TENANT_A', 'off')]);
    const off = (await reg().execute('list_data_sources', {}, A) as { sources: Array<{ dataVersions: string[] }> }).sources[0]!;
    assert.deepEqual(off.dataVersions, ['actual']);
    setSourceRefs([row('TENANT_A', 'on', { capabilities: '{"planVersions":true}' })]);
    const on = (await reg().execute('list_data_sources', {}, A) as { sources: Array<{ dataVersions: string[] }> }).sources[0]!;
    assert.deepEqual(on.dataVersions, ['actual', 'budget', 'forecast', 'scenario']);
  });
  it('omits DISABLED connections; with several ACTIVE ones none is marked default', async () => {
    setSourceRefs([row('TENANT_A', 'x', { status: 'DISABLED' }), row('TENANT_A', 'y'), row('TENANT_A', 'z')]);
    const out = (await reg().execute('list_data_sources', {}, A) as { sources: Array<{ alias: string; isDefault: boolean }> }).sources;
    assert.deepEqual(out.map((s) => s.alias).sort(), ['y', 'z']);
    assert.ok(out.every((s) => !s.isDefault));
  });
  it('labels a Datasphere row as a fixture slot, not live, and a lakehouse row as a lakehouse (never "S/4HANA")', async () => {
    setSourceRefs([row('TENANT_A', 'd', { sourceType: 'datasphere' })]);
    assert.match(((await reg().execute('list_data_sources', {}, A)) as { sources: Array<{ label: string }> }).sources[0]!.label, /fixture slot, not live/);
    setSourceRefs([row('TENANT_A', 'f')]);
    assert.doesNotMatch(((await reg().execute('list_data_sources', {}, A)) as { sources: Array<{ label: string }> }).sources[0]!.label, /S\/4HANA/);
  });
  it('rejects any argument (the tool takes none) and a caller without a permitted role', async () => {
    await assert.rejects(reg().execute('list_data_sources', { tenant: 'TENANT_B' }, A));
    await assert.rejects(reg().execute('list_data_sources', {}, NOROLE));
  });
});

describe('open_bi_report', () => {
  it('with no BI configured, answers "not available" without an error', async () => {
    const out = await reg().execute('open_bi_report', { reportId: 'finance_overview' }, A) as { available: boolean; reason: string; message: string };
    assert.equal(out.available, false); assert.equal(out.reason, 'NOT_CONFIGURED'); assert.match(out.message, /No BI report is registered/);
  });
  it('returns the link for a registered report of the caller\'s tenant', async () => {
    setBiReports([report('TENANT_A', 'finance_overview')]);
    const out = await reg().execute('open_bi_report', { reportId: 'finance_overview' }, A) as { available: true; link: { url: string; platform: string; embeddable: boolean } };
    assert.equal(out.available, true); assert.equal(out.link.platform, 'powerbi'); assert.match(out.link.url, /^https:\/\/app\.powerbi\.com\//); assert.equal(out.link.embeddable, false);
  });
  it('another tenant\'s report answers exactly like a report that does not exist', async () => {
    setBiReports([report('TENANT_A', 'a_only'), report('TENANT_B', 'b_only')]);
    const cross = await reg().execute('open_bi_report', { reportId: 'b_only' }, A);
    const missing = await reg().execute('open_bi_report', { reportId: 'does_not_exist' }, A);
    assert.deepEqual(cross, missing);
    assert.equal((cross as { available: boolean }).available, false);
  });
  it('a tenant with no report of its own gets "not configured" even though others have reports', async () => {
    setBiReports([report('TENANT_B', 'b_only')]);
    const out = await reg().execute('open_bi_report', { reportId: 'b_only' }, A) as { reason: string };
    assert.equal(out.reason, 'NOT_CONFIGURED');
  });
  it('honours allowed roles and DISABLED status', async () => {
    setBiReports([report('TENANT_A', 'mgr_only', { allowedRoles: ['FinanceManager'] }), report('TENANT_A', 'off', { status: 'DISABLED' }), report('TENANT_A', 'open')]);
    assert.equal(((await reg().execute('open_bi_report', { reportId: 'mgr_only' }, A)) as { available: boolean }).available, false);
    assert.equal(((await reg().execute('open_bi_report', { reportId: 'mgr_only' }, { ...A, userRoles: ['FinanceManager'] })) as { available: boolean }).available, true);
    assert.equal(((await reg().execute('open_bi_report', { reportId: 'off' }, A)) as { available: boolean }).available, false);
  });
  it('the model digest carries the report title and platform but never the link or any token', async () => {
    setBiReports([report('TENANT_A', 'finance_overview')]);
    const r = reg();
    const out = await r.execute('open_bi_report', { reportId: 'finance_overview' }, A);
    const text = formatDigestForModelContext(r.get('open_bi_report')!, out as never);
    assert.ok(text.includes('finance_overview') && text.includes('powerbi'));
    assert.ok(!/https?:|app\.powerbi\.com|url/i.test(text), text);
  });
  it('registered rows that could carry credentials are refused when loaded, never served', async () => {
    const bad = [
      report('TENANT_A', 'http', { url: 'http://app.powerbi.com/x' }),
      report('TENANT_A', 'userinfo', { url: 'https://user:pw@app.powerbi.com/x' }),
      report('TENANT_A', 'token', { url: 'https://app.powerbi.com/x?access_token=abc' }),
      report('TENANT_A', 'token2', { url: 'https://app.powerbi.com/x?Token=abc' }),
      report('TENANT_A', 'sig', { url: 'https://example.invalid/x?sig=abc' }),
      report('TENANT_A', 'frag', { url: 'https://app.powerbi.com/x#access_token=abc' }),
      report('TENANT_A', 'js', { url: 'javascript:alert(1)' }),
      report('TENANT_A', 'jwt', { url: 'https://app.powerbi.com/x?v=eyJhbGciOiJIUzI1NiJ9abcdef' }),
      report('TENANT_A', 'long', { url: `https://app.powerbi.com/x?v=${'a'.repeat(80)}` }),
      report('TENANT_A', 'space', { url: 'https://app.powerbi.com/x y' }),
      report('TENANT_A', 'title', { title: '<script>x</script>' }),
      report('TENANT_A', 'platform', { platform: 'tableau' }),
      report('TENANT_A', 'bad id!', {}),
      report('TENANT_A', 'extra', { token: 'abc' })
    ];
    const res = setBiReports([...bad, report('TENANT_A', 'good')]);
    assert.equal(res.loaded, 1); assert.equal(res.rejected, bad.length);
    for (const b of bad) {
      const out = await reg().execute('open_bi_report', { reportId: b.reportId.replace(/[^A-Za-z0-9_-]/g, '') || 'x' }, A) as { available: boolean };
      assert.equal(out.available, false, b.reportId);
    }
  });
  it('rejects hostile report ids before execution', async () => {
    const hostile = ['', ' ', '../etc/passwd', 'a b', 'a;b', "a'b", 'a"b', '<x>', 'a/b', '1abc', '-abc', '_abc', 'a'.repeat(65), 'a\0b', '${x}', '{{x}}', 'a%00b', 'a\nb', 'https://evil.example', 'a.b'];
    for (const reportId of hostile) await assert.rejects(reg().execute('open_bi_report', { reportId }, A), `[${JSON.stringify(reportId)}]`);
    for (const bad of [{}, { reportId: 5 }, { reportId: null }, { reportId: ['a'] }, { reportId: 'ok', extra: 1 }, { reportId: { $ne: 1 } }, [], null, 'x']) await assert.rejects(reg().execute('open_bi_report', bad as never, A));
  });
  it('rejects a caller without a permitted role', async () => {
    setBiReports([report('TENANT_A', 'finance_overview')]);
    await assert.rejects(reg().execute('open_bi_report', { reportId: 'finance_overview' }, NOROLE));
  });
});

describe('get_finance_metrics: dataVersion and source arguments', () => {
  const base = { companyCode: '1000', fiscalYear: 2026, metrics: ['total_revenue'] };
  const revenue = (o: { metrics: Array<{ metricId: string; value: number }> }) => o.metrics.find((m) => m.metricId === 'total_revenue')!.value;
  it('omitting the version means actual; budget reads the budget; the result names the version', async () => {
    const act = await reg().execute('get_finance_metrics', base, A) as { dataVersion: string; metrics: Array<{ metricId: string; value: number }> };
    const bud = await reg().execute('get_finance_metrics', { ...base, dataVersion: 'budget' }, A) as { dataVersion: string; metrics: Array<{ metricId: string; value: number }> };
    assert.equal(act.dataVersion, 'actual'); assert.equal(revenue(act), 350000);
    assert.equal(bud.dataVersion, 'budget'); assert.equal(revenue(bud), 420000);
  });
  it('a version the source cannot serve is refused, never answered with actuals', async () => {
    for (const v of ['forecast', 'scenario']) await assert.rejects(reg().execute('get_finance_metrics', { ...base, dataVersion: v }, A), /not available/);
  });
  it('the version appears in the model digest', async () => {
    const r = reg();
    const out = await r.execute('get_finance_metrics', { ...base, dataVersion: 'budget' }, A);
    assert.equal((extractAllowlistedDigest(r.get('get_finance_metrics')!, out as never) as { dataVersion: string }).dataVersion, 'budget');
  });
  it('the source argument accepts the tenant\'s own alias and refuses every other, with one message', async () => {
    setSourceRefs([row('TENANT_A', 'a-lake'), row('TENANT_B', 'b-lake')]);
    // a-lake is a fabric alias without a transport in this test: the CHOICE is valid, the read then fails at the platform, not at validation
    const own = await reg().execute('get_finance_metrics', { ...base, source: 'a-lake' }, A).then(() => 'ok', (e: Error) => e.message);
    assert.doesNotMatch(String(own), /not available for this workspace/);
    const cross = await reg().execute('get_finance_metrics', { ...base, source: 'b-lake' }, A).then(() => 'ok', (e: Error) => e.message);
    const nothing = await reg().execute('get_finance_metrics', { ...base, source: 'nope' }, A).then(() => 'ok', (e: Error) => e.message);
    assert.match(String(cross), /not available for this workspace/);
    assert.equal(cross, nothing, 'another tenant\'s alias is indistinguishable from an unknown one');
  });
  it('"default" is accepted when the tenant has no registry rows, and refused when it has its own connection', async () => {
    assert.ok(await reg().execute('get_finance_metrics', { ...base, source: 'default' }, A));
    setSourceRefs([row('TENANT_A', 'a-lake')]);
    await assert.rejects(reg().execute('get_finance_metrics', { ...base, source: 'default' }, A), /not available for this workspace/);
  });
  const badVersions: unknown[] = ['Actual', 'ACTUAL', 'BUDGET', 'plan', 'prior_year', 'budget ', ' budget', 'budget;', "budget'--", 'budget\0', '', ' ', 'null', 'undefined', 0, 1, true, false, ['budget'], { v: 'budget' }, null, '../budget', '${budget}', 'budget\nactual', 'a'.repeat(5000)];
  for (const v of badVersions) it(`rejects dataVersion ${JSON.stringify(v)?.slice(0, 30)}`, async () => { await assert.rejects(reg().execute('get_finance_metrics', { ...base, dataVersion: v } as never, A)); });
  const badSources: unknown[] = ['', ' ', '1abc', '-x', '_x', 'a b', 'a;b', "a'b", 'a"b', '<x>', 'a/b', '../x', 'a\0b', '${x}', 'a%20b', 'https://evil.example', 'a'.repeat(101), 0, true, ['a'], { a: 1 }, null, 'a\nb', "x' OR '1'='1", 'a,b'];
  for (const s of badSources) it(`rejects source ${JSON.stringify(s)?.slice(0, 30)}`, async () => { await assert.rejects(reg().execute('get_finance_metrics', { ...base, source: s } as never, A)); });
});

describe('get_variance_vs_plan', () => {
  const base = { companyCode: '1000', fiscalYear: 2026, metrics: ['total_revenue', 'net_profit'], compareTo: 'budget' };
  it('returns the hand-checked variance with both provenances', async () => {
    const out = await reg().execute('get_variance_vs_plan', base, A) as { converted: boolean; entries: Array<{ metricId: string; variance: string; variancePercent: string | null }>; provenance: { actual: { dataVersion: string }; plan: { dataVersion: string } } };
    const e = (id: string) => out.entries.find((x) => x.metricId === id)!;
    assert.deepEqual([e('total_revenue').variance, e('total_revenue').variancePercent], ['-70000.00', '-16.67']);
    assert.deepEqual([e('net_profit').variance, e('net_profit').variancePercent], ['-93000.00', '-43.66']);
    assert.equal(out.converted, false); assert.equal(out.provenance.actual.dataVersion, 'actual'); assert.equal(out.provenance.plan.dataVersion, 'budget');
  });
  it('the model digest carries the numbers, the versions and a compact provenance, but not the full provenance object', async () => {
    const r = reg();
    const out = await r.execute('get_variance_vs_plan', base, A);
    const d = extractAllowlistedDigest(r.get('get_variance_vs_plan')!, out as never) as { provenance: { plan: Record<string, unknown> }; entries: unknown[] };
    assert.ok(d.entries.length >= 2); assert.equal(d.provenance.plan['dataVersion'], 'budget');
    assert.ok(!('qualityFlags' in d.provenance.plan));
  });
  it('refuses a plan version the source cannot serve (no actuals in its place)', async () => {
    for (const compareTo of ['forecast', 'scenario']) await assert.rejects(reg().execute('get_variance_vs_plan', { ...base, compareTo }, A), /not available/);
  });
  it('does not accept "actual" as the comparison (a variance against itself is meaningless), nor a missing comparison', async () => {
    await assert.rejects(reg().execute('get_variance_vs_plan', { ...base, compareTo: 'actual' }, A));
    const { compareTo: _c, ...none } = base; await assert.rejects(reg().execute('get_variance_vs_plan', none as never, A));
  });
  it('keeps entity authorisation: a company the user may not read is refused', async () => {
    await assert.rejects(reg().execute('get_variance_vs_plan', { ...base, companyCode: '9999' }, A), /Not permitted/);
  });
  it('validates the source argument against the caller\'s tenant', async () => {
    setSourceRefs([row('TENANT_B', 'b-lake')]);
    await assert.rejects(reg().execute('get_variance_vs_plan', { ...base, source: 'b-lake' }, A), /not available for this workspace/);
  });
  it('rejects hostile arguments before execution', async () => {
    const bad: Array<Record<string, unknown>> = [
      { companyCode: '' }, { companyCode: "1000'; DROP" }, { companyCode: '../1000' }, { companyCode: 1000 }, { fiscalYear: 1999 }, { fiscalYear: 2101 }, { fiscalYear: '2026' }, { fiscalYear: 2026.5 },
      { fiscalPeriod: '00' }, { fiscalPeriod: '17' }, { fiscalPeriod: '1' }, { fiscalPeriod: '2026-01' }, { metrics: [] }, { metrics: ['ebitda'] }, { metrics: 'total_revenue' }, { metrics: Array(11).fill('total_revenue') },
      { compareTo: 'BUDGET' }, { compareTo: 'prior_year' }, { compareTo: '' }, { compareTo: ['budget'] }, { compareTo: null }, { extra: 1 }, { __proto__: { x: 1 }, constructor: 1 }, { source: '' }, { source: 'a b' }
    ];
    for (const patch of bad) await assert.rejects(reg().execute('get_variance_vs_plan', { ...base, ...patch } as never, A), JSON.stringify(patch));
  });
  it('rejects a caller without a permitted role', async () => { await assert.rejects(reg().execute('get_variance_vs_plan', base, NOROLE)); });
});

describe('policy and plan validation for the new tools', () => {
  const step = (tool: string, args: Record<string, unknown>) => ({
    planVersion: '1.0' as const, planId: '22222222-2222-4222-8222-222222222222', goalSummary: 'Revenue versus budget for company 1000 in 2026.',
    steps: [{ stepId: 'step-1', stepNumber: 1, tool, args, purpose: 'Compare actual with budget.', dependsOn: [], expectedOutput: { minRecords: null, requireEntities: null, requireMetrics: null, allowEmpty: true } }],
    createdBy: 'llm' as const, revision: 0
  });
  it('a plan with get_variance_vs_plan passes the validator and is allowed without approval (read-only, aggregate)', () => {
    const v = new PlanValidator({ registry: reg() }).validate(step('get_variance_vs_plan', { companyCode: '1000', fiscalYear: 2026, metrics: ['total_revenue'], compareTo: 'budget' }), A);
    assert.equal(v.requiresApproval, false);
    assert.equal(v.policyDecisionRecords[0]?.decision, 'ALLOW');
  });
  it('read-only platform tools are ALLOWED for permitted roles in every tier and DENIED/blocked for a role without permission', () => {
    const r = reg(); const pdp = getPolicyDecisionPoint();
    for (const tool of ['list_data_sources', 'open_bi_report', 'get_variance_vs_plan']) {
      for (const tier of ['mock', 'local', 'pilot', 'production'] as const) {
        const ok = pdp.evaluateStep({ stepId: 's', tool, args: {} }, r.get(tool), { organizationId: 'TENANT_A', userId: 'u', userRoles: ['FinanceAnalyst'], tier });
        assert.equal(ok.decision, 'ALLOW', `${tool} ${tier}`);
        const no = pdp.evaluateStep({ stepId: 's', tool, args: {} }, r.get(tool), { organizationId: 'TENANT_A', userId: 'u', userRoles: ['ReadOnlyGuest'], tier });
        assert.notEqual(no.decision, 'ALLOW', `${tool} ${tier} (no role)`);
      }
    }
  });
  it('a plan that asks for a plan version of an entity the user may not read is rejected by the validator', () => {
    assert.throws(() => new PlanValidator({ registry: reg() }).validate(step('get_variance_vs_plan', { companyCode: '9999', fiscalYear: 2026, metrics: ['total_revenue'], compareTo: 'budget' }), A), (e: unknown) => e instanceof PlanValidationError);
  });
  it('a plan with an unknown version or a source of the wrong shape is rejected by the validator', () => {
    const v = new PlanValidator({ registry: reg() });
    assert.throws(() => v.validate(step('get_finance_metrics', { companyCode: '1000', fiscalYear: 2026, metrics: ['total_revenue'], dataVersion: 'prior_year' }), A), (e: unknown) => e instanceof PlanValidationError);
    assert.throws(() => v.validate(step('get_finance_metrics', { companyCode: '1000', fiscalYear: 2026, metrics: ['total_revenue'], source: 'a b' }), A), (e: unknown) => e instanceof PlanValidationError);
  });
  it('no model-visible tool can mint an embed token or write a BI report (the registry has no such tool)', () => {
    const names = reg().listToolNames();
    assert.ok(!names.some((n) => /embed|token|register_report|create_report/i.test(n)), names.join(','));
  });
});
