/** G2-17 admin API over real HTTP: capability switches are TenantAdmin only, default off, audited; schedules list/pause/delete. */
import { strict as assert } from 'node:assert';
import { describe, it, after } from 'node:test';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import cds from '@sap/cds';
import { getCapabilityRuntime, setCapabilityRuntime, createCapabilityRuntime } from '../srv/agent/capabilities/runtime.ts';

const here = dirname(fileURLToPath(import.meta.url));
(cds.env.requires as any).db = { kind: 'sqlite', impl: '@cap-js/sqlite', credentials: { url: ':memory:' } };
const test = cds.test(resolve(here, '..'));
const axios = test.axios as any;
axios.defaults.validateStatus = () => true;
const auth = (u: string) => ({ Authorization: `Basic ${Buffer.from(`${u}:dev`).toString('base64')}` });
after(() => setCapabilityRuntime(undefined));

describe('G2-17 admin API', () => {
  it('reads all switches as off, and only a TenantAdmin can read or change them', async () => {
    setCapabilityRuntime(createCapabilityRuntime());
    const g = await axios.get('/api/agent/GetCapabilities()', { headers: auth('admin') });
    assert.equal(g.status, 200);
    const j = JSON.parse(g.data.capabilitiesJson);
    assert.deepEqual(Object.values(j.switches), [false, false, false, false]);
    assert.equal((await axios.get('/api/agent/GetCapabilities()', { headers: auth('analyst') })).status, 403);
    assert.equal((await axios.post('/api/agent/SetCapability', { capability: 'document-read', enabled: true }, { headers: auth('analyst') })).status, 403);
    assert.equal((await axios.post('/api/agent/SetCapability', { capability: 'nonsense', enabled: true }, { headers: auth('admin') })).status, 400);
  });
  it('a switch change is applied and audited', async () => {
    const r = await axios.post('/api/agent/SetCapability', { capability: 'document-read', enabled: true }, { headers: auth('admin') });
    assert.equal(r.status, 200);
    const j = JSON.parse(r.data.capabilitiesJson);
    assert.equal(j.switches['document-read'], true); assert.equal(j.audit.length, 1); assert.equal(j.audit[0].capability, 'document-read');
    assert.equal(getCapabilityRuntime().switches.isEnabled(j.audit[0].tenantId, 'external-network'), false);
  });
  it('lists, pauses and deletes a schedule; a stranger gets 403 or 404', async () => {
    const rt = getCapabilityRuntime();
    const tenant = JSON.parse((await axios.get('/api/agent/GetCapabilities()', { headers: auth('admin') })).data.capabilitiesJson).audit[0].tenantId;
    rt.switches.set(tenant, 'scheduled-run', true, 'admin', ['TenantAdmin']);
    const s = rt.schedules.create({ tenantId: tenant, ownerId: 'someone-else', name: 'n', goalText: 'weekly summary', intervalMinutes: 60, maxRuns: 3, perRunTokens: 1000, totalTokens: 5000 }, ['TenantAdmin']);
    const l = await axios.get('/api/agent/ListSchedules()', { headers: auth('analyst') });
    assert.equal(JSON.parse(l.data.schedulesJson).length, 1);
    assert.equal((await axios.post('/api/agent/PauseSchedule', { scheduleId: s.scheduleId }, { headers: auth('analyst') })).status, 403);
    assert.equal((await axios.post('/api/agent/PauseSchedule', { scheduleId: 'nope' }, { headers: auth('admin') })).status, 404);
    const p = await axios.post('/api/agent/PauseSchedule', { scheduleId: s.scheduleId }, { headers: auth('admin') });
    assert.equal(JSON.parse(p.data.schedulesJson)[0].status, 'PAUSED');
    const d = await axios.post('/api/agent/DeleteSchedule', { scheduleId: s.scheduleId }, { headers: auth('admin') });
    assert.equal(JSON.parse(d.data.schedulesJson).length, 0);
  });
});
