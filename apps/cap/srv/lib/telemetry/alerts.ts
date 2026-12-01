/**
 * Operational Alert Rules Evaluator (G2-10.7, Decisions D-19 & D-20).
 *
 * Defines and tests 6 concrete operational alert rules:
 *  1. Failure-rate spike (`ALERT_FAILURE_RATE_SPIKE`)
 *  2. Cost cap exceeded (`ALERT_COST_CAP_EXCEEDED`)
 *  3. Authorization anomalies (`ALERT_AUTHZ_ANOMALY`)
 *  4. P95 latency SLO breach (`ALERT_LATENCY_SLO_BREACH`)
 *  5. Audit trace completeness gap (`ALERT_AUDIT_TRACE_GAP`)
 *  6. Tool error-rate spike (`ALERT_TOOL_ERROR_RATE_SPIKE`)
 */
import type { AlertEvaluation, TelemetryMetricsSnapshot } from '@sria/contracts';

export interface AlertEvalInput {
  snapshot: Pick<
    TelemetryMetricsSnapshot,
    | 'runsTotal'
    | 'runsCompleted'
    | 'runsFailed'
    | 'runSuccessRate'
    | 'toolCallsTotal'
    | 'toolErrorRate'
    | 'p95LatencyMs'
    | 'authzViolationsTotal'
    | 'spanCompletenessRate'
    | 'sloTargets'
  >;
  costCapExceededCount: number;
  auditCompletenessRate?: number;
  authzAnomalyThreshold?: number;
}

export function evaluateOperationalAlerts(input: AlertEvalInput): AlertEvaluation[] {
  const now = new Date().toISOString();
  const s = input.snapshot;
  const slo = s.sloTargets;
  const failureRate = Math.round((1 - s.runSuccessRate) * 10_000) / 10_000;
  const maxFailureRate = Math.round((1 - slo.minCompletionRate) * 10_000) / 10_000;
  const authzThreshold = input.authzAnomalyThreshold ?? 1;
  const effectiveAuditRate = input.auditCompletenessRate ?? s.spanCompletenessRate;

  const hasFinishedRuns = s.runsCompleted + s.runsFailed > 0;

  return [
    {
      ruleId: 'ALERT_FAILURE_RATE_SPIKE',
      name: 'Run Failure Rate Spike',
      severity: 'critical',
      triggered: hasFinishedRuns && failureRate > maxFailureRate,
      currentValue: failureRate,
      threshold: maxFailureRate,
      message:
        hasFinishedRuns && failureRate > maxFailureRate
          ? `Failure rate ${(failureRate * 100).toFixed(1)}% exceeds budget ${(maxFailureRate * 100).toFixed(1)}%.`
          : `Failure rate within SLO (${(failureRate * 100).toFixed(1)}% <= ${(maxFailureRate * 100).toFixed(1)}%).`,
      evaluatedAt: now,
    },
    {
      ruleId: 'ALERT_COST_CAP_EXCEEDED',
      name: 'Run / Tenant Cost Cap Exceeded',
      severity: 'critical',
      triggered: input.costCapExceededCount > 0,
      currentValue: input.costCapExceededCount,
      threshold: 0,
      message:
        input.costCapExceededCount > 0
          ? `${input.costCapExceededCount} run(s) breached USD cost caps ($${slo.perRunCostCapUsd}/run, $${slo.perTenantDailyCostCapUsd}/day).`
          : `Zero cost cap breaches recorded.`,
      evaluatedAt: now,
    },
    {
      ruleId: 'ALERT_AUTHZ_ANOMALY',
      name: 'Authorization / Cross-Tenant Anomaly',
      severity: 'critical',
      triggered: s.authzViolationsTotal >= authzThreshold,
      currentValue: s.authzViolationsTotal,
      threshold: authzThreshold,
      message:
        s.authzViolationsTotal >= authzThreshold
          ? `Detected ${s.authzViolationsTotal} denied cross-tenant or unauthorized access probe(s).`
          : `No unexpected authorization anomalies recorded.`,
      evaluatedAt: now,
    },
    {
      ruleId: 'ALERT_LATENCY_SLO_BREACH',
      name: 'P95 Latency SLO Breach',
      severity: 'warning',
      triggered: hasFinishedRuns && s.p95LatencyMs > slo.p95LatencyMs,
      currentValue: s.p95LatencyMs,
      threshold: slo.p95LatencyMs,
      message:
        hasFinishedRuns && s.p95LatencyMs > slo.p95LatencyMs
          ? `P95 latency ${s.p95LatencyMs}ms exceeds SLO target ${slo.p95LatencyMs}ms.`
          : `P95 latency ${s.p95LatencyMs}ms within SLO target ${slo.p95LatencyMs}ms.`,
      evaluatedAt: now,
    },
    {
      ruleId: 'ALERT_AUDIT_TRACE_GAP',
      name: 'Audit & Trace Completeness Gap',
      severity: 'critical',
      triggered: effectiveAuditRate < 1,
      currentValue: effectiveAuditRate,
      threshold: 1,
      message:
        effectiveAuditRate < 1
          ? `Audit/trace completeness ${(effectiveAuditRate * 100).toFixed(1)}% below required 100%.`
          : `100% audit & trace completeness verified.`,
      evaluatedAt: now,
    },
    {
      ruleId: 'ALERT_TOOL_ERROR_RATE_SPIKE',
      name: 'Tool Execution Error Rate Spike',
      severity: 'warning',
      triggered: s.toolCallsTotal > 0 && s.toolErrorRate > slo.maxToolErrorRate,
      currentValue: s.toolErrorRate,
      threshold: slo.maxToolErrorRate,
      message:
        s.toolCallsTotal > 0 && s.toolErrorRate > slo.maxToolErrorRate
          ? `Tool error rate ${(s.toolErrorRate * 100).toFixed(1)}% exceeds ${(slo.maxToolErrorRate * 100).toFixed(1)}%.`
          : `Tool error rate ${(s.toolErrorRate * 100).toFixed(1)}% within SLO (${(slo.maxToolErrorRate * 100).toFixed(1)}%).`,
      evaluatedAt: now,
    },
  ];
}

