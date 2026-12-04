/**
 * G2-12: the UI never names one data platform after another and never shows a fixture or simulator as live.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { providerLabel, toPlatformType } from '../src/components/layout/provider-label.ts';
import { sourceLabel } from '../src/components/dashboard/provenance-format.ts';

const prov = (sourceType: string, isSynthetic: boolean, v2 = true) => ({
  sourceType, isSynthetic, ...(v2 ? { v2: { sourceType, isSynthetic } } : {})
}) as never;

describe('provider label (system settings)', () => {
  it('names each platform for what it is', () => {
    assert.equal(providerLabel('s4hana'), 'SAP S/4HANA OData');
    assert.equal(providerLabel('fabric'), 'Microsoft Fabric lakehouse (gold layer)');
    assert.match(providerLabel('datasphere'), /fixture slot, not live/);
    assert.equal(providerLabel('mock'), 'Mock Synthetic Provider');
  });
  it('anything unknown is shown as mock, never as a live platform', () => {
    for (const v of [undefined, null, '', 'oracle', 'FABRIC ']) assert.equal(providerLabel(v as never), 'Mock Synthetic Provider');
  });
  it('toPlatformType accepts only the four known types', () => {
    for (const t of ['mock', 's4hana', 'fabric', 'datasphere']) assert.equal(toPlatformType(t), t);
    for (const v of ['oracle', '', undefined, null, 5, {}]) assert.equal(toPlatformType(v), undefined);
  });
});

describe('source label (provenance badge)', () => {
  it('keeps the existing behaviour for mock and SAP', () => {
    assert.equal(sourceLabel(prov('mock', true)), 'Synthetic');
    assert.equal(sourceLabel(prov('s4hana', false)), 'Live SAP');
    assert.equal(sourceLabel(undefined), 'Unknown source');
  });
  it('a live lakehouse is called a lakehouse, never SAP', () => {
    assert.equal(sourceLabel(prov('fabric', false)), 'Live lakehouse (Microsoft Fabric)');
    assert.notEqual(sourceLabel(prov('fabric', false)), 'Live SAP');
  });
  it('a simulated or fixture source is Synthetic whatever its platform name', () => {
    for (const t of ['fabric', 'datasphere', 's4hana']) assert.equal(sourceLabel(prov(t, true)), 'Synthetic', t);
  });
  it('a Datasphere source that claims not to be synthetic is not called live (the slot is never live)', () => {
    assert.equal(sourceLabel(prov('datasphere', false)), 'Unverified source');
  });
  it('works for v1-only provenance too', () => {
    assert.equal(sourceLabel(prov('fabric', false, false)), 'Live lakehouse (Microsoft Fabric)');
    assert.equal(sourceLabel(prov('mock', false, false)), 'Synthetic');
  });
});
