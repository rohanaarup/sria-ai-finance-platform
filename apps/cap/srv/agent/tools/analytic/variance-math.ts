/**
 * Shared Decimal Variance & Percent Change Helpers (G2-06, ADR-013).
 * Uses `decimal.js` (ROUND_HALF_UP) for all financial comparisons.
 */
import type { ComparisonRow } from '@sria/contracts';
import { dec, toApiNumber, toFixedString } from '../../../lib/finance/decimal.ts';

export function computeVariancePair(params: {
  metricId: string;
  label: string;
  unit: 'CURRENCY' | 'PERCENT';
  currency: string;
  baselineValueText: string;
  targetValueText: string;
}): ComparisonRow {
  const { metricId, label, unit, currency, baselineValueText, targetValueText } = params;
  const baseDec = dec(baselineValueText);
  const tgtDec = dec(targetValueText);
  const deltaDec = tgtDec.minus(baseDec);
  const absDeltaRounded = toFixedString(deltaDec, 2);
  const absDeltaNum = toApiNumber(dec(absDeltaRounded));

  const zeroBaseline = baseDec.isZero();
  let pctNum: number | null = null;
  let pctText = 'N/A (zero baseline)';
  if (!zeroBaseline) {
    const pctDec = deltaDec.div(baseDec.abs()).times(100);
    const rounded = toFixedString(pctDec, 2);
    pctNum = toApiNumber(dec(rounded));
    pctText = `${pctNum > 0 ? '+' : ''}${rounded}%`;
  }

  const direction: 'UP' | 'DOWN' | 'FLAT' = deltaDec.gt(0)
    ? 'UP'
    : deltaDec.lt(0)
      ? 'DOWN'
      : 'FLAT';

  return {
    metricId,
    label,
    unit,
    currency: unit === 'PERCENT' ? 'PCT' : currency,
    baselineValue: toApiNumber(baseDec),
    baselineText: baselineValueText,
    targetValue: toApiNumber(tgtDec),
    targetText: targetValueText,
    absoluteDelta: absDeltaNum,
    absoluteDeltaText: `${absDeltaNum > 0 ? '+' : ''}${absDeltaRounded}`,
    percentChange: pctNum,
    percentChangeText: pctText,
    zeroBaseline,
    direction
  };
}
