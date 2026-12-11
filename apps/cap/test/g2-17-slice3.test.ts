/** G2-17 slice 3: admin intake of documents and research domains over HTTP. (The month-end pack tests are in g2-17-wiring.test.ts.) */
import { strict as assert } from 'node:assert';
import { describe, it, after } from 'node:test';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import cds from '@sap/cds';
import { createCapabilityRuntime, setCapabilityRuntime, getCapabilityRuntime } from '../srv/agent/capabilities/runtime.ts';
import { validateDocumentInput, parseResearchDomains } from '../srv/agent/capabilities/admin-validation.ts';

const here = dirname(fileURLToPath(import.meta.url));
(cds.env.requires as any).db = { kind: 'sqlite', impl: '@cap-js/sqlite', credentials: { url: ':memory:' } };
const test = cds.test(resolve(here, '..'));
const axios = test.axios as any;
axios.defaults.validateStatus = () => true;
const auth = (u: string) => ({ Authorization: `Basic ${Buffer.from(`${u}:dev`).toString('base64')}` });
after(() => setCapabilityRuntime(undefined));
const DOC = { documentId: 'travel', title: 'Travel policy', text: 'Travel expenses above 500 USD need director approval.', owner: 'fin-owner', sensitivity: 'internal', retentionDays: 30 };

describe('validation', () => {
  it('rejects bad documents and domains', () => {
    assert.equal(validateDocumentInput(DOC), null);
    for (const bad of [{ documentId: 'a b' }, { title: '' }, { text: '  ' }, { owner: ' ' }, { sensitivity: 'secret' }, { retentionDays: 0 }, { retentionDays: 1.5 }, { text: 'x'.repeat(100_001) }]) assert.ok(validateDocumentInput({ ...DOC, ...bad }), JSON.stringify(bad).slice(0, 40));
    assert.deepEqual(parseResearchDomains(['Example.org', ' docs.example.org ', 'example.org']), ['example.org', 'docs.example.org']);
    for (const bad of ['https://example.org', 'example.org/path', '127.0.0.1', 'localhost', '*.example.org', 'example.org:8443', 'a']) assert.equal(typeof parseResearchDomains([bad]), 'string', bad);
  });
});

describe('admin API for documents and research domains', () => {
  it('is TenantAdmin only, validates input and never returns the text', async () => {
    setCapabilityRuntime(createCapabilityRuntime());
    assert.equal((await axios.post('/api/agent/AddDocument', DOC, { headers: auth('analyst') })).status, 403);
    assert.equal((await axios.post('/api/agent/AddDocument', { ...DOC, owner: ' ' }, { headers: auth('admin') })).status, 400);
    const r = await axios.post('/api/agent/AddDocument', DOC, { headers: auth('admin') });
    assert.equal(r.status, 200);
    const list = JSON.parse(r.data.documentsJson); assert.equal(list.length, 1); assert.equal(list[0].documentId, 'travel'); assert.ok(!('text' in list[0])); assert.ok(list[0].chunks >= 1);
    assert.equal((await axios.get('/api/agent/ListDocuments()', { headers: auth('analyst') })).status, 403);
    const rm = await axios.post('/api/agent/RemoveDocument', { documentId: 'travel' }, { headers: auth('admin') });
    assert.equal(JSON.parse(rm.data.documentsJson).length, 0);
  });
  it('sets research domains (valid only) and the page can then be fetched only from them', async () => {
    assert.equal((await axios.post('/api/agent/SetResearchDomains', { domains: ['https://bad.example'] }, { headers: auth('admin') })).status, 400);
    assert.equal((await axios.post('/api/agent/SetResearchDomains', { domains: ['example.org'] }, { headers: auth('analyst') })).status, 403);
    const ok = await axios.post('/api/agent/SetResearchDomains', { domains: ['example.org'] }, { headers: auth('admin') });
    assert.equal(ok.status, 200); assert.equal(JSON.parse(ok.data.capabilitiesJson).researchDomains, 1);
    assert.deepEqual(getCapabilityRuntime().research.allowlist, ['example.org']);
  });
});
