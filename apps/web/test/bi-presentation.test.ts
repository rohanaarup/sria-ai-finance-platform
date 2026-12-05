/**
 * Data source, data version and BI link presentation rules (G2-14). Pure logic: the React components
 * are thin wrappers over these functions, which is what runs under the plain Node test runner.
 * These tests do NOT render components or run a browser; that is recorded as a gap, not claimed.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  badgeParts, coerceVersion, embedPlan, isPlanVersion, platformName, safeExternalHref, sourceOptionLabel, versionChoices, versionLabel
} from '../src/components/bi/bi-presentation.ts';
import { dataVersionLabel, sourceLabel } from '../src/components/dashboard/provenance-format.ts';

describe('data version wording', () => {
  it('names every known version', () => {
    assert.deepEqual(['actual', 'budget', 'forecast', 'scenario'].map(versionLabel), ['Actual', 'Budget', 'Forecast', 'Scenario']);
  });
  it('treats a missing version as Actual (older results) but never an unrecognised one', () => {
    assert.equal(versionLabel(undefined), 'Actual'); assert.equal(versionLabel(null), 'Actual');
    for (const v of ['prior_year', 'BUDGET', '', 0, {}, ['budget']]) assert.equal(versionLabel(v), 'Unknown version', JSON.stringify(v));
  });
  it('only budget, forecast and scenario are plan versions', () => {
    assert.deepEqual(['actual', 'budget', 'forecast', 'scenario', 'x', undefined].map(isPlanVersion), [false, true, true, true, false, false]);
  });
  it('the provenance badge helper agrees with the presentation helper', () => {
    for (const v of ['actual', 'budget', 'forecast', 'scenario', undefined, 'zzz']) assert.equal(dataVersionLabel({ dataVersion: v }), versionLabel(v));
    assert.equal(dataVersionLabel(undefined), 'Actual');
  });
});

describe('platform wording', () => {
  it('never calls a lakehouse SAP and never calls a fixture slot live', () => {
    assert.equal(platformName('fabric'), 'Microsoft Fabric lakehouse');
    assert.doesNotMatch(platformName('fabric'), /SAP/);
    assert.match(platformName('datasphere'), /fixture slot, not live/);
    assert.equal(platformName('nope'), 'Unknown platform'); assert.equal(platformName(undefined), 'Unknown platform');
  });
  it('a source option says synthetic and verified honestly', () => {
    assert.equal(sourceOptionLabel({ platformType: 'mock', isSynthetic: true, verified: false }), 'Synthetic demo data');
    assert.equal(sourceOptionLabel({ platformType: 'fabric', isSynthetic: true, verified: false }), 'Microsoft Fabric lakehouse · synthetic data · not verified');
    assert.equal(sourceOptionLabel({ platformType: 'fabric', isSynthetic: false, verified: true }), 'Microsoft Fabric lakehouse · verified');
  });
  it('the existing source label for a non-synthetic lakehouse is not "SAP"', () => {
    assert.equal(sourceLabel({ sourceType: 'fabric', isSynthetic: false, v2: undefined } as never), 'Live lakehouse (Microsoft Fabric)');
  });
});

describe('version choices', () => {
  it('offers only the versions the source serves and marks the rest unavailable with a reason', () => {
    const c = versionChoices({ dataVersions: ['actual', 'budget'] });
    assert.deepEqual(c.map((x) => [x.value, x.available]), [['actual', true], ['budget', true], ['forecast', false], ['scenario', false]]);
    assert.ok(c.filter((x) => !x.available).every((x) => /cannot serve/.test(x.reason!)));
    assert.ok(c.filter((x) => x.available).every((x) => x.reason === undefined));
  });
  it('with no source, only actual is offered', () => {
    assert.deepEqual(versionChoices(undefined).filter((x) => x.available).map((x) => x.value), ['actual']);
  });
  it('changing to a source that cannot serve the current version falls back to actual, never to another plan version', () => {
    assert.equal(coerceVersion('budget', { dataVersions: ['actual'] }), 'actual');
    assert.equal(coerceVersion('forecast', { dataVersions: ['actual', 'budget'] }), 'actual');
    assert.equal(coerceVersion('budget', { dataVersions: ['actual', 'budget', 'forecast'] }), 'budget');
    assert.equal(coerceVersion('actual', { dataVersions: ['actual'] }), 'actual');
  });
});

describe('embedding plan', () => {
  const link = { embeddable: true };
  it('with embedding off (the default) the report is a link and the page says so', () => {
    for (const status of [null, undefined, { enabled: false, stubProvider: true }, { enabled: false, stubProvider: false }]) {
      const p = embedPlan(status, link);
      assert.equal(p.mode, 'link'); assert.match(p.note, /not enabled/);
    }
  });
  it('a link-only report is always a link', () => {
    assert.equal(embedPlan({ enabled: true, stubProvider: false }, { embeddable: false }).mode, 'link');
  });
  it('the development stub is never presented as a working embedded report', () => {
    const p = embedPlan({ enabled: true, stubProvider: true }, link);
    assert.equal(p.mode, 'stub'); assert.match(p.note, /development stand-in and cannot show the report/);
  });
  it('only a real provider with an embeddable report gives the embed mode', () => {
    assert.equal(embedPlan({ enabled: true, stubProvider: false }, link).mode, 'embed');
  });
});

describe('links are followed only when safe', () => {
  it('accepts a plain https link', () => { assert.equal(safeExternalHref('https://app.powerbi.com/groups/me/reports/abc'), 'https://app.powerbi.com/groups/me/reports/abc'); });
  it('blocks everything that could carry a credential or run code', () => {
    for (const u of ['http://app.powerbi.com/x', 'javascript:alert(1)', 'data:text/html,x', 'https://u:p@app.powerbi.com/x', 'https://app.powerbi.com/x?access_token=abc', 'https://app.powerbi.com/x?sig=1', 'https://app.powerbi.com/x#frag', '//evil.example', '', 'not a url', 'https://app.powerbi.com/x y', undefined, null, 5, {}]) {
      assert.equal(safeExternalHref(u), undefined, String(u));
    }
  });
});

describe('platform badge parts', () => {
  it('names platform and version and flags plan data and synthetic data', () => {
    assert.deepEqual(badgeParts({ sourceType: 'fabric', isSynthetic: false, dataVersion: 'budget' }), { platform: 'Microsoft Fabric lakehouse', version: 'Budget', synthetic: false, planData: true });
    assert.deepEqual(badgeParts({ sourceType: 'mock', isSynthetic: true }), { platform: 'Synthetic demo data', version: 'Actual', synthetic: true, planData: false });
  });
  it('treats mock as synthetic even if the flag is missing, and unknown input as unknown (not actual or live)', () => {
    assert.equal(badgeParts({ sourceType: 'mock' }).synthetic, true);
    const u = badgeParts({ sourceType: 'zzz', dataVersion: 'zzz' });
    assert.equal(u.platform, 'Unknown platform'); assert.equal(u.version, 'Unknown version'); assert.equal(u.planData, false);
    assert.equal(badgeParts(undefined).platform, 'Unknown platform');
  });
});
