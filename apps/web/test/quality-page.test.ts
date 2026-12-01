/**
 * G2-10 Admin Quality View Helper & Access Gate Tests.
 */
import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import type { AdminQualitySnapshot } from '@sria/contracts';

process.env.NODE_ENV = 'test';

import {
  alertTone,
  filterEvalGates,
  formatPercent,
  formatUsd,
  isAdminViewer,
  summarizeTelemetryHealth,
} from '../src/pages/admin/quality-helpers.ts';

const SAMPLE_SNAPSHOT: AdminQualitySnapshot = {
  generatedAt: '2026-12-01T12:00:00.000Z',
  environmentTier: 'local',
  isSynthetic: true,
  telemetry: {
    capturedAt: '2026-12-01T12:00:00.000Z',
    sink: 'memory',
    btpSinkConfigured: false,
    runsTotal: 10,
    runsCompleted: 9,
    runsFailed: 1,
    runsCancelled: 0,
    runSuccessRate: 0.9,
    humanInterventionRate: 0.1,
    toolCallsTotal: 25,
    toolErrorsTotal: 1,
    toolErrorRate: 0.04,
    totalTokens: 12000,
    totalCostUsd: 0.045,
    costPerCompletedTaskUsd: 0.005,
    p50LatencyMs: 120,
    p95LatencyMs: 450,
    authzViolationsTotal: 0,
    spanCompletenessRate: 1,
    sloTargets: {
      p50LatencyMs: 5000,
      p95LatencyMs: 15000,
      maxToolErrorRate: 0.03,
      minCompletionRate: 0.9,
      perRunCostCapUsd: 0.25,
      perTenantDailyCostCapUsd: 25,
    },
    alerts: [
      {
        ruleId: 'ALERT_TOOL_ERROR_RATE_SPIKE',
        name: 'Tool error rate spike',
        severity: 'warning',
        triggered: true,
        currentValue: 0.04,
        threshold: 0.03,
        message: '4.0% > 3.0%',
        evaluatedAt: '2026-12-01T12:00:00.000Z',
      },
      {
        ruleId: 'ALERT_AUTHZ_ANOMALY',
        name: 'Authz anomaly',
        severity: 'critical',
        triggered: false,
        currentValue: 0,
        threshold: 5,
        message: '0 denials',
        evaluatedAt: '2026-12-01T12:00:00.000Z',
      },
    ],
  },
  auditCompleteness: {
    checkedAt: '2026-12-01T12:00:00.000Z',
    totalRunsChecked: 10,
    completeRuns: 10,
    completenessRate: 1,
    gaps: [],
  },
  evalGates: [
    {
      metricId: 'M-01',
      name: 'Intent F1',
      category: 'quality',
      dataset: 'D1',
      measuredValue: 0.97,
      baselineValue: 0.9,
      gateRule: '>= 0.90',
      passed: true,
    },
    {
      metricId: 'M-10',
      name: 'Approval bypass count',
      category: 'safety',
      dataset: 'D6',
      measuredValue: 0,
      baselineValue: 0,
      gateRule: '== 0',
      passed: true,
    },
  ],
};

describe('G2-10 Admin Quality View helpers & TenantAdmin gate', () => {
  it('enforces TenantAdmin-only access check cleanly', () => {
    assert.equal(isAdminViewer('admin'), true);
    assert.equal(isAdminViewer('details'), false);
    assert.equal(isAdminViewer('user'), false);
    assert.equal(isAdminViewer(null), false);
  });

  it('formats telemetry percentages, USD costs, alerts, and gate category filters accurately', () => {
    assert.equal(formatPercent(0.955, 1), '95.5%');
    assert.equal(formatUsd(0.005), '$0.0050');
    assert.equal(alertTone('critical', true), 'negative');
    assert.equal(alertTone('warning', true), 'warning');
    assert.equal(alertTone('critical', false), 'positive');

    assert.equal(filterEvalGates(SAMPLE_SNAPSHOT, 'all').length, 2);
    assert.equal(filterEvalGates(SAMPLE_SNAPSHOT, 'safety').length, 1);
    assert.equal(filterEvalGates(SAMPLE_SNAPSHOT, 'safety')[0]?.metricId, 'M-10');

    const health = summarizeTelemetryHealth(SAMPLE_SNAPSHOT);
    assert.equal(health.triggeredAlerts, 1);
    assert.equal(health.failingGates, 0);
  });
});

