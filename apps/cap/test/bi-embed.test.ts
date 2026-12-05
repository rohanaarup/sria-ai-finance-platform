/**
 * Embedded BI (G2-14, ADR-025): the embed-token service and its configuration.
 *
 * Everything here uses the STUB token provider: its values are NOT Power BI tokens and open nothing.
 * What this proves: the capability is off by default and refused with the stub in pilot/production;
 * a token is minted only after the backend authorises the caller for ONE registered, embeddable
 * report of the caller's tenant; it expires; it is rate limited; it never appears in an audit event,
 * an error, a serialised service or a link. What it does NOT prove: that real Power BI embedding
 * works. No capacity exists, the real provider is not built, and D-24 is undecided.
 */
import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { EmbedTokenResponseSchema } from '@sria/contracts';
import { EmbedTokenService, EmbedTokenError, StubEmbedTokenProvider } from '../srv/bi/embed-token-service.ts';
import type { EmbedAuditEvent } from '../srv/bi/embed-token-service.ts';
import { setBiReports, resetBiReports, listBiLinks, getBiLink } from '../srv/bi/bi-links.ts';
import { loadConfig, ConfigError } from '../srv/lib/config/app-config.ts';

const rep = (tenant: string, reportId: string, o: Record<string, unknown> = {}) => ({ tenantId: tenant, reportId, title: `Report ${reportId}`, platform: 'powerbi', url: `https://app.powerbi.com/groups/me/reports/${reportId}`, embeddable: true, allowedRoles: [], status: 'ACTIVE', ...o });
const A = { tenant: 'TENANT_A', userId: 'alice', roles: ['FinanceAnalyst'] };
const B = { tenant: 'TENANT_B', userId: 'bob', roles: ['FinanceAnalyst'] };
let audits: EmbedAuditEvent[];
let clock = 1_800_000_000_000;
const svc = (o: Partial<ConstructorParameters<typeof EmbedTokenService>[0]> = {}) =>
  new EmbedTokenService({ enabled: true, ttlSeconds: 300, audit: (e) => { audits.push(e); }, now: () => clock, provider: new StubEmbedTokenProvider(() => clock), ...o });
const denied = async (p: Promise<unknown>, reason: string) => assert.rejects(p, (e: unknown) => e instanceof EmbedTokenError && e.reason === reason);

beforeEach(() => {
  audits = []; clock = 1_800_000_000_000; resetBiReports();
  setBiReports([rep('TENANT_A', 'finance_overview'), rep('TENANT_A', 'link_only', { embeddable: false }), rep('TENANT_A', 'mgr_only', { allowedRoles: ['FinanceManager'] }), rep('TENANT_A', 'gone', { status: 'DISABLED' }), rep('TENANT_B', 'b_report')]);
});

describe('configuration', () => {
  it('embedding is OFF by default and the stub is the only provider', () => {
    const c = loadConfig({});
    assert.equal(c.biEmbed.enabled, false); assert.equal(c.biEmbed.provider, 'stub'); assert.equal(c.biEmbed.ttlSeconds, 300);
  });
  it('can be switched on in mock and local tiers', () => {
    assert.equal(loadConfig({ BI_EMBED: 'on' }).biEmbed.enabled, true);
    assert.equal(loadConfig({ APP_ENV_TIER: 'mock', BI_EMBED: 'on' }).biEmbed.enabled, true);
  });
  it('is refused with the stub in the pilot and production tiers, and says why', () => {
    assert.throws(() => loadConfig({ NODE_ENV: 'production', APP_ENV_TIER: 'pilot', BI_EMBED: 'on' }), (e: unknown) => e instanceof ConfigError && /BI_EMBED with the stub provider/.test(e.message));
    assert.throws(() => loadConfig({ NODE_ENV: 'production', APP_ENV_TIER: 'production', BI_EMBED: 'on', FINANCE_DATA_PROVIDER: 's4hana', FINANCE_S4HANA_DESTINATION_NAME: 'X', AI_RUNTIME_PROVIDER: 'openai' }), /BI_EMBED/);
    assert.equal(loadConfig({ NODE_ENV: 'production', APP_ENV_TIER: 'pilot', BI_EMBED: 'off' }).biEmbed.enabled, false);
  });
  it('rejects an unknown provider and a ttl outside 30–600 seconds', () => {
    for (const env of [{ BI_EMBED_PROVIDER: 'powerbi' }, { BI_EMBED: 'yes' }, { BI_EMBED_TTL_SECONDS: '29' }, { BI_EMBED_TTL_SECONDS: '601' }, { BI_EMBED_TTL_SECONDS: 'abc' }, { BI_EMBED_TTL_SECONDS: '0' }, { BI_EMBED_TTL_SECONDS: '-5' }]) assert.throws(() => loadConfig(env), ConfigError, JSON.stringify(env));
    assert.equal(loadConfig({ BI_EMBED_TTL_SECONDS: '30' }).biEmbed.ttlSeconds, 30);
    assert.equal(loadConfig({ BI_EMBED_TTL_SECONDS: '600' }).biEmbed.ttlSeconds, 600);
  });
});

describe('embed-token service', () => {
  it('with the capability off, refuses every request and says to use the link', async () => {
    const s = svc({ enabled: false });
    assert.equal(s.enabled, false);
    await assert.rejects(s.issue({ ...A, reportId: 'finance_overview' }), (e: unknown) => e instanceof EmbedTokenError && e.reason === 'DISABLED' && /link/.test(e.message));
    assert.equal(audits[0]!.action, 'EMBED_TOKEN_DENIED'); assert.equal(audits[0]!.reason, 'DISABLED');
  });
  it('mints a short-lived token for one registered, embeddable report of the caller\'s tenant', async () => {
    const r = await svc().issue({ ...A, reportId: 'finance_overview' });
    EmbedTokenResponseSchema.parse(r);
    assert.equal(r.reportId, 'finance_overview'); assert.equal(r.stub, true);
    assert.equal(Date.parse(r.expiresAt) - clock, 300_000);
    assert.match(r.token, /^stub-[0-9a-f]{48}$/);
  });
  it('the ttl is clamped to 30–600 seconds whatever the caller of the service configured', async () => {
    assert.equal(Date.parse((await svc({ ttlSeconds: 99999 }).issue({ ...A, reportId: 'finance_overview' })).expiresAt) - clock, 600_000);
    assert.equal(Date.parse((await svc({ ttlSeconds: 1 }).issue({ ...A, reportId: 'finance_overview' })).expiresAt) - clock, 30_000);
  });
  it('every token is different', async () => {
    const s = svc({ rateLimit: { max: 100, windowMs: 60_000 } });
    const set = new Set<string>(); for (let i = 0; i < 20; i++) set.add((await s.issue({ ...A, reportId: 'finance_overview' })).token);
    assert.equal(set.size, 20);
  });
  it('a user of tenant B cannot get a token for tenant A\'s report, and the answer is the same as for a report that does not exist', async () => {
    const s = svc();
    const messages: string[] = [];
    for (const reportId of ['finance_overview', 'does_not_exist']) {
      await assert.rejects(s.issue({ ...B, reportId }), (e: unknown) => { messages.push((e as Error).message); return e instanceof EmbedTokenError && e.reason === 'NOT_FOUND'; });
    }
    assert.equal(messages[0], messages[1]);
    // and tenant B CAN embed its own report
    assert.equal((await s.issue({ ...B, reportId: 'b_report' })).reportId, 'b_report');
  });
  it('refuses a report that is link-only, DISABLED, or restricted to another role, all as NOT_FOUND', async () => {
    const s = svc();
    for (const reportId of ['link_only', 'gone', 'mgr_only']) await denied(s.issue({ ...A, reportId }), 'NOT_FOUND');
    assert.equal((await s.issue({ ...A, roles: ['FinanceManager'], reportId: 'mgr_only' })).reportId, 'mgr_only');
  });
  it('refuses hostile report ids without throwing anything but a typed denial', async () => {
    const s = svc();
    for (const reportId of ['', '../x', "a'b", '<x>', 'a'.repeat(500), '__proto__', 'constructor', '${x}']) await denied(s.issue({ ...A, reportId }), 'NOT_FOUND');
  });
  it('is rate limited per tenant and user, and recovers after the window', async () => {
    const s = svc({ rateLimit: { max: 3, windowMs: 60_000 } });
    for (let i = 0; i < 3; i++) await s.issue({ ...A, reportId: 'finance_overview' });
    await denied(s.issue({ ...A, reportId: 'finance_overview' }), 'RATE_LIMITED');
    assert.equal((await s.issue({ ...B, reportId: 'b_report' })).reportId, 'b_report', 'another user is not affected');
    clock += 61_000;
    assert.ok(await s.issue({ ...A, reportId: 'finance_overview' }));
  });
  it('a denied request does not use up the rate limit', async () => {
    const s = svc({ rateLimit: { max: 2, windowMs: 60_000 } });
    for (let i = 0; i < 5; i++) await denied(s.issue({ ...A, reportId: 'nope' }), 'NOT_FOUND');
    assert.ok(await s.issue({ ...A, reportId: 'finance_overview' }));
  });
  it('the audit trail records the report alias and the expiry, never the token', async () => {
    const r = await svc().issue({ ...A, reportId: 'finance_overview' });
    await denied(svc().issue({ ...B, reportId: 'finance_overview' }), 'NOT_FOUND');
    assert.equal(audits.length, 2);
    assert.deepEqual(audits[0], { tenant: 'TENANT_A', userId: 'alice', action: 'EMBED_TOKEN_ISSUED', reportId: 'finance_overview', expiresAt: r.expiresAt });
    assert.ok(!JSON.stringify(audits).includes(r.token));
    assert.ok(!JSON.stringify(audits).includes('https://'), 'no link in the audit trail');
  });
  it('the token appears nowhere except the response: not in errors, serialised services or providers', async () => {
    const s = svc();
    const r = await s.issue({ ...A, reportId: 'finance_overview' });
    assert.ok(!JSON.stringify(s).includes(r.token));
    assert.ok(!JSON.stringify(new StubEmbedTokenProvider()).includes(r.token));
    const failing = svc({ provider: { stub: true, async mint() { throw new Error(`boom ${r.token}`); } } });
    await assert.rejects(failing.issue({ ...A, reportId: 'finance_overview' }), (e: unknown) => !(e instanceof EmbedTokenError));
    assert.equal(audits.filter((e) => e.action === 'EMBED_TOKEN_ISSUED').length, 1, 'a failed mint is not recorded as issued');
  });
  it('the response is flagged stub, so no screen can mistake it for a real Power BI token', async () => {
    assert.equal((await svc().issue({ ...A, reportId: 'finance_overview' })).stub, true);
  });
});

describe('link-out is independent of embedding', () => {
  it('lists and opens the caller\'s reports with embedding off', () => {
    assert.deepEqual(listBiLinks('TENANT_A', ['FinanceAnalyst']).map((l) => l.reportId), ['finance_overview', 'link_only']);
    assert.equal(getBiLink({ tenant: 'TENANT_A', roles: ['FinanceAnalyst'], reportId: 'link_only' }).available, true);
  });
  it('a manager sees the manager-only report, an analyst does not, and no other tenant sees anything of tenant A', () => {
    assert.ok(listBiLinks('TENANT_A', ['FinanceManager']).some((l) => l.reportId === 'mgr_only'));
    assert.ok(!listBiLinks('TENANT_A', ['FinanceAnalyst']).some((l) => l.reportId === 'mgr_only'));
    assert.deepEqual(listBiLinks('TENANT_B', ['FinanceAnalyst']).map((l) => l.reportId), ['b_report']);
    assert.deepEqual(listBiLinks('TENANT_C', ['FinanceAnalyst']), []);
  });
  it('a link never carries a token or any credential', () => {
    for (const l of listBiLinks('TENANT_A', ['FinanceManager'])) { const u = new URL(l.url); assert.equal(u.search, ''); assert.equal(u.username, ''); assert.equal(u.hash, ''); }
  });
});
