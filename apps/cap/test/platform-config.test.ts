/**
 * Platform configuration, egress allowlist and the reference-only registry contract (G2-12).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PlatformConnectionSchema, ReferenceSchema, looksLikeSecret, PlatformCapabilityFlagsSchema } from '@sria/contracts';
import { loadConfig, ConfigError } from '../srv/lib/config/app-config.ts';
import { hostMatchesAllowlist, parseAllowedHosts, invalidHostPatterns } from '../srv/lib/config/egress.ts';

const ENDPOINTS = JSON.stringify({ default: { host: 'abc123.datawarehouse.example.net', database: 'sria_gold', tenantId: 'contoso-tenant', clientId: '11111111-2222-3333-4444-555555555555' } });
const FABRIC = { FINANCE_DATA_PROVIDER: 'fabric', FABRIC_ENDPOINTS: ENDPOINTS, FABRIC_ALLOWED_HOSTS: '*.datawarehouse.example.net' };
const problems = (env: Record<string, string>) => { try { loadConfig(env); return []; } catch (e) { if (e instanceof ConfigError) return e.problems; throw e; } };

describe('platform configuration', () => {
  it('defaults keep everything off: mock provider, no endpoints, Datasphere slot off', () => {
    const c = loadConfig({});
    assert.equal(c.financeProvider, 'mock'); assert.deepEqual(c.fabric.endpoints, {}); assert.equal(c.datasphereSlot, false);
    assert.equal(c.fabric.verified, false); assert.equal(c.fabric.goldView, 'gold.fin_journal_line'); assert.deepEqual(c.fabric.allowedHosts, []);
  });
  it('a valid fabric setup loads in the local tier; the config object carries no secret', () => {
    const c = loadConfig({ APP_ENV_TIER: 'local', ...FABRIC, FABRIC_CRED__DEFAULT: 'sup3r-s3cret-value' });
    assert.equal(c.financeProvider, 'fabric'); assert.equal(c.fabric.endpoints['default']!.database, 'sria_gold');
    assert.ok(!JSON.stringify(c).includes('sup3r-s3cret-value'), 'the secret is never read into configuration');
  });
  it('the fabric provider needs its default endpoint, the data product and an egress allowlist covering the host', () => {
    assert.match(problems({ FINANCE_DATA_PROVIDER: 'fabric' }).join('|'), /requires FABRIC_ENDPOINTS to define the endpoint "default"/);
    assert.match(problems({ ...FABRIC, DATA_PRODUCT: 'off' }).join('|'), /requires DATA_PRODUCT=on/);
    assert.match(problems({ ...FABRIC, FABRIC_ALLOWED_HOSTS: '' }).join('|'), /not covered by FABRIC_ALLOWED_HOSTS/);
    assert.match(problems({ ...FABRIC, FABRIC_ALLOWED_HOSTS: '*.other.example.org' }).join('|'), /not covered by FABRIC_ALLOWED_HOSTS/);
    assert.match(problems({ ...FABRIC, FABRIC_DEFAULT_ENDPOINT: 'other' }).join('|'), /endpoint "other"/);
  });
  it('an allowlist entry must be an exact host or *.suffix; a bare wildcard is refused', () => {
    for (const bad of ['*', '*.', 'a b.example.com', 'https://x.example.com', 'x.example.com/path']) {
      assert.match(problems({ ...FABRIC, FABRIC_ALLOWED_HOSTS: `*.datawarehouse.example.net,${bad}` }).join('|'), /invalid entries/, bad);
    }
  });
  it('endpoint entries are validated and the offending value is never echoed', () => {
    const secretValue = 'sup3r-s3cret-value-xyz';
    const withSecretKey = problems({ ...FABRIC, FABRIC_ENDPOINTS: JSON.stringify({ default: { host: 'abc123.datawarehouse.example.net', database: 'd', tenantId: 't', clientId: 'c', clientSecret: secretValue } }) });
    assert.ok(withSecretKey.length > 0 && !withSecretKey.join('|').includes(secretValue), 'an unknown field (such as a secret) is refused without echoing it');
    const notJson = problems({ ...FABRIC, FABRIC_ENDPOINTS: `{password=${secretValue}` });
    assert.match(notJson.join('|'), /not valid JSON/); assert.ok(!notJson.join('|').includes(secretValue));
    for (const host of ['https://abc.datawarehouse.example.net', 'abc.datawarehouse.example.net:1433', 'user:pass@abc.datawarehouse.example.net', 'abc.datawarehouse.example.net/path']) {
      const p = problems({ ...FABRIC, FABRIC_ENDPOINTS: JSON.stringify({ default: { host, database: 'd', tenantId: 't', clientId: 'c' } }) });
      assert.ok(p.length > 0 && !p.join('|').includes('user:pass'), host);
    }
  });
  it('pilot and production refuse an unverified fabric provider; verification is an explicit operator attestation', () => {
    for (const tier of ['pilot', 'production']) {
      const env = { ...FABRIC, APP_ENV_TIER: tier, AI_RUNTIME_PROVIDER: 'replay', AI_REPLAY_FILE: 'x.json' };
      const unverified = problems(env);
      assert.match(unverified.join('|'), /cannot use an unverified fabric provider/, tier);
      assert.deepEqual(problems({ ...env, FABRIC_VERIFIED: 'true' }).filter((p) => /fabric/i.test(p) && /verified/i.test(p)), [], tier);
    }
  });
  it('the Datasphere provider is a labelled fixture slot: needs the slot flag, is synthetic, and is refused in pilot and production', () => {
    assert.match(problems({ FINANCE_DATA_PROVIDER: 'datasphere' }).join('|'), /requires DATASPHERE_SLOT=on/);
    const c = loadConfig({ FINANCE_DATA_PROVIDER: 'datasphere', DATASPHERE_SLOT: 'on', APP_ENV_TIER: 'local' });
    assert.equal(c.financeProvider, 'datasphere'); assert.equal(c.isSynthetic, true);
    for (const tier of ['pilot', 'production']) {
      assert.match(problems({ FINANCE_DATA_PROVIDER: 'datasphere', DATASPHERE_SLOT: 'on', APP_ENV_TIER: tier, AI_RUNTIME_PROVIDER: 'replay', AI_REPLAY_FILE: 'x.json' }).join('|'), /fixture-only slot and is not live/, tier);
    }
  });
  it('the gold view name and token scope are validated, never free text', () => {
    for (const view of ['gold.fin_journal_line; DROP TABLE x', 'Gold.Fin', "gold.'x'", 'a.b.c', 'gold.']) assert.ok(problems({ FABRIC_GOLD_VIEW: view }).length > 0, view);
    assert.equal(loadConfig({ FABRIC_GOLD_VIEW: 'fin_journal_line' }).fabric.goldView, 'fin_journal_line');
    assert.ok(problems({ FABRIC_TOKEN_SCOPE: 'http://insecure/.default' }).length > 0);
  });
});

describe('egress allowlist matching', () => {
  it('matches exact hosts and *.suffix (at least one label), case-insensitively', () => {
    const allow = parseAllowedHosts(' Exact.Example.com , *.datawarehouse.example.net ');
    assert.deepEqual(allow, ['exact.example.com', '*.datawarehouse.example.net']);
    assert.ok(hostMatchesAllowlist('EXACT.example.com', allow));
    assert.ok(hostMatchesAllowlist('abc123.datawarehouse.example.net', allow));
    assert.ok(hostMatchesAllowlist('a.b.datawarehouse.example.net', allow));
  });
  it('refuses look-alike, parent and malformed hosts; an empty list allows nothing', () => {
    const allow = ['*.datawarehouse.example.net', 'exact.example.com'];
    for (const bad of ['datawarehouse.example.net', 'xdatawarehouse.example.net', 'abc.datawarehouse.example.net.evil.com', 'evil.com/abc.datawarehouse.example.net', 'abc.datawarehouse.example.net:1433', 'a b.datawarehouse.example.net', '', 'exact.example.com.evil.com']) {
      assert.equal(hostMatchesAllowlist(bad, allow), false, bad);
    }
    assert.equal(hostMatchesAllowlist('exact.example.com', []), false);
    assert.deepEqual(invalidHostPatterns(['*', 'ok.example.com', '*.ok.example.com', 'bad host']), ['*', 'bad host']);
  });
});

describe('registry contract: references only, never secrets', () => {
  const ok = { tenantId: 'TENANT_A', alias: 'fabric-main', platformType: 'fabric', endpointRef: 'gold-main', credentialRef: 'fabric-sp-main' };
  it('accepts aliases', () => {
    const c = PlatformConnectionSchema.parse(ok);
    assert.equal(c.status, 'ACTIVE'); assert.equal(c.verified, false); assert.deepEqual(c.capabilities, { documentBalanceCheck: false, badRowPolicy: 'flag', planVersions: false });
  });
  it('rejects every value that looks like a URL, connection string, token, key or secret', () => {
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVPmB92K27uhbUJU1p1r_wW1gFWFOEjXk';
    const bad = ['https://abc.datawarehouse.fabric.microsoft.com', 'Server=tcp:x,1433;Password=hunter2', 'password=hunter2', 'sk-abcdefghijklmnop1234', jwt, 'Bearer abcdefghijklmnopqrstuvwxyz', 'user:pass@host', 'has space', '1starts-with-digit', '', 'x'.repeat(101),
      'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8S9t0U1v2', '0123456789abcdef0123456789abcdef'];
    for (const v of bad) {
      assert.equal(ReferenceSchema.safeParse(v).success, false, v.slice(0, 40));
      assert.equal(PlatformConnectionSchema.safeParse({ ...ok, endpointRef: v }).success, false);
      assert.equal(PlatformConnectionSchema.safeParse({ ...ok, credentialRef: v }).success, false);
    }
    assert.ok(looksLikeSecret(jwt) && !looksLikeSecret('fabric-sp-main'));
  });
  it('has no field in which a secret could be stored (strict) and requires an endpoint reference for platforms', () => {
    for (const extra of ['clientSecret', 'password', 'token', 'connectionString', 'host']) assert.equal(PlatformConnectionSchema.safeParse({ ...ok, [extra]: 'x' }).success, false, extra);
    assert.equal(PlatformConnectionSchema.safeParse({ ...ok, endpointRef: undefined }).success, false);
    assert.equal(PlatformConnectionSchema.safeParse({ ...ok, platformType: 's4hana', endpointRef: undefined }).success, true);
    assert.equal(PlatformConnectionSchema.safeParse({ ...ok, platformType: 'oracle' }).success, false);
  });
  it('capability flags are a strict, closed set', () => {
    assert.equal(PlatformCapabilityFlagsSchema.safeParse({ documentBalanceCheck: true, badRowPolicy: 'refuse' }).success, true);
    assert.equal(PlatformCapabilityFlagsSchema.safeParse({ runRawSql: true }).success, false);
    assert.equal(PlatformCapabilityFlagsSchema.safeParse({ badRowPolicy: 'ignore' }).success, false);
  });
});
