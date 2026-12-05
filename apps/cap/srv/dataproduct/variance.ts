/**
 * Variance versus a plan version (G2-13). Deterministic, exact-decimal, backend-only.
 *
 * Two SEPARATE governed reads (actual and the plan version) go through the whole data product, so
 * authorisation, bounds, semantic gating, tier rules and provenance apply to both. The results are
 * joined by group (company, period, business unit) AND currency, so a variance is never computed
 * across currencies and a group that exists on one side only is reported as missing, never invented.
 *
 *   variance        = actual − plan                    rounded to the metric's decimals
 *   variancePercent = variance ÷ |plan| × 100          CURRENCY metrics only; null when the plan is zero
 *   PERCENT metrics: variance is in percentage points; variancePercent is null
 */
import { PlanVersionEnum, VarianceResultSchema } from '@sria/contracts';
import type { DataProductQueryInput, DataProductResult, DataProductGroup, PlanVersion, VarianceEntry, VarianceResult } from '@sria/contracts';
import { dec, roundTo } from '../lib/finance/decimal.ts';
import { getPerformance, DataProductError } from './financial-performance.ts';
import type { DataProductContext, DataProductOptions } from './financial-performance.ts';

export type VarianceInput = Omit<DataProductQueryInput, 'dataVersion'> & { compareTo: PlanVersion };

const keyOf = (g: DataProductGroup) => JSON.stringify([g.key.companyCode ?? null, g.key.fiscalPeriod ?? null, g.key.businessUnit ?? null, g.currency]);

export async function getVariance(input: VarianceInput, ctx: DataProductContext, opts: DataProductOptions = {}): Promise<VarianceResult> {
  const cmp = PlanVersionEnum.safeParse((input as { compareTo?: unknown }).compareTo);
  if (!cmp.success) throw new DataProductError('BAD_QUERY', 'compareTo must be one of budget, forecast or scenario.');
  const { compareTo: _drop, ...base } = input;
  const actual = await getPerformance({ ...base, dataVersion: 'actual' }, ctx, opts);
  const plan = await getPerformance({ ...base, dataVersion: cmp.data }, ctx, opts);
  return joinVariance(actual, plan, cmp.data);
}

/** Pure join of two data-product results (exported for tests). */
export function joinVariance(actual: DataProductResult, plan: DataProductResult, compareTo: PlanVersion): VarianceResult {
  // groups with no records are "no data" placeholders (currency XXX): they never take part in a variance
  const a = new Map(actual.groups.filter((g) => g.recordCount > 0).map((g) => [keyOf(g), g]));
  const p = new Map(plan.groups.filter((g) => g.recordCount > 0).map((g) => [keyOf(g), g]));
  const keys = [...new Set([...a.keys(), ...p.keys()])].sort();
  const entries: VarianceEntry[] = [];
  for (const k of keys) {
    const ga = a.get(k), gp = p.get(k), ref = (ga ?? gp)!;
    for (const metricId of actual.query.metrics) {
      const ma = ga?.metrics.find((m) => m.metricId === metricId), mp = gp?.metrics.find((m) => m.metricId === metricId);
      const m = (ma ?? mp)!;
      const base = { key: ref.key, currency: ref.currency, metricId, label: m.label, unit: m.unit, decimals: m.decimals };
      if (!ma || !mp) {
        entries.push({ ...base, actual: ma ? ma.valueText : null, plan: mp ? mp.valueText : null, variance: null, variancePercent: null, missing: !ma ? 'actual' : 'plan', isZeroDenominator: false });
        continue;
      }
      const av = dec(ma.valueText), pv = dec(mp.valueText);
      // a result that rounds to zero is reported as 0, never "-0.00"
      const noNegZero = (d: ReturnType<typeof dec>) => (d.isZero() ? dec(0) : d);
      const variance = noNegZero(roundTo(av.minus(pv), m.decimals));
      const pct = m.unit === 'CURRENCY' && !pv.isZero() ? noNegZero(roundTo(av.minus(pv).div(pv.abs()).times(100), 2)) : null;
      entries.push({
        ...base, actual: roundTo(av, m.decimals).toFixed(m.decimals), plan: roundTo(pv, m.decimals).toFixed(m.decimals),
        variance: variance.toFixed(m.decimals), variancePercent: pct ? pct.toFixed(2) : null, isZeroDenominator: m.unit === 'CURRENCY' && pv.isZero()
      });
    }
  }
  return VarianceResultSchema.parse({
    query: { ...actual.query, compareTo, dataVersion: undefined },
    entries, provenance: { actual: actual.provenance, plan: plan.provenance }, converted: false
  });
}
