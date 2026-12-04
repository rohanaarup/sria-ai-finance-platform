/**
 * Adapter conformance: mock adapter, blocked stub and v1 shim (G2-02). The reusable suite lives in
 * conformance-suite.ts; the S/4HANA adapter runs it in apps/cap/test/s4hana-adapter.contract.test.ts.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { AdapterCapabilitiesSchema, SYNTHETIC_FINANCE_RECORDS_V2 } from '@sria/contracts';
import { MockSourceAdapter, S4HanaSourceAdapter, AdapterError, adapterFromV1Provider } from '../../apps/cap/srv/lib/providers/adapter-contract.ts';
import type { AdapterQuery } from '../../apps/cap/srv/lib/providers/adapter-contract.ts';
import { MockFinanceDataProvider } from '../../apps/cap/srv/lib/providers/mock-finance-data-provider.ts';
import { DatasphereSourceAdapter } from '../../apps/cap/srv/lib/providers/datasphere/adapter.ts';
import { runConformance } from './conformance-suite.ts';

const ctx = { tenant: 'T', userId: 'u' };
const QUERIES: AdapterQuery[] = [
  { companyCodes: ['3000'], fiscalYear: 2025, periodFrom: '01', periodTo: '12' },
  { companyCodes: ['1000', '2000'], fiscalYear: 2026, periodFrom: '01', periodTo: '02' },
  { companyCodes: ['3000'], fiscalYear: 2026, periodFrom: '04', periodTo: '06', businessUnit: 'BU_ADMIN' },
  { companyCodes: ['4000', '1000'], fiscalYear: 2026, periodFrom: '02', periodTo: '05' }
];

runConformance('MockSourceAdapter (fixtures v2)', () => new MockSourceAdapter(SYNTHETIC_FINANCE_RECORDS_V2, 50), SYNTHETIC_FINANCE_RECORDS_V2, QUERIES);

// G2-12: the Datasphere slot is a labelled fixture (never live). Enabled, it must meet the same contract as every adapter.
runConformance('DatasphereSourceAdapter slot (enabled, fixtures v2; NOT LIVE)', () => new DatasphereSourceAdapter({ enabled: true, maxPageSize: 50 }), SYNTHETIC_FINANCE_RECORDS_V2, QUERIES);

describe('adapter conformance: Datasphere slot is honest about not being live', () => {
  it('declares itself synthetic and not live, and is switched off unless enabled', async () => {
    const off = new DatasphereSourceAdapter({ enabled: false });
    const caps = AdapterCapabilitiesSchema.parse(off.capabilities());
    assert.equal(caps.sourceType, 'datasphere'); assert.equal(caps.isSynthetic, true);
    assert.match(caps.sourceSystem, /NOT LIVE/); assert.match(caps.apiVersion, /not-live/);
    assert.equal(await off.isAvailable(), false);
    await assert.rejects(off.fetchPage(QUERIES[0]!, ctx, { pageSize: 10 }), (e: unknown) => e instanceof AdapterError && e.code === 'UNAVAILABLE' && /switched off/.test(e.message) && /not a live connection/.test(e.message));
    assert.equal(await new DatasphereSourceAdapter({ enabled: true }).isAvailable(), true);
  });
});

describe('adapter conformance: blocked S/4HANA adapter', () => {
  it('declares capabilities and fails every fetch with a typed UNAVAILABLE error until G2-03', async () => {
    const a = new S4HanaSourceAdapter('S4_DEST');
    AdapterCapabilitiesSchema.parse(a.capabilities());
    assert.equal(await a.isAvailable(), false);
    await assert.rejects(a.fetchPage(QUERIES[0]!, ctx, { pageSize: 10 }), (e: unknown) => e instanceof AdapterError && e.code === 'UNAVAILABLE');
  });
});

describe('v1 provider shim', () => {
  it('a wrapped v1 provider returns only in-query records', async () => {
    const a = adapterFromV1Provider(new MockFinanceDataProvider());
    const p = await a.fetchPage({ companyCodes: ['1000'], fiscalYear: 2026, periodFrom: '01', periodTo: '01' }, ctx, { pageSize: 100 });
    assert.ok(p.records.length > 0 && p.records.every((r) => r.companyCode === '1000' && r.fiscalPeriod === '01'));
  });
});
