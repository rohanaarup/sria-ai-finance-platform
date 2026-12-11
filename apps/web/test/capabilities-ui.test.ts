/** G2-17 UI helpers: capability descriptions, schedule lines and citation extraction (plain text, https only). */
import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

process.env.NODE_ENV = 'test';

import { CAPABILITY_CLASSES, CAPABILITY_INFO, describeState, extractCitations, onCount, scheduleLine, type CapabilitiesSnapshot } from '../src/pages/admin/capabilities-helpers.ts';
import { ApiClient } from '../src/services/api-client.ts';

ApiClient.setDemoMode(true);
const snap = (o: Partial<CapabilitiesSnapshot['switches']> = {}, domains = 0): CapabilitiesSnapshot => ({ switches: { 'external-network': false, 'document-read': false, 'scheduled-run': false, 'external-write': false, ...o }, audit: [], researchDomains: domains });

describe('capability page helpers', () => {
  it('describes every class and shows off by default', () => {
    for (const c of CAPABILITY_CLASSES) { assert.ok(CAPABILITY_INFO[c].label && CAPABILITY_INFO[c].risk); assert.equal(describeState(snap(), c), 'Off'); }
    assert.equal(onCount(snap()), 0); assert.equal(onCount(snap({ 'document-read': true })), 1);
  });
  it('warns when research is on but no websites are approved', () => {
    assert.match(describeState(snap({ 'external-network': true }), 'external-network'), /no websites/);
    assert.equal(describeState(snap({ 'external-network': true }, 2), 'external-network'), 'On');
  });
  it('formats a schedule in plain words', () => {
    assert.equal(scheduleLine({ scheduleId: 's', name: 'Weekly', ownerId: 'o', status: 'ACTIVE', runs: 1, maxRuns: 4, tokensUsed: 10, totalTokens: 100, intervalMinutes: 10080 }), 'Weekly: every 7 day(s), run 1 of 4, 10/100 tokens');
  });
  it('the demo client reports everything off and no schedules', async () => {
    assert.equal(onCount(await ApiClient.getCapabilities()), 0); assert.deepEqual(await ApiClient.listSchedules(), []);
  });
});

describe('citations', () => {
  it('extracts document and https web citations and drops anything else', () => {
    const c = extractCitations({ citations: [{ documentId: 'travel', title: 'Travel policy', chunkId: 'travel#0', ordinal: 0, quote: 'x' }], hits: [{ citation: { documentId: 'travel', title: 'Travel policy', chunkId: 'travel#0', ordinal: 0, quote: 'x' } }], citation: { url: 'https://example.org/a' } });
    assert.deepEqual(c.map((x) => x.label), ['Travel policy', 'example.org']);
    assert.deepEqual(extractCitations({ citation: { url: 'javascript:alert(1)' } }), []);
    assert.deepEqual(extractCitations({ citation: { url: 'http://example.org' } }), []);
    assert.deepEqual(extractCitations(null), []); assert.deepEqual(extractCitations({ value: 1 }), []);
  });
});

import { checkDocumentDraft, parseDomainList } from '../src/pages/admin/capabilities-helpers.ts';
describe('document and domain input helpers', () => {
  const ok = { documentId: 'travel', title: 'T', text: 'x', owner: 'fin', sensitivity: 'internal', retentionDays: '90' };
  it('accepts a good draft and names the first problem otherwise', () => {
    assert.equal(checkDocumentDraft(ok), null);
    for (const bad of [{ documentId: 'a b' }, { title: ' ' }, { text: '' }, { owner: '' }, { retentionDays: '0' }, { retentionDays: 'abc' }, { text: 'x'.repeat(100001) }]) assert.ok(checkDocumentDraft({ ...ok, ...bad }), JSON.stringify(bad).slice(0, 30));
  });
  it('splits a domain list on commas, spaces and semicolons, lower-cased and de-duplicated', () => {
    assert.deepEqual(parseDomainList('Example.org, docs.example.org;  example.org'), ['example.org', 'docs.example.org']);
    assert.deepEqual(parseDomainList('  '), []);
  });
  it('the demo client lists no documents', async () => assert.deepEqual(await ApiClient.listDocuments(), []));
});
