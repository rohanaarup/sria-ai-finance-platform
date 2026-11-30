/**
 * Approved Tool P2: detect_anomalies (§11 Manifest).
 *
 * Provisional statistical deviation detector across period aggregates.
 * Explicit methodStatus: 'PROVISIONAL_AWAITING_D11' per Roadmap D-11: Finance
 * approval is still required before treating outlier thresholds as authoritative.
 */
import { z } from 'zod';
import { MetricIdEnum, ProvenanceV2Schema } from '@sria/contracts';
import type { ExecutionContext } from '../../../ai/tool-registry.ts';
import { getPerformance, type DataSourceOverride } from '../../../dataproduct/financial-performance.ts';
import { ensureSemanticLoaded } from '../../../semantic/runtime.ts';
import { loadConfig, type EnvironmentTier } from '../../../lib/config/app-config.ts';
import { defaultGate, type MetricGate } from '../../../semantic/gate.ts';
import type { ToolManifest } from '../manifest.ts';

export const DetectAnomaliesInputSchema = z.object({
  companyCode: z.string().regex(/^[A-Za-z0-9_]{1,10}$/),
  fiscalYear: z.number().int().min(2000).max(2100),
  metric: MetricIdEnum,
  thresholdSigma: z.number().min(1).max(5).default(2)
}).strict();

export type DetectAnomaliesInput = z.infer<typeof DetectAnomaliesInputSchema>;

export const DetectAnomaliesOutputSchema = z.object({
  entity: z.string(),
  fiscalYear: z.number().int(),
  metricId: z.string(),
  methodStatus: z.literal('PROVISIONAL_AWAITING_D11'),
  mean: z.number().nullable(),
  stdDev: z.number().nullable(),
  anomalies: z.array(z.object({
    fiscalPeriod: z.string(),
    value: z.number(),
    zScore: z.number(),
    reason: z.string()
  })),
  isSynthetic: z.boolean(),
  provenance: ProvenanceV2Schema
});
export type DetectAnomaliesOutput = z.infer<typeof DetectAnomaliesOutputSchema>;

export function createDetectAnomaliesTool(
  source?: DataSourceOverride,
  gate?: { tier?: EnvironmentTier; registry?: MetricGate }
): ToolManifest<DetectAnomaliesInput, DetectAnomaliesOutput> {
  return {
    name: 'detect_anomalies',
    version: '0.1.0',
    family: 'analytic',
    priority: 'P2',
    purpose: 'Identify statistical outlier periods (provisional threshold method pending Finance D-11 approval).',
    input: DetectAnomaliesInputSchema,
    output: DetectAnomaliesOutputSchema,
    permissions: ['FinanceAnalyst', 'FinanceManager', 'TenantAdmin'],
    risk: 'low',
    approval: 'never',
    idempotency: 'pure',
    timeoutMs: 10_000,
    retry: { max: 2, on: ['TRANSIENT', 'TOOL_TIMEOUT'] },
    dataClass: 'aggregate',
    digestFields: ['entity', 'fiscalYear', 'metricId', 'methodStatus', 'mean', 'stdDev', 'anomalies', 'isSynthetic', 'provenance'],
    audit: {
      action: 'TOOL_DETECT_ANOMALIES',
      fields: ['entity', 'fiscalYear', 'metricId', 'isSynthetic']
    },
    failure: {
      userMessage: 'Unable to evaluate statistical period anomalies.',
      recoverable: true
    },
    outputDigest: (o) => ({
      entity: o.entity,
      fiscalYear: o.fiscalYear,
      metricId: o.metricId,
      methodStatus: o.methodStatus,
      mean: o.mean,
      stdDev: o.stdDev,
      anomalies: o.anomalies,
      isSynthetic: o.isSynthetic,
      provenance: { sourceSystem: o.provenance.sourceSystem, queryHash: o.provenance.queryHash }
    }),
    async execute(input, ctx: ExecutionContext, signal: AbortSignal) {
      await ensureSemanticLoaded();
      const tier = gate?.tier ?? loadConfig().tier;
      (gate?.registry ?? defaultGate()).assertExecutable([input.metric], tier, ctx.organizationId);

      const perf = await getPerformance(
        {
          entities: [input.companyCode],
          fiscalYear: input.fiscalYear,
          periodFrom: '01',
          periodTo: '12',
          metrics: [input.metric],
          groupBy: ['fiscal_period']
        },
        { tenant: ctx.organizationId, userId: ctx.userId, roles: ctx.userRoles, runCache: ctx.runCache, signal },
        { source, tier }
      );

      const series = perf.groups
        .filter((g) => g.metrics[0])
        .map((g) => ({ period: g.key.fiscalPeriod ?? '01', value: g.metrics[0]!.value }))
        .sort((a, b) => a.period.localeCompare(b.period));

      if (series.length < 3) {
        return {
          entity: input.companyCode,
          fiscalYear: input.fiscalYear,
          metricId: input.metric,
          methodStatus: 'PROVISIONAL_AWAITING_D11' as const,
          mean: series[0]?.value ?? null,
          stdDev: null,
          anomalies: [],
          isSynthetic: perf.provenance.isSynthetic,
          provenance: perf.provenance
        };
      }

      const mean = series.reduce((s, p) => s + p.value, 0) / series.length;
      const variance = series.reduce((s, p) => s + Math.pow(p.value - mean, 2), 0) / series.length;
      const stdDev = Math.sqrt(variance);

      const anomalies =
        stdDev === 0
          ? []
          : series
              .map((p) => ({
                fiscalPeriod: p.period,
                value: p.value,
                zScore: Math.round(((p.value - mean) / stdDev) * 100) / 100
              }))
              .filter((x) => Math.abs(x.zScore) >= input.thresholdSigma)
              .map((x) => ({
                ...x,
                reason: `Period ${x.fiscalPeriod} deviates ${x.zScore}σ from the ${series.length}-period mean.`
              }));

      return {
        entity: input.companyCode,
        fiscalYear: input.fiscalYear,
        metricId: input.metric,
        methodStatus: 'PROVISIONAL_AWAITING_D11' as const,
        mean: Math.round(mean * 100) / 100,
        stdDev: Math.round(stdDev * 100) / 100,
        anomalies,
        isSynthetic: perf.provenance.isSynthetic,
        provenance: perf.provenance
      };
    }
  };
}

