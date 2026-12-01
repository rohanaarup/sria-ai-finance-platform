/**
 * G2-10 Telemetry, Cost Guardrails, Operational Alerts, Audit Completeness & Admin Quality API Tests.
 */
import { strict as assert } from 'node:assert';
import { before, describe, it } from 'node:test';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import cds from '@sap/cds';
import {
  AdminQualitySnapshotSchema,
  AuditCompletenessReportSchema,
} from '@sria/contracts';
import {
  getTelemetryRuntime,
  resetTelemetryRuntime,
  evaluateOperationalAlerts,
  checkRunCompletenessRecord,
  CostCapExceededError,
} from '../srv/lib/telemetry/index.ts';
import { resetRunEngine } from '../srv/agent/runtime/run-engine.ts';

const here = dirname(fileURLToPath(import.meta.url));
(cds.env.requires as any).db = {
  kind: 'sqlite',
  impl: '@cap-js/sqlite',
  credentials: { url: ':memory:' },
};
const test = cds.test(resolve(here, '..'));
const axios = test.axios as any;
axios.defaults.validateStatus = () => true;

const authHeader = (username: string, password = 'dev') => ({
  Authorization: `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`,
});

describe('G2-10 Telemetry, Cost Guardrails, Alerts, Audit Checker & Admin Quality API', () => {
  before(async () => {
    await test;
    resetRunEngine();
    resetTelemetryRuntime();
  });
  it('redacts secrets, tokens, emails, and monetary values in structured logs with correlation IDs', () => {
    resetTelemetryRuntime();
    const tr = getTelemetryRuntime();
    const entry = tr.logger.warn('TestComp', 'security.probe', {
      correlationId: 'corr-123',
      runId: 'run-1',
      tenantId: 'TENANT_A',
      message: 'Failed auth for alice@acme.example with Bearer abcdef12345 on $12,450.00 ledger row',
      attrs: { apiKey: 'secret-value-xyz', action: 'check $999.00' },
    });

    assert.equal(entry.correlationId, 'corr-123');
    assert.ok(!entry.message?.includes('abcdef12345'));
    assert.ok(!entry.message?.includes('alice@acme.example'));
    assert.ok(!entry.message?.includes('$12,450.00'));
    assert.equal(entry.attrs?.apiKey, '[REDACTED]');
    assert.equal(entry.attrs?.action, 'check [AMOUNT]');
  });

  it('enforces per-run and per-tenant daily USD cost caps and fires ALERT_COST_CAP_EXCEEDED', () => {
    resetTelemetryRuntime();
    const tr = getTelemetryRuntime();
    tr.metrics.configure({
      slo: { perRunCostCapUsd: 0.5, perTenantDailyCostCapUsd: 0.8 },
    });

    tr.metrics.checkAndChargeCost('TENANT_A', 'run-cost-1', 0.3);
    assert.throws(
      () => tr.metrics.checkAndChargeCost('TENANT_A', 'run-cost-1', 0.3),
      (err: unknown) => err instanceof CostCapExceededError && err.scope === 'run'
    );

    tr.metrics.checkAndChargeCost('TENANT_A', 'run-cost-2', 0.45);
    assert.throws(
      () => tr.metrics.checkAndChargeCost('TENANT_A', 'run-cost-3', 0.2),
      (err: unknown) => err instanceof CostCapExceededError && err.scope === 'tenant_daily'
    );

    const snap = tr.snapshot();
    const costAlert = snap.alerts.find((a) => a.ruleId === 'ALERT_COST_CAP_EXCEEDED');
    assert.ok(costAlert?.triggered, 'cost cap alert must trigger after cap violation');
  });

  it('evaluates all 6 operational alerts accurately under SLO compliance and breach states', () => {
    resetTelemetryRuntime();
    const tr = getTelemetryRuntime();
    const cleanSnap = tr.metrics.snapshot();
    const cleanAlerts = evaluateOperationalAlerts({
      snapshot: cleanSnap,
      costCapExceededCount: 0,
      auditCompletenessRate: 1,
    });
    assert.equal(cleanAlerts.length, 6);
    assert.ok(cleanAlerts.every((a) => !a.triggered));

    const breachedAlerts = evaluateOperationalAlerts({
      snapshot: {
        ...cleanSnap,
        runsCompleted: 5,
        runsFailed: 5,
        runSuccessRate: 0.5,
        toolCallsTotal: 10,
        toolErrorRate: 0.3,
        p95LatencyMs: 9500,
        authzViolationsTotal: 3,
        spanCompletenessRate: 0.8,
      },
      costCapExceededCount: 1,
      auditCompletenessRate: 0.8,
    });

    assert.equal(
      breachedAlerts.filter((a) => a.triggered).length,
      6,
      'all 6 operational alerts trigger when thresholds breach'
    );
  });

  it('verifies 100% audit completeness on executed runs and flags incomplete gaps cleanly', async () => {
    const startRes = await axios.post(
      '/api/agent/StartRun',
      { prompt: 'Show revenue and net profit for company 1000 in 2026', sync: true },
      { headers: authHeader('analyst') }
    );
    assert.equal(startRes.status, 200);
    const created = JSON.parse(startRes.data.runJson);
    assert.equal(created.state, 'COMPLETED');

    const adminAuditRes = await axios.get('/api/agent/CheckAuditCompleteness(limit=20)', {
      headers: authHeader('admin'),
    });
    assert.equal(adminAuditRes.status, 200);
    const report = AuditCompletenessReportSchema.parse(JSON.parse(adminAuditRes.data.auditReportJson));
    assert.ok(report.totalRunsChecked >= 1);
    assert.equal(
      report.completenessRate,
      1,
      `Expected 100% completeness, got gaps: ${JSON.stringify(report.gaps)}`
    );

    const missing = checkRunCompletenessRecord({
      runId: 'broken-run',
      state: 'COMPLETED',
      hasGoal: false,
      revisionCount: 0,
      stepCount: 1,
      completedStepMissingDigestCount: 1,
      hasObserverOrTerminalEvent: false,
      hasModelCallOrClosedTrace: false,
    });
    assert.ok(missing.includes('goal'));
    assert.ok(missing.includes('toolDigest(1)'));
    assert.ok(missing.includes('eventTimeline'));
    assert.ok(missing.includes('modelOrTraceSpan'));
  });

  it('enforces TenantAdmin RBAC on GetQualityMetrics & CheckAuditCompleteness over HTTP and sets X-Correlation-Id', async () => {
    const anonRes = await axios.get('/api/agent/GetQualityMetrics()');
    assert.equal(anonRes.status, 401);

    const analystRes = await axios.get('/api/agent/GetQualityMetrics()', {
      headers: authHeader('analyst'),
    });
    assert.equal(analystRes.status, 403);

    const managerRes = await axios.get('/api/agent/CheckAuditCompleteness(limit=10)', {
      headers: authHeader('manager'),
    });
    assert.equal(managerRes.status, 403);

    const adminQualityRes = await axios.get('/api/agent/GetQualityMetrics()', {
      headers: { ...authHeader('admin'), 'X-Correlation-Id': 'g2-10-corr-check' },
    });
    assert.equal(adminQualityRes.status, 200);
    assert.equal(adminQualityRes.headers['x-correlation-id'], 'g2-10-corr-check');
    const quality = AdminQualitySnapshotSchema.parse(JSON.parse(adminQualityRes.data.qualityJson));
    assert.equal(quality.telemetry.alerts.length, 6);
    assert.equal(quality.auditCompleteness.completenessRate, 1);

    const adminAuditRes = await axios.get('/api/agent/CheckAuditCompleteness(limit=25)', {
      headers: authHeader('admin'),
    });
    assert.equal(adminAuditRes.status, 200);
    const audit = AuditCompletenessReportSchema.parse(JSON.parse(adminAuditRes.data.auditReportJson));
    assert.equal(audit.completenessRate, 1);
  });
});
