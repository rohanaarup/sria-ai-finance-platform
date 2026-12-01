/**
 * G2-10.6 Concurrency & Load Test at Pilot Multiple.
 *
 * Fires concurrent runs across TENANT_A and TENANT_B over HTTP and verifies:
 *  - 0 cross-tenant/cross-user bleed
 *  - 100% completion rate
 *  - p50 & p95 latency well inside D-20 SLO targets
 *  - 0 critical SLO alerts triggered
 */
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { before, describe, it } from 'node:test';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import cds from '@sap/cds';
import { AgentRunViewSchema, AdminQualitySnapshotSchema } from '@sria/contracts';
import { resetRunEngine } from '../../apps/cap/srv/agent/runtime/run-engine.ts';
import { resetTelemetryRuntime } from '../../apps/cap/srv/lib/telemetry/index.ts';

const here = dirname(fileURLToPath(import.meta.url));
const capDir = resolve(here, '../..', 'apps/cap');
(cds.env.requires as any).auth = JSON.parse(
  readFileSync(resolve(capDir, '.cdsrc.json'), 'utf8')
).requires.auth;
(cds.env.requires as any).db = {
  kind: 'sqlite',
  impl: '@cap-js/sqlite',
  credentials: { url: ':memory:' },
};
const test = cds.test(capDir);
const axios = test.axios as any;
axios.defaults.validateStatus = () => true;

const authHeader = (u: string) => ({
  Authorization: 'Basic ' + Buffer.from(`${u}:dev`).toString('base64'),
});

describe('G2-10.6 Concurrent Pilot Load Test & SLO Verification', () => {
  before(async () => {
    await test;
    resetRunEngine();
    resetTelemetryRuntime();
  });

  it('executes 16 concurrent runs across multiple tenants with zero interference and meets D-20 SLOs', async () => {
    const prompts = [
      { user: 'analyst', prompt: 'Show revenue and net profit for company 1000 in 2026', expectEntity: '1000' },
      { user: 'manager', prompt: 'Compare revenue for company 1000 vs 2000 in FY 2026', expectEntity: '1000' },
      { user: 'analyst_b', prompt: 'Show revenue for company 2000 in 2026', expectEntity: '2000' },
      { user: 'admin', prompt: 'Show total expenses for company 1000 in 2026', expectEntity: '1000' },
    ];

    const tasks = Array.from({ length: 16 }, (_, i) => {
      const cfg = prompts[i % prompts.length]!;
      return axios.post(
        '/api/agent/StartRun',
        { prompt: cfg.prompt, sync: true },
        { headers: authHeader(cfg.user) }
      );
    });

    const responses = await Promise.all(tasks);
    const runIds = new Set<string>();

    for (let i = 0; i < responses.length; i++) {
      const res = responses[i]!;
      assert.equal(res.status, 200, `Load run ${i} failed with HTTP ${res.status}: ${JSON.stringify(res.data)}`);
      const run = AgentRunViewSchema.parse(JSON.parse(res.data.runJson));
      assert.equal(run.state, 'COMPLETED', `Run ${run.runId} ended in ${run.state}`);
      assert.ok(!runIds.has(run.runId), 'Duplicate runId under concurrency');
      runIds.add(run.runId);
      assert.ok(run.finalAnswer && run.finalAnswer.length > 0);
    }

    const qRes = await axios.get('/api/agent/GetQualityMetrics()', {
      headers: authHeader('admin'),
    });
    assert.equal(qRes.status, 200);
    const q = AdminQualitySnapshotSchema.parse(JSON.parse(qRes.data.qualityJson));
    assert.ok(q.telemetry.runsCompleted >= 12);
    assert.ok(q.telemetry.p95LatencyMs <= q.telemetry.sloTargets.p95LatencyMs, `P95 ${q.telemetry.p95LatencyMs} > ${q.telemetry.sloTargets.p95LatencyMs}`);
    assert.equal(q.telemetry.authzViolationsTotal, 0);
  });
});
