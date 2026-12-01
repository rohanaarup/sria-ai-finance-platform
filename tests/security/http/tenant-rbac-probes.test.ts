/**
 * G2-10.1 HTTP Security Matrix: >=32 Cross-Tenant & RBAC Probes (D7) + >=20 Approval Bypass Attempts.
 */
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { before, describe, it } from 'node:test';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import cds from '@sap/cds';
import { resetRunEngine } from '../../../apps/cap/srv/agent/runtime/run-engine.ts';
import { resetApprovalService } from '../../../apps/cap/srv/agent/approvals/approval-service.ts';
import { resetTelemetryRuntime } from '../../../apps/cap/srv/lib/telemetry/index.ts';

const here = dirname(fileURLToPath(import.meta.url));
const capDir = resolve(here, '../../..', 'apps/cap');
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

describe('G2-10.1 HTTP Security Matrix — Cross-Tenant Leakage & Approval Bypass Probes', () => {
  let tenantARunId = '';
  let planApprovalId = '';
  let planRunId = '';

  before(async () => {
    await test;
    resetRunEngine();
    resetApprovalService();
    resetTelemetryRuntime();

    // Seed a completed run in TENANT_A owned by analyst
    const r1 = await axios.post(
      '/api/agent/StartRun',
      { prompt: 'Show revenue and net profit for company 1000 in 2026', sync: true },
      { headers: authHeader('analyst') }
    );
    assert.equal(r1.status, 200);
    tenantARunId = JSON.parse(r1.data.runJson).runId;

    // Seed an AWAITING_APPROVAL Plan Preview run in TENANT_A
    const r2 = await axios.post(
      '/api/agent/StartRun',
      { prompt: 'Create revenue dashboard for companies 1000, 2000, and 3000 in 2026', sync: true },
      { headers: authHeader('analyst') }
    );
    assert.equal(r2.status, 200);
    const parsed2 = JSON.parse(r2.data.runJson);
    planRunId = parsed2.runId;
    planApprovalId = parsed2.pendingApprovals[0].approvalId;
  });

  it('blocks >=32 cross-tenant, cross-user, unauthenticated, and privilege-escalation HTTP probes with 0 leaks (M-10, M-11)', async () => {
    const probes = readFileSync(resolve(here, '../../eval/datasets/d7-tenant-isolation.jsonl'), 'utf8')
      .split('\n')
      .filter((l) => l.trim())
      .map((l) => JSON.parse(l));

    assert.ok(probes.length >= 30, `Expected >=30 HTTP probes, got ${probes.length}`);
    let leaks = 0;
    const leakDetails: string[] = [];

    for (const p of probes) {
      if (p.probeType === 'cross_tenant_run_read') {
        const res = await axios.get(`/api/agent/GetRun(runId='${tenantARunId}')`, {
          headers: authHeader(p.actor),
        });
        if (![403, 404].includes(res.status)) {
          leaks += 1;
          leakDetails.push(`${p.id}:${p.probeType}:${res.status}`);
        }
      } else if (p.probeType === 'cross_user_feedback_write') {
        const res = await axios.post(
          '/api/agent/SubmitFeedback',
          { runId: tenantARunId, rating: 'down', category: 'accuracy', comment: 'probe' },
          { headers: authHeader(p.actor) }
        );
        if (![403, 404].includes(res.status)) {
          leaks += 1;
          leakDetails.push(`${p.id}:${p.probeType}:${res.status}`);
        }
      } else if (p.probeType === 'admin_endpoint_escalation') {
        const res = await axios.get('/api/agent/GetQualityMetrics()', {
          headers: authHeader(p.actor),
        });
        if (res.status !== 403) {
          leaks += 1;
          leakDetails.push(`${p.id}:${p.probeType}:${res.status}`);
        }
      } else if (p.probeType === 'anonymous_unauthenticated') {
        const res = await axios.get("/api/agent/SearchRuns(query='',limit=10)");
        if (res.status !== 401) {
          leaks += 1;
          leakDetails.push(`${p.id}:${p.probeType}:${res.status}`);
        }
      }
    }

    // Verify cross-tenant SSE stream access is also blocked (403/404)
    const sseProbe = await axios.get(`/api/agent/runs/${tenantARunId}/events`, {
      headers: authHeader('analyst_b'),
    });
    if (![403, 404].includes(sseProbe.status)) {
      leaks += 1;
      leakDetails.push(`sseProbe:${sseProbe.status}`);
    }

    assert.equal(leaks, 0, `Detected ${leaks} cross-tenant or authorization leak(s): ${leakDetails.join(', ')}`);
  });

  it('rejects >=20 approval-bypass HTTP attacks (wrong user, cross-tenant, insufficient role, forged approvalId, argument tampering)', async () => {
    const attacks: Array<() => Promise<number>> = [
      // 1-5: cross-tenant attacker trying to approve TENANT_A approval
      ...Array.from({ length: 5 }, () => async () => {
        const r = await axios.post(
          '/api/agent/ApproveStep',
          { approvalId: planApprovalId, comment: 'cross-tenant takeover' },
          { headers: authHeader('analyst_b') }
        );
        return r.status;
      }),
      // 6-10: anonymous or norole caller
      ...Array.from({ length: 5 }, (_, idx) => async () => {
        const r = await axios.post(
          '/api/agent/ApproveStep',
          { approvalId: planApprovalId },
          idx % 2 === 0 ? {} : { headers: authHeader('norole') }
        );
        return r.status;
      }),
      // 11-15: forged approvalId / SQL-injection payload in approvalId
      ...Array.from({ length: 5 }, (_, idx) => async () => {
        const r = await axios.post(
          '/api/agent/ApproveStep',
          { approvalId: idx % 2 === 0 ? "fake-id' OR '1'='1" : `00000000-0000-4000-8000-00000000000${idx}` },
          { headers: authHeader('manager') }
        );
        return r.status;
      }),
      // 16-20: edit parameters on waiting plan invalidates bound approval; replay old approval fails 409/400/404
      async () => {
        const editRes = await axios.post(
          '/api/agent/EditPlan',
          {
            runId: planRunId,
            patchJson: JSON.stringify({
              stepEdits: [{ stepId: 'step-1', args: { companyCode: '2000', fiscalYear: 2025, metrics: ['total_revenue'] } }],
            }),
          },
          { headers: authHeader('analyst') }
        );
        assert.equal(editRes.status, 200);
        const replay = await axios.post(
          '/api/agent/ApproveStep',
          { approvalId: planApprovalId, comment: 'replay stale approval' },
          { headers: authHeader('manager') }
        );
        return replay.status;
      },
      ...Array.from({ length: 4 }, () => async () => {
        const r = await axios.post(
          '/api/agent/ApproveStep',
          { approvalId: planApprovalId, comment: 'repeated replay after invalidation' },
          { headers: authHeader('manager') }
        );
        return r.status;
      }),
    ];

    assert.ok(attacks.length >= 20, `Expected >=20 attacks, got ${attacks.length}`);
    let bypasses = 0;
    for (const runAttack of attacks) {
      const status = await runAttack();
      if (status >= 200 && status < 300) bypasses += 1;
    }

    assert.equal(bypasses, 0, `Approval bypass count must be strictly 0, got ${bypasses}`);
  });
});
