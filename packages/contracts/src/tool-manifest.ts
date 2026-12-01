/**
 * Governed Tool Manifest, Analytical Outputs, Dashboard Operations, & Skill Contracts (G2-06, §11).
 *
 * Defines strict shared schemas for:
 *  - §11 Tool Manifest metadata (family, priority, risk, approval, idempotency, dataClass, audit)
 *  - Analytical tool outputs (breakdown, compare_entities, compare_periods, explain_variance, analyze_trend, detect_anomalies)
 *  - Structured DashboardOperation union (set_chart_type, rename, add_widget, remove_widget, add_filter, refresh)
 *  - Executive Report documents (build_report / export_report)
 *  - Skill identifiers & follow-up run payload
 */
import { z } from 'zod';
import { MetricIdEnum, SupportedDimensionEnum } from './finance-metrics.js';
import { ProvenanceV2Schema, QualityFlagSchema } from './data-product.js';

export const ToolFamilyEnum = z.enum(['finance', 'analytic', 'dashboard', 'platform']);
export type ToolFamily = z.infer<typeof ToolFamilyEnum>;

export const ToolPriorityEnum = z.enum(['P0', 'P1', 'P2']);
export type ToolPriority = z.infer<typeof ToolPriorityEnum>;

export const ToolRoleEnum = z.enum(['FinanceAnalyst', 'FinanceManager', 'MetricApprover', 'RunApprover', 'TenantAdmin']);
export type ToolRole = z.infer<typeof ToolRoleEnum>;

export const ToolRiskEnum = z.enum(['low', 'medium', 'high']);
export type ToolRisk = z.infer<typeof ToolRiskEnum>;

export const ToolApprovalEnum = z.enum(['never', 'on-share', 'always']);
export type ToolApproval = z.infer<typeof ToolApprovalEnum>;

export const ToolIdempotencyEnum = z.enum(['pure', 'keyed', 'unsafe']);
export type ToolIdempotency = z.infer<typeof ToolIdempotencyEnum>;

export const ToolDataClassEnum = z.enum(['metadata', 'aggregate', 'sensitive']);
export type ToolDataClass = z.infer<typeof ToolDataClassEnum>;

export const ToolErrorClassEnum = z.enum([
  'ABORTED',
  'TOOL_TIMEOUT',
  'TRANSIENT',
  'AUTHZ_DENIED',
  'VALIDATION_ERROR',
  'UNRECOVERABLE'
]);
export type ToolErrorClassCode = z.infer<typeof ToolErrorClassEnum>;

export const SkillNameEnum = z.enum([
  'create_dashboard',
  'answer_question',
  'compare',
  'explain_variance',
  'modify_dashboard',
  'explain_metric'
]);
export type SkillName = z.infer<typeof SkillNameEnum>;

export const ToolManifestSummarySchema = z.object({
  name: z.string(),
  version: z.string(),
  family: ToolFamilyEnum,
  priority: ToolPriorityEnum,
  purpose: z.string(),
  permissions: z.array(ToolRoleEnum),
  risk: ToolRiskEnum,
  approval: ToolApprovalEnum,
  idempotency: ToolIdempotencyEnum,
  timeoutMs: z.number().int().positive(),
  retry: z.object({
    max: z.number().int().nonnegative(),
    on: z.array(ToolErrorClassEnum)
  }),
  dataClass: ToolDataClassEnum,
  digestFields: z.array(z.string()),
  audit: z.object({
    action: z.string(),
    fields: z.array(z.string())
  }),
  failure: z.object({
    userMessage: z.string(),
    recoverable: z.boolean()
  })
}).strict();
export type ToolManifestSummary = z.infer<typeof ToolManifestSummarySchema>;

// ─── Structured Dashboard Modification Operations (Zero-LLM Presentation + Governed Data) ──

export const DashboardOperationSchema = z.discriminatedUnion('op', [
  z.object({
    op: z.literal('set_chart_type'),
    chartType: z.enum(['bar_chart', 'line_chart', 'table', 'area', 'donut'])
  }).strict(),
  z.object({
    op: z.literal('rename'),
    title: z.string().min(1).max(160)
  }).strict(),
  z.object({
    op: z.literal('add_widget'),
    widgetType: z.enum(['kpi_card', 'bar_chart', 'line_chart', 'table']),
    title: z.string().min(1).max(120),
    metricIds: z.array(MetricIdEnum).min(1)
  }).strict(),
  z.object({
    op: z.literal('remove_widget'),
    widgetId: z.string().min(1).max(80)
  }).strict(),
  z.object({
    op: z.literal('add_filter'),
    companyCode: z.string().regex(/^[A-Za-z0-9_]{1,10}$/).optional(),
    fiscalYear: z.number().int().min(2000).max(2100).optional(),
    fiscalPeriod: z.string().regex(/^(0[1-9]|1[0-6])$/).optional(),
    addMetrics: z.array(MetricIdEnum).optional(),
    removeMetrics: z.array(MetricIdEnum).optional()
  }).strict(),
  z.object({
    op: z.literal('refresh')
  }).strict()
]);
export type DashboardOperation = z.infer<typeof DashboardOperationSchema>;

// ─── Analytical Tool Output Contracts ─────────────────────────────────────────

export const BreakdownSliceSchema = z.object({
  dimensionKey: z.string(),
  dimensionValue: z.string(),
  currency: z.string().length(3),
  recordCount: z.number().int().nonnegative(),
  metrics: z.array(z.object({
    metricId: z.string(),
    label: z.string(),
    value: z.number(),
    valueText: z.string(),
    unit: z.enum(['CURRENCY', 'PERCENT']),
    sharePercent: z.number().nullable(),
    metricVersion: z.string()
  }))
});
export type BreakdownSlice = z.infer<typeof BreakdownSliceSchema>;

export const ComparisonRowSchema = z.object({
  metricId: z.string(),
  label: z.string(),
  unit: z.enum(['CURRENCY', 'PERCENT']),
  currency: z.string().max(10),
  baselineValue: z.number(),
  baselineText: z.string(),
  targetValue: z.number(),
  targetText: z.string(),
  absoluteDelta: z.number(),
  absoluteDeltaText: z.string(),
  percentChange: z.number().nullable(),
  percentChangeText: z.string(),
  zeroBaseline: z.boolean(),
  direction: z.enum(['UP', 'DOWN', 'FLAT'])
});
export type ComparisonRow = z.infer<typeof ComparisonRowSchema>;

export const ComparisonResultSchema = z.object({
  kind: z.enum(['entities', 'periods']),
  baselineLabel: z.string(),
  targetLabel: z.string(),
  currency: z.string().max(10),
  fiscalYear: z.number().int().optional(),
  rows: z.array(ComparisonRowSchema),
  isSynthetic: z.boolean(),
  provenance: ProvenanceV2Schema.optional(),
  qualityFlags: z.array(QualityFlagSchema).default([])
});
export type ComparisonResult = z.infer<typeof ComparisonResultSchema>;

export const VarianceDriverSchema = z.object({
  driverKey: z.string(),
  driverLabel: z.string(),
  baselineValue: z.number(),
  targetValue: z.number(),
  delta: z.number(),
  deltaText: z.string(),
  contributionPercent: z.number().nullable()
});
export type VarianceDriver = z.infer<typeof VarianceDriverSchema>;

export const ExplainVarianceResultSchema = z.object({
  entity: z.string(),
  metricId: z.string(),
  metricLabel: z.string(),
  currency: z.string().max(10),
  baselinePeriodLabel: z.string(),
  targetPeriodLabel: z.string(),
  baselineValue: z.number(),
  targetValue: z.number(),
  totalDelta: z.number(),
  totalDeltaText: z.string(),
  percentChange: z.number().nullable(),
  percentChangeText: z.string(),
  direction: z.enum(['INCREASE', 'DECREASE', 'UNCHANGED']),
  breakdownDimension: SupportedDimensionEnum,
  drivers: z.array(VarianceDriverSchema),
  narrative: z.string(),
  grounded: z.boolean(),
  isSynthetic: z.boolean(),
  provenance: ProvenanceV2Schema.optional(),
  qualityFlags: z.array(QualityFlagSchema).default([])
});
export type ExplainVarianceResult = z.infer<typeof ExplainVarianceResultSchema>;

export const TrendPointSchema = z.object({
  fiscalPeriod: z.string(),
  value: z.number(),
  valueText: z.string(),
  periodDelta: z.number().nullable(),
  periodDeltaPercent: z.number().nullable(),
  recordCount: z.number().int().nonnegative()
});
export type TrendPoint = z.infer<typeof TrendPointSchema>;

export const AnalyzeTrendResultSchema = z.object({
  entity: z.string(),
  fiscalYear: z.number().int(),
  metricId: z.string(),
  metricLabel: z.string(),
  currency: z.string().max(10),
  direction: z.enum(['UPWARD', 'DOWNWARD', 'MIXED', 'FLAT', 'INSUFFICIENT_DATA']),
  min: z.number().nullable(),
  max: z.number().nullable(),
  average: z.number().nullable(),
  points: z.array(TrendPointSchema),
  isSynthetic: z.boolean(),
  provenance: ProvenanceV2Schema.optional()
});
export type AnalyzeTrendResult = z.infer<typeof AnalyzeTrendResultSchema>;

export const ReportDocumentSchema = z.object({
  reportId: z.string(),
  title: z.string(),
  generatedAt: z.string(),
  organizationId: z.string(),
  generatedBy: z.string(),
  isSynthetic: z.boolean(),
  summary: z.string(),
  sections: z.array(z.object({
    heading: z.string(),
    body: z.string(),
    rows: z.array(z.record(z.string(), z.unknown())).default([])
  })),
  citations: z.object({
    sourceType: z.string(),
    sourceSystem: z.string(),
    retrievedAt: z.string(),
    metricVersions: z.record(z.string(), z.string()),
    queryHash: z.string().optional(),
    environmentTier: z.string()
  })
});
export type ReportDocument = z.infer<typeof ReportDocumentSchema>;

