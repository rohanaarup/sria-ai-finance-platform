/**
 * Approved Tool P1: analyze_trend (§11 Manifest).
 *
 * Computes deterministic period-over-period series, min, max, average (Decimal),
 * and overall direction for a company, fiscal year, and approved metric.
 */
import { z } from 'zod';
import {
  AnalyzeTrendResultSchema,
  MetricIdEnum,
  type AnalyzeTrendResult,
  type TrendPoint
} from '@sria/contracts';
import type { ExecutionContext } from '../../../ai/tool-registry.ts';
import { getPerformance, type DataSourceOverride } from '../../../dataproduct/financial-performance.ts';
import { dec, toApiNumber, toFixedString } from '../../../lib/finance/decimal.ts';
import { ensureSemanticLoaded } from '../../../semantic/runtime.ts';
import { loadConfig, type EnvironmentTier } from '../../../lib/config/app-config.ts';
import { defaultGate, type MetricGate } from '../../../semantic/gate.ts';
import type { ToolManifest } from '../manifest.ts';

export const AnalyzeTrendInputSchema = z.object({
  companyCode: z.string().regex(/^[A-Za-z0-9_]{1,10}$/, 'Invalid company code'),
  fiscalYear: z.number().int().min(2000).max(2100),
  periodFrom: z.string().regex(/^(0[1-9]|1[0-6])$/).default('01'),
  periodTo: z.string().regex(/^(0[1-9]|1[0-6])$/).default('12'),
  metric: MetricIdEnum
}).strict().refine((q) => q.periodFrom <= q.periodTo, { message: 'periodFrom must not exceed periodTo', path: ['periodFrom'] });

export type AnalyzeTrendInput = z.infer<typeof AnalyzeTrendInputSchema>;

export function createAnalyzeTrendTool(
  source?: DataSourceOverride,
  gate?: { tier?: EnvironmentTier; registry?: MetricGate }
): ToolManifest<AnalyzeTrendInput, AnalyzeTrendResult> {
  return {
    name: 'analyze_trend',
    version: '1.0.0',
    family: 'analytic',
    priority: 'P1',
    purpose: 'Compute period-over-period series, deltas, min/max/average, and trend direction for a metric.',
    input: AnalyzeTrendInputSchema,
    output: AnalyzeTrendResultSchema,
    permissions: ['FinanceAnalyst', 'FinanceManager', 'TenantAdmin'],
    risk: 'low',
    approval: 'never',
    idempotency: 'pure',
    timeoutMs: 10_000,
    retry: { max: 2, on: ['TRANSIENT', 'TOOL_TIMEOUT'] },
    dataClass: 'aggregate',
    digestFields: ['entity', 'fiscalYear', 'metricId', 'metricLabel', 'currency', 'direction', 'min', 'max', 'average', 'points', 'isSynthetic', 'provenance'],
    audit: {
      action: 'TOOL_ANALYZE_TREND',
      fields: ['entity', 'fiscalYear', 'metricId', 'direction', 'isSynthetic']
    },
    failure: {
      userMessage: 'Unable to compute period trend analysis.',
      recoverable: true
    },
    outputDigest: (o) => ({
      entity: o.entity,
      fiscalYear: o.fiscalYear,
      metricId: o.metricId,
      metricLabel: o.metricLabel,
      currency: o.currency,
      direction: o.direction,
      min: o.min,
      max: o.max,
      average: o.average,
      points: o.points,
      isSynthetic: o.isSynthetic,
      ...(o.provenance ? { provenance: { sourceSystem: o.provenance.sourceSystem, queryHash: o.provenance.queryHash, freshness: o.provenance.freshness } } : {})
    }),
    async execute(input, ctx: ExecutionContext, signal: AbortSignal): Promise<AnalyzeTrendResult> {
      await ensureSemanticLoaded();
      const tier = gate?.tier ?? loadConfig().tier;
      (gate?.registry ?? defaultGate()).assertExecutable([input.metric], tier, ctx.organizationId);

      const perf = await getPerformance(
        {
          entities: [input.companyCode],
          fiscalYear: input.fiscalYear,
          periodFrom: input.periodFrom,
          periodTo: input.periodTo,
          metrics: [input.metric],
          groupBy: ['fiscal_period']
        },
        { tenant: ctx.organizationId, userId: ctx.userId, roles: ctx.userRoles, runCache: ctx.runCache, signal },
        { source, tier }
      );

      const sorted = [...perf.groups].sort((a, b) =>
        (a.key.fiscalPeriod ?? '').localeCompare(b.key.fiscalPeriod ?? '')
      );
      const firstGroup = sorted[0];
      const currency = firstGroup ? (firstGroup.metrics[0]?.unit === 'PERCENT' ? 'PCT' : firstGroup.currency) : 'USD';
      const metricLabel = firstGroup?.metrics[0]?.label ?? input.metric;

      const points: TrendPoint[] = [];
      let prevDec: ReturnType<typeof dec> | null = null;
      let ups = 0;
      let downs = 0;
      let sumDec = dec(0);
      let minVal: number | null = null;
      let maxVal: number | null = null;

      for (const g of sorted) {
        const m = g.metrics[0];
        if (!m) continue;
        const valDec = dec(m.valueText || m.value);
        sumDec = sumDec.plus(valDec);
        minVal = minVal === null ? m.value : Math.min(minVal, m.value);
        maxVal = maxVal === null ? m.value : Math.max(maxVal, m.value);

        let periodDelta: number | null = null;
        let periodDeltaPercent: number | null = null;
        if (prevDec !== null) {
          const dDec = valDec.minus(prevDec);
          periodDelta = toApiNumber(dec(toFixedString(dDec, 2)));
          if (dDec.gt(0)) ups += 1;
          else if (dDec.lt(0)) downs += 1;
          if (!prevDec.isZero()) {
            periodDeltaPercent = toApiNumber(dec(toFixedString(dDec.div(prevDec.abs()).times(100), 2)));
          }
        }
        prevDec = valDec;
        points.push({
          fiscalPeriod: g.key.fiscalPeriod ?? '01',
          value: m.value,
          valueText: m.valueText,
          periodDelta,
          periodDeltaPercent,
          recordCount: g.recordCount
        });
      }

      const average =
        points.length > 0 ? toApiNumber(dec(toFixedString(sumDec.div(points.length), 2))) : null;

      let direction: AnalyzeTrendResult['direction'] = 'INSUFFICIENT_DATA';
      if (points.length >= 2) {
        if (ups > 0 && downs === 0) direction = 'UPWARD';
        else if (downs > 0 && ups === 0) direction = 'DOWNWARD';
        else if (ups === 0 && downs === 0) direction = 'FLAT';
        else direction = 'MIXED';
      }

      return {
        entity: input.companyCode,
        fiscalYear: input.fiscalYear,
        metricId: input.metric,
        metricLabel,
        currency,
        direction,
        min: minVal,
        max: maxVal,
        average,
        points,
        isSynthetic: perf.provenance.isSynthetic,
        provenance: perf.provenance
      };
    }
  };
}
