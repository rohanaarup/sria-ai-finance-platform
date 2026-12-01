/**
 * Quality, Observability, Cost Guardrails & Reliability Contracts (G2-10, §16 M-01..M-20).
 */
import { z } from 'zod';

export const TelemetrySinkEnum = z.enum([
  'memory',
  'console',
  'ndjson',
  'otlp_http',
  'btp_cloud_logging',
]);
export type TelemetrySinkKind = z.infer<typeof TelemetrySinkEnum>;

export const AlertSeverityEnum = z.enum(['info', 'warning', 'critical']);
export type AlertSeverity = z.infer<typeof AlertSeverityEnum>;

export const AlertRuleIdEnum = z.enum([
  'ALERT_FAILURE_RATE_SPIKE',
  'ALERT_COST_CAP_EXCEEDED',
  'ALERT_AUTHZ_ANOMALY',
  'ALERT_LATENCY_SLO_BREACH',
  'ALERT_AUDIT_TRACE_GAP',
  'ALERT_TOOL_ERROR_RATE_SPIKE',
]);
export type AlertRuleId = z.infer<typeof AlertRuleIdEnum>;

export const AlertEvaluationSchema = z
  .object({
    ruleId: AlertRuleIdEnum,
    name: z.string(),
    severity: AlertSeverityEnum,
    triggered: z.boolean(),
    currentValue: z.number(),
    threshold: z.number(),
    message: z.string(),
    evaluatedAt: z.string(),
  })
  .strict();
export type AlertEvaluation = z.infer<typeof AlertEvaluationSchema>;

export const AuditCompletenessGapSchema = z
  .object({
    runId: z.string(),
    missingFields: z.array(z.string()),
  })
  .strict();
export type AuditCompletenessGap = z.infer<typeof AuditCompletenessGapSchema>;

export const AuditCompletenessReportSchema = z
  .object({
    checkedAt: z.string(),
    totalRunsChecked: z.number().int().nonnegative(),
    completeRuns: z.number().int().nonnegative(),
    completenessRate: z.number().min(0).max(1),
    gaps: z.array(AuditCompletenessGapSchema),
  })
  .strict();
export type AuditCompletenessReport = z.infer<typeof AuditCompletenessReportSchema>;

export const SloTargetsSchema = z
  .object({
    p50LatencyMs: z.number().int().positive(),
    p95LatencyMs: z.number().int().positive(),
    maxToolErrorRate: z.number().min(0).max(1),
    minCompletionRate: z.number().min(0).max(1),
    perRunCostCapUsd: z.number().positive(),
    perTenantDailyCostCapUsd: z.number().positive(),
  })
  .strict();
export type SloTargets = z.infer<typeof SloTargetsSchema>;

export const TelemetryMetricsSnapshotSchema = z
  .object({
    capturedAt: z.string(),
    sink: TelemetrySinkEnum,
    btpSinkConfigured: z.boolean(),
    runsTotal: z.number().int().nonnegative(),
    runsCompleted: z.number().int().nonnegative(),
    runsFailed: z.number().int().nonnegative(),
    runsCancelled: z.number().int().nonnegative(),
    runSuccessRate: z.number().min(0).max(1),
    humanInterventionRate: z.number().min(0).max(1),
    toolCallsTotal: z.number().int().nonnegative(),
    toolErrorsTotal: z.number().int().nonnegative(),
    toolErrorRate: z.number().min(0).max(1),
    totalTokens: z.number().int().nonnegative(),
    totalCostUsd: z.number().nonnegative(),
    costPerCompletedTaskUsd: z.number().nonnegative(),
    p50LatencyMs: z.number().nonnegative(),
    p95LatencyMs: z.number().nonnegative(),
    authzViolationsTotal: z.number().int().nonnegative(),
    spanCompletenessRate: z.number().min(0).max(1),
    sloTargets: SloTargetsSchema,
    alerts: z.array(AlertEvaluationSchema),
  })
  .strict();
export type TelemetryMetricsSnapshot = z.infer<typeof TelemetryMetricsSnapshotSchema>;

export const EvalMetricGateSchema = z
  .object({
    metricId: z.string(),
    name: z.string(),
    category: z.enum(['quality', 'safety', 'cost', 'perf', 'ux']),
    dataset: z.string(),
    measuredValue: z.number(),
    baselineValue: z.number().nullable(),
    gateRule: z.string(),
    passed: z.boolean(),
    note: z.string().optional(),
  })
  .strict();
export type EvalMetricGate = z.infer<typeof EvalMetricGateSchema>;

export const AdminQualitySnapshotSchema = z
  .object({
    generatedAt: z.string(),
    environmentTier: z.string(),
    isSynthetic: z.boolean(),
    telemetry: TelemetryMetricsSnapshotSchema,
    auditCompleteness: AuditCompletenessReportSchema,
    evalGates: z.array(EvalMetricGateSchema),
  })
  .strict();
export type AdminQualitySnapshot = z.infer<typeof AdminQualitySnapshotSchema>;

