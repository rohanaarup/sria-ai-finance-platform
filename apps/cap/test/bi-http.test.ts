/**
 * BiService over HTTP (G2-14): tenant scoping from the verified token, link-out without embedding,
 * the embed capability flag, cross-tenant embed refusal, and the audit trail (no token, no link).
 * SYNTHETIC; the embed provider is the STUB (its tokens are not Power BI tokens).
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import cds from '@sap/cds';
import { resetBiReports } from '../srv/bi/bi-links.ts';
import { ensureAccessLoaded } from '../srv/dataproduct/access.ts';
import { setEmbedServiceForTests } from '../srv/bi-service.ts';
import { EmbedTokenService, StubEmbedTokenProvider } from '../srv/bi/embed-token-service.ts';

const here = dirname(fileURLToPath(import.meta.url));
(cds.env.requires as any).db = { kind: 'sqlite', impl: '@cap-js/sqlite', credentials: { url: ':memory:' }, pool: { min: 1, max: 1, acquireTimeoutMillis: 10000 } };
const test = cds.test(resolve(here, '..'));
await test;
const axios = test.axios as any;
axios.defaults.validateStatus = () => true;
const as = (user: string) => ({ auth: { username: user, password: 'dev' } });
const get = (user: string, url: string) => axios.get(url, as(user));
const post = (user: string, url: string, data: unknown) => axios.post(url, data, as(user));
const S = '/api/v1/bi';
const WS_A = '11111111-1111-4111-8111-aaaaaaaaaaaa', WS_B = '22222222-2222-4222-8222-bbbbbbbbbbbb';
const rep = (tenantId: string, reportId: string, o: Record<string, unknown> = {}) => ({ tenantId, reportId, title: `Report ${reportId}`, platform: 'powerbi', url: `https://app.powerbi.com/groups/me/reports/${reportId}`, embeddable: true, allowedRoles: '[]', status: 'ACTIVE', ...o });
const audits: any[] = [];
const embedOn = () => setEmbedServiceForTests(new EmbedTokenService({ enabled: true, ttlSeconds: 120, provider: new StubEmbedTokenProvider(), audit: (e) => { audits.push(e); } }));

before(async () => {
  // real rows in the real tables (one transaction = one connection: an in-memory database is per connection)
  await (cds.db as any).tx(async (tx: any) => {
    await tx.run(INSERT.into('sria.finance.Organizations').entries([{ ID: 'TENANT_A', code: 'A', name: 'Org A' }, { ID: 'TENANT_B', code: 'B', name: 'Org B' }]));
    await tx.run(INSERT.into('sria.finance.Workspaces').entries([{ ID: WS_A, organization_ID: 'TENANT_A', code: 'WA', name: 'Workspace A' }, { ID: WS_B, organization_ID: 'TENANT_B', code: 'WB', name: 'Workspace B' }]));
    await tx.run(INSERT.into('sria.finance.DataSourceReferences').entries([
      { workspace_ID: WS_A, alias: 'a-lake', sourceType: 'fabric', endpointRef: 'gold-main', credentialRef: 'fabric-sp-main', capabilities: '{}', status: 'ACTIVE', verified: false },
      { workspace_ID: WS_B, alias: 'b-lake', sourceType: 'fabric', endpointRef: 'gold-main', credentialRef: 'fabric-sp-main', capabilities: '{}', status: 'ACTIVE', verified: false }
    ]));
    await tx.run(INSERT.into('sria.finance.BiReportReferences').entries([
      rep('TENANT_A', 'finance_overview'), rep('TENANT_A', 'link_only', { embeddable: false }), rep('TENANT_B', 'b_report'),
      rep('TENANT_A', 'with_token', { url: 'https://app.powerbi.com/x?access_token=abc' }) // must be skipped on load, never served
    ]));
  });
  resetBiReports();
  await ensureAccessLoaded();
});
after(() => { resetBiReports(); setEmbedServiceForTests(null); });

describe('BiService over HTTP', () => {
  it('lists the caller\'s own reports and nothing of another tenant', async () => {
    const a = JSON.parse((await get('analyst', `${S}/reports()`)).data.value);
    const b = JSON.parse((await get('analyst_b', `${S}/reports()`)).data.value);
    assert.deepEqual(a.map((r: any) => r.reportId), ['finance_overview', 'link_only'], 'the row carrying a token in its link was skipped');
    assert.deepEqual(b.map((r: any) => r.reportId), ['b_report']);
  });
  it('lists data sources without any endpoint or credential detail', async () => {
    const r = await get('analyst', `${S}/dataSources()`);
    assert.equal(r.status, 200);
    assert.equal(JSON.parse(r.data.value)[0].alias, 'a-lake');
    assert.ok(!/gold-main|fabric-sp-main|endpointRef|credentialRef/.test(JSON.stringify(r.data)));
    const other = JSON.parse((await get('analyst_b', `${S}/dataSources()`)).data.value);
    assert.deepEqual(other.map((s: any) => s.alias), ['b-lake']);
  });
  it('requires authentication, a role and a tenant', async () => {
    assert.equal((await axios.get(`${S}/reports()`)).status, 401);
    assert.equal((await get('norole', `${S}/reports()`)).status, 403);
    assert.ok([400, 403].includes((await get('notenant', `${S}/reports()`)).status));
  });
  it('reports the embed capability as OFF by default', async () => {
    setEmbedServiceForTests(null);
    const r = await get('analyst', `${S}/embedStatus()`);
    assert.equal(r.status, 200); assert.equal(r.data.enabled, false); assert.equal(r.data.stubProvider, true);
  });
  it('with embedding off, embedToken is refused (403) and link-out still works', async () => {
    setEmbedServiceForTests(null);
    const r = await post('analyst', `${S}/embedToken`, { reportId: 'finance_overview' });
    assert.equal(r.status, 403); assert.match(JSON.stringify(r.data), /link/);
    assert.equal((await get('analyst', `${S}/reports()`)).status, 200);
  });
  it('with embedding on, the caller gets a short-lived stub token for their own report only', async () => {
    embedOn();
    const r = await post('analyst', `${S}/embedToken`, { reportId: 'finance_overview' });
    assert.equal(r.status, 200); assert.equal(r.data.stub, true); assert.equal(r.data.reportId, 'finance_overview'); assert.match(r.data.token, /^stub-/);
    assert.ok(Date.parse(r.data.expiresAt) > Date.now());
  });
  it('a user of tenant B cannot obtain a token for tenant A\'s report: 404, identical to a report that does not exist', async () => {
    embedOn();
    const cross = await post('analyst_b', `${S}/embedToken`, { reportId: 'finance_overview' });
    const missing = await post('analyst_b', `${S}/embedToken`, { reportId: 'nope' });
    assert.equal(cross.status, 404); assert.equal(missing.status, 404);
    assert.deepEqual(cross.data, missing.data);
    assert.equal((await post('analyst_b', `${S}/embedToken`, { reportId: 'b_report' })).status, 200);
  });
  it('refuses a link-only report and hostile ids (404, never a token)', async () => {
    embedOn();
    for (const reportId of ['link_only', '', "a'b", '../x', 'a'.repeat(300)]) {
      const r = await post('analyst', `${S}/embedToken`, { reportId });
      assert.equal(r.status, 404, reportId);
      assert.ok(!/stub-/.test(JSON.stringify(r.data)));
    }
  });
  it('is rate limited (429)', async () => {
    setEmbedServiceForTests(new EmbedTokenService({ enabled: true, ttlSeconds: 120, rateLimit: { max: 2, windowMs: 60_000 }, provider: new StubEmbedTokenProvider() }));
    assert.equal((await post('manager', `${S}/embedToken`, { reportId: 'finance_overview' })).status, 200);
    assert.equal((await post('manager', `${S}/embedToken`, { reportId: 'finance_overview' })).status, 200);
    assert.equal((await post('manager', `${S}/embedToken`, { reportId: 'finance_overview' })).status, 429);
  });
  it('writes audit rows with the report alias and expiry, and never the token or a link', async () => {
    setEmbedServiceForTests(null); // the real audit writer (database), with embedding still off: a DENIED row
    await post('analyst', `${S}/embedToken`, { reportId: 'finance_overview' });
    // switch on with the real database audit writer
    const { EmbedTokenService: S2 } = await import('../srv/bi/embed-token-service.ts');
    const real = new S2({ enabled: true, ttlSeconds: 90, provider: new StubEmbedTokenProvider(), audit: async (e) => {
      await (cds as any).db.tx({ user: new (cds as any).User.Privileged() }, (tx: any) => tx.run(INSERT.into('sria.finance.AuditEvents').entries({ organizationId: e.tenant, workspaceId: 'BI', userId: e.userId, action: e.action, sourceSystem: 'BI_EMBED', details: `report=${e.reportId}${e.expiresAt ? ` expires=${e.expiresAt}` : ''}` })));
    } });
    setEmbedServiceForTests(real);
    const r = await post('analyst', `${S}/embedToken`, { reportId: 'finance_overview' });
    assert.equal(r.status, 200);
    const rows = await (cds as any).db.run(SELECT.from('sria.finance.AuditEvents').where({ sourceSystem: 'BI_EMBED' }));
    assert.ok(rows.length >= 1);
    const all = JSON.stringify(rows);
    assert.ok(!all.includes(r.data.token) && !all.includes('https://') && !all.includes('stub-'));
    assert.match(all, /report=finance_overview/);
  });
});
