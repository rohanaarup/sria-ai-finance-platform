/**
 * Approved Tool P1: explain_variance (§11 Manifest).
 *
 * 100% deterministic variance attribution between two periods (or entities)
 * broken down by approved dimension (`business_unit` or `fiscal_period`).
 * Produces identical output for identical input and verifies 100% numeric
 * grounding of its templated narrative via `verifyNumericGrounding` (G2-06.5).
 */
import { z } from 'zod';
import {
  ExplainVarianceResultSchema,
  MetricIdEnum,
  type ExplainVarianceResult,
  type VarianceDriver
} from '@sria/contracts';
import type { ExecutionContext } from '../../../ai/tool-registry.ts';
import { getPerformance, type DataSourceOverride } from '../../../dataproduct/financial-performance.ts';
import { dec, toApiNumber, toFixedString } from '../../../lib/finance/decimal.ts';
import { ensureSemanticLoaded } from '../../../semantic/runtime.ts';
import { loadConfig, type EnvironmentTier } from '../../../lib/config/app-config.ts';
import { defaultGate, type MetricGate } from '../../../semantic/gate.ts';
import type { ToolManifest } from '../manifest.ts';
import { computeVariancePair } from './variance-math.ts';
import { buildAllowedNumberSet, verifyNumericGrounding } from '../../composer/grounding-verifier.ts';

const PeriodRangeSchema = z.object({
  fiscalYear: z.number().int().min(2000).max(2100),
  periodFrom: z.string().regex(/^(0[1-9]|1[0-6])$/).default('01'),
  periodTo: z.string().regex(/^(0[1-9]|1[0-6])$/).default('12')
}).strict();

export const ExplainVarianceInputSchema = z.object({
  companyCode: z.string().regex(/^[A-Za-z0-9_]{1,10}$/, 'Invalid company code'),
  metric: MetricIdEnum,
  baseline: PeriodRangeSchema,
  target: PeriodRangeSchema,
  breakdownBy: z.enum(['business_unit', 'fiscal_period']).default('business_unit')
}).strict();

export type ExplainVarianceInput = z.infer<typeof ExplainVarianceInputSchema>;

function fmtPeriod(p: { fiscalYear: number; periodFrom: string; periodTo: string }): string {
  if (p.periodFrom === '01' && (p.periodTo === '12' || p.periodTo === '16')) return `FY ${p.fiscalYear}`;
  return p.periodFrom === p.periodTo ? `FY ${p.fiscalYear} P${p.periodFrom}` : `FY ${p.fiscalYear} P${p.periodFrom}–P${p.periodTo}`;
}

export function createExplainVarianceTool(
  source?: DataSourceOverride,
  gate?: { tier?: EnvironmentTier; registry?: MetricGate }
): ToolManifest<ExplainVarianceInput, ExplainVarianceResult> {
  return {
    name: 'explain_variance',
    version: '1.0.0',
    family: 'analytic',
    priority: 'P1',
    purpose: 'Deterministically decompose metric variance across periods by business unit or period with a grounded explanation.',
    input: ExplainVarianceInputSchema,
    output: ExplainVarianceResultSchema,
    permissions: ['FinanceAnalyst', 'FinanceManager', 'TenantAdmin'],
    risk: 'low',
    approval: 'never',
    idempotency: 'pure',
    timeoutMs: 12_000,
    retry: { max: 2, on: ['TRANSIENT', 'TOOL_TIMEOUT'] },
    dataClass: 'aggregate',
    digestFields: [
      'entity', 'metricId', 'metricLabel', 'currency', 'baselinePeriodLabel', 'targetPeriodLabel',
      'baselineValue', 'targetValue', 'totalDelta', 'totalDeltaText', 'percentChange', 'percentChangeText',
      'direction', 'breakdownDimension', 'drivers', 'narrative', 'grounded', 'isSynthetic', 'provenance'
    ],
    audit: {
      action: 'TOOL_EXPLAIN_VARIANCE',
      fields: ['entity', 'metricId', 'baselinePeriodLabel', 'targetPeriodLabel', 'totalDelta', 'isSynthetic']
    },
    failure: {
      userMessage: 'Unable to decompose variance for the requested metric and periods.',
      recoverable: true
    },
    outputDigest: (o) => ({
      entity: o.entity,
      metricId: o.metricId,
      metricLabel: o.metricLabel,
      currency: o.currency,
      baselinePeriodLabel: o.baselinePeriodLabel,
      targetPeriodLabel: o.targetPeriodLabel,
      baselineValue: o.baselineValue,
      targetValue: o.targetValue,
      totalDelta: o.totalDelta,
      totalDeltaText: o.totalDeltaText,
      percentChange: o.percentChange,
      percentChangeText: o.percentChangeText,
      direction: o.direction,
      breakdownDimension: o.breakdownDimension,
      drivers: o.drivers,
      narrative: o.narrative,
      grounded: o.grounded,
      isSynthetic: o.isSynthetic,
      ...(o.provenance ? { provenance: { sourceSystem: o.provenance.sourceSystem, queryHash: o.provenance.queryHash, freshness: o.provenance.freshness } } : {})
    }),
    async execute(input, ctx: ExecutionContext, signal: AbortSignal): Promise<ExplainVarianceResult> {
      await ensureSemanticLoaded();
      const tier = gate?.tier ?? loadConfig().tier;
      (gate?.registry ?? defaultGate()).assertExecutable([input.metric], tier, ctx.organizationId);

      const dpCtx = { tenant: ctx.organizationId, userId: ctx.userId, roles: ctx.userRoles, runCache: ctx.runCache, signal };
      const [baseTotal, tgtTotal, baseSplit, tgtSplit] = await Promise.all([
        getPerformance({ entities: [input.companyCode], fiscalYear: input.baseline.fiscalYear, periodFrom: input.baseline.periodFrom, periodTo: input.baseline.periodTo, metrics: [input.metric], groupBy: ['company_code'] }, dpCtx, { source, tier }),
        getPerformance({ entities: [input.companyCode], fiscalYear: input.target.fiscalYear, periodFrom: input.target.periodFrom, periodTo: input.target.periodTo, metrics: [input.metric], groupBy: ['company_code'] }, dpCtx, { source, tier }),
        getPerformance({ entities: [input.companyCode], fiscalYear: input.baseline.fiscalYear, periodFrom: input.baseline.periodFrom, periodTo: input.baseline.periodTo, metrics: [input.metric], groupBy: [input.breakdownBy] }, dpCtx, { source, tier }),
        getPerformance({ entities: [input.companyCode], fiscalYear: input.target.fiscalYear, periodFrom: input.target.periodFrom, periodTo: input.target.periodTo, metrics: [input.metric], groupBy: [input.breakdownBy] }, dpCtx, { source, tier })
      ]);

      const bg = baseTotal.groups[0]!;
      const tg = tgtTotal.groups[0]!;
      const bm = bg.metrics[0]!;
      const tm = tg.metrics[0]!;
      const currency = bg.currency === 'XXX' ? (tg.currency === 'XXX' ? 'USD' : tg.currency) : bg.currency;
      const summaryRow = computeVariancePair({
        metricId: input.metric,
        label: tm?.label ?? bm?.label ?? input.metric,
        unit: (tm?.unit ?? 'CURRENCY') as 'CURRENCY' | 'PERCENT',
        currency,
        baselineValueText: bm?.valueText ?? '0.00',
        targetValueText: tm?.valueText ?? '0.00'
      });

      const keyOf = (g: (typeof baseSplit.groups)[number]) =>
        input.breakdownBy === 'business_unit' ? (g.key.businessUnit ?? 'UNASSIGNED') : (g.key.fiscalPeriod ?? 'ALL');

      const baseMap = new Map<string, string>();
      const tgtMap = new Map<string, string>();
      for (const g of baseSplit.groups) baseMap.set(keyOf(g), g.metrics[0]?.valueText ?? '0.00');
      for (const g of tgtSplit.groups) tgtMap.set(keyOf(g), g.metrics[0]?.valueText ?? '0.00');

      const allKeys = [...new Set([...baseMap.keys(), ...tgtMap.keys()])].sort();
      const totalDeltaDec = dec(summaryRow.targetText).minus(dec(summaryRow.baselineText));

      const drivers: VarianceDriver[] = allKeys.map((k) => {
        const bDec = dec(baseMap.get(k) ?? '0.00');
        const tDec = dec(tgtMap.get(k) ?? '0.00');
        const dDec = tDec.minus(bDec);
        const dRound = toFixedString(dDec, 2);
        const dNum = toApiNumber(dec(dRound));
        let contrib: number | null = null;
        if (!totalDeltaDec.isZero()) {
          contrib = toApiNumber(dec(toFixedString(dDec.div(totalDeltaDec).times(100), 2)));
        }
        return {
          driverKey: k,
          driverLabel: k,
          baselineValue: toApiNumber(bDec),
          targetValue: toApiNumber(tDec),
          delta: dNum,
          deltaText: `${dNum > 0 ? '+' : ''}${dRound}`,
          contributionPercent: contrib
        };
      });

      // Deterministic sort: largest absolute delta descending, then lexical driverKey
      drivers.sort((a, b) => {
        const diff = Math.abs(b.delta) - Math.abs(a.delta);
        return diff !== 0 ? diff : a.driverKey.localeCompare(b.driverKey);
      });

      const baseLabel = fmtPeriod(input.baseline);
      const tgtLabel = fmtPeriod(input.target);
      const direction: ExplainVarianceResult['direction'] =
        summaryRow.absoluteDelta > 0 ? 'INCREASE' : summaryRow.absoluteDelta < 0 ? 'DECREASE' : 'UNCHANGED';

      const driverSummary =
        drivers.length > 0
          ? ` Top drivers by ${input.breakdownBy}: ${drivers
              .slice(0, 3)
              .map((d) => `${d.driverLabel} (${d.deltaText}${d.contributionPercent !== null ? `, ${d.contributionPercent}%` : ''})`)
              .join('; ')}.`
          : '';

      const synthNotice = tgtTotal.provenance.isSynthetic ? ' Source: synthetic test fixtures.' : '';
      const narrative = `Company ${input.companyCode} ${summaryRow.label} changed from ${summaryRow.baselineText} (${baseLabel}) to ${summaryRow.targetText} (${tgtLabel}), a net change of ${summaryRow.absoluteDeltaText} (${summaryRow.percentChangeText}).${driverSummary}${synthNotice}`;

      const partial: ExplainVarianceResult = {
        entity: input.companyCode,
        metricId: input.metric,
        metricLabel: summaryRow.label,
        currency: summaryRow.currency,
        baselinePeriodLabel: baseLabel,
        targetPeriodLabel: tgtLabel,
        baselineValue: summaryRow.baselineValue,
        targetValue: summaryRow.targetValue,
        totalDelta: summaryRow.absoluteDelta,
        totalDeltaText: summaryRow.absoluteDeltaText,
        percentChange: summaryRow.percentChange,
        percentChangeText: summaryRow.percentChangeText,
        direction,
        breakdownDimension: input.breakdownBy,
        drivers,
        narrative,
        grounded: true,
        isSynthetic: tgtTotal.provenance.isSynthetic,
        provenance: tgtTotal.provenance,
        qualityFlags: [...baseTotal.provenance.qualityFlags, ...tgtTotal.provenance.qualityFlags]
      };

      const allowed = buildAllowedNumberSet({ variances: [partial] });
      const check = verifyNumericGrounding(narrative, allowed);
      partial.grounded = check.grounded;

      return partial;
    }
  };
}
