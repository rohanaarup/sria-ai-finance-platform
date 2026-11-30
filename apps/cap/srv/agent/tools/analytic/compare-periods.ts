/**
 * Approved Tool P1: compare_periods (§11 Manifest).
 *
 * Compares financial metrics for an authorized company code across two periods or
 * fiscal years using `getPerformance` and Decimal arithmetic.
 */
import { z } from 'zod';
import { ComparisonResultSchema, MetricIdEnum, type ComparisonResult } from '@sria/contracts';
import type { ExecutionContext } from '../../../ai/tool-registry.ts';
import { getPerformance, type DataSourceOverride } from '../../../dataproduct/financial-performance.ts';
import { DataQualityError } from '../../../lib/finance/calculation-engine.ts';
import { ensureSemanticLoaded } from '../../../semantic/runtime.ts';
import { loadConfig, type EnvironmentTier } from '../../../lib/config/app-config.ts';
import { defaultGate, type MetricGate } from '../../../semantic/gate.ts';
import type { ToolManifest } from '../manifest.ts';
import { computeVariancePair } from './variance-math.ts';

const PeriodSliceSchema = z.object({
  fiscalYear: z.number().int().min(2000).max(2100),
  periodFrom: z.string().regex(/^(0[1-9]|1[0-6])$/).default('01'),
  periodTo: z.string().regex(/^(0[1-9]|1[0-6])$/).default('12')
}).strict().refine((p) => p.periodFrom <= p.periodTo, {
  message: 'periodFrom must not exceed periodTo',
  path: ['periodFrom']
});

export const ComparePeriodsInputSchema = z.object({
  companyCode: z.string().regex(/^[A-Za-z0-9_]{1,10}$/, 'Invalid company code'),
  baseline: PeriodSliceSchema,
  target: PeriodSliceSchema,
  metrics: z.array(MetricIdEnum).min(1)
}).strict().refine(
  (v) =>
    v.baseline.fiscalYear !== v.target.fiscalYear ||
    v.baseline.periodFrom !== v.target.periodFrom ||
    v.baseline.periodTo !== v.target.periodTo,
  {
    message: 'baseline and target periods must differ',
    path: ['target']
  }
);

export type ComparePeriodsInput = z.infer<typeof ComparePeriodsInputSchema>;

function labelForPeriod(p: { fiscalYear: number; periodFrom: string; periodTo: string }): string {
  if (p.periodFrom === '01' && (p.periodTo === '12' || p.periodTo === '16')) {
    return `FY ${p.fiscalYear}`;
  }
  return p.periodFrom === p.periodTo
    ? `FY ${p.fiscalYear} P${p.periodFrom}`
    : `FY ${p.fiscalYear} P${p.periodFrom}–P${p.periodTo}`;
}

export function createComparePeriodsTool(
  source?: DataSourceOverride,
  gate?: { tier?: EnvironmentTier; registry?: MetricGate }
): ToolManifest<ComparePeriodsInput, ComparisonResult> {
  return {
    name: 'compare_periods',
    version: '1.0.0',
    family: 'analytic',
    priority: 'P1',
    purpose: 'Compare financial metrics across two accounting periods or fiscal years for one company.',
    input: ComparePeriodsInputSchema,
    output: ComparisonResultSchema,
    permissions: ['FinanceAnalyst', 'FinanceManager', 'TenantAdmin'],
    risk: 'low',
    approval: 'never',
    idempotency: 'pure',
    timeoutMs: 10_000,
    retry: { max: 2, on: ['TRANSIENT', 'TOOL_TIMEOUT'] },
    dataClass: 'aggregate',
    digestFields: ['kind', 'baselineLabel', 'targetLabel', 'currency', 'rows', 'isSynthetic', 'provenance'],
    audit: {
      action: 'TOOL_COMPARE_PERIODS',
      fields: ['baselineLabel', 'targetLabel', 'currency', 'isSynthetic']
    },
    failure: {
      userMessage: 'Unable to compare the two requested accounting periods.',
      recoverable: true
    },
    outputDigest: (o) => ({
      kind: o.kind,
      baselineLabel: o.baselineLabel,
      targetLabel: o.targetLabel,
      currency: o.currency,
      rows: o.rows,
      isSynthetic: o.isSynthetic,
      ...(o.provenance ? {
        provenance: {
          sourceSystem: o.provenance.sourceSystem,
          queryHash: o.provenance.queryHash,
          freshness: o.provenance.freshness,
          environmentTier: o.provenance.environmentTier
        }
      } : {})
    }),
    async execute(input, ctx: ExecutionContext, signal: AbortSignal): Promise<ComparisonResult> {
      await ensureSemanticLoaded();
      const tier = gate?.tier ?? loadConfig().tier;
      (gate?.registry ?? defaultGate()).assertExecutable(input.metrics, tier, ctx.organizationId);

      const dpCtx = { tenant: ctx.organizationId, userId: ctx.userId, roles: ctx.userRoles, runCache: ctx.runCache, signal };
      const [basePerf, tgtPerf] = await Promise.all([
        getPerformance(
          {
            entities: [input.companyCode],
            fiscalYear: input.baseline.fiscalYear,
            periodFrom: input.baseline.periodFrom,
            periodTo: input.baseline.periodTo,
            metrics: input.metrics,
            groupBy: ['company_code']
          },
          dpCtx,
          { source, tier }
        ),
        getPerformance(
          {
            entities: [input.companyCode],
            fiscalYear: input.target.fiscalYear,
            periodFrom: input.target.periodFrom,
            periodTo: input.target.periodTo,
            metrics: input.metrics,
            groupBy: ['company_code']
          },
          dpCtx,
          { source, tier }
        )
      ]);

      const bg = basePerf.groups[0]!;
      const tg = tgtPerf.groups[0]!;
      if (bg.currency !== tg.currency && bg.currency !== 'XXX' && tg.currency !== 'XXX') {
        throw new DataQualityError('MIXED_CURRENCIES', `Currency mismatch across periods (${bg.currency} vs ${tg.currency}).`);
      }

      const effectiveCurrency = bg.currency === 'XXX' ? (tg.currency === 'XXX' ? 'USD' : tg.currency) : bg.currency;
      const rows = input.metrics.map((metricId) => {
        const bm = bg.metrics.find((m) => m.metricId === metricId)!;
        const tm = tg.metrics.find((m) => m.metricId === metricId)!;
        return computeVariancePair({
          metricId,
          label: bm?.label ?? tm?.label ?? metricId,
          unit: (bm?.unit ?? tm?.unit ?? 'CURRENCY') as 'CURRENCY' | 'PERCENT',
          currency: effectiveCurrency,
          baselineValueText: bm?.valueText ?? '0.00',
          targetValueText: tm?.valueText ?? '0.00'
        });
      });

      return {
        kind: 'periods',
        baselineLabel: labelForPeriod(input.baseline),
        targetLabel: labelForPeriod(input.target),
        currency: effectiveCurrency,
        rows,
        isSynthetic: tgtPerf.provenance.isSynthetic,
        provenance: tgtPerf.provenance,
        qualityFlags: [...basePerf.provenance.qualityFlags, ...tgtPerf.provenance.qualityFlags]
      };
    }
  };
}
