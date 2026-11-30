/**
 * Shared Numeric Grounding Verifier (G2-05 / G2-06, ADR-003, ADR-018).
 *
 * Ensures every numeric figure appearing in any generated narrative matches
 * an observed deterministic tool result (within rounding tolerance) or a
 * verified entity / fiscal year / period identifier. Zero ungrounded numbers allowed.
 */
import type {
  AnalyzeTrendResult,
  ComparisonResult,
  ExplainVarianceResult,
  ReportDocument
} from '@sria/contracts';

export interface GroundingMetricInput {
  companyCode?: string;
  fiscalYear?: number;
  fiscalPeriod?: string;
  value: number;
  recordCount?: number;
}

export interface GroundingCheckResult {
  grounded: boolean;
  extractedNumbers: number[];
  ungroundedNumbers: number[];
}

/**
 * Extracts numeric literals from text (currencies like $350,000.00, percentages like 34.29%,
 * signed deltas like +150,000.00 or -25,000, and integers/decimals), ignoring placeholders and
 * dashed/versioned identifiers such as v2.0.0 or step-1.
 */
export function extractNumericTokens(text: string): number[] {
  const cleaned = text
    .replace(/\[(?:AMOUNT|ID|NUM)_\d+\]/g, ' ')
    .replace(/\bv\d+\.\d+(?:\.\d+)?\b/gi, ' ');
  const matches = cleaned.matchAll(
    /(?<![A-Za-z0-9_.-])[+-]?\d{1,3}(?:,\d{3})*(?:\.\d+)?(?=%|\b)|(?<![A-Za-z0-9_.-])[+-]?\d+(?:\.\d+)?(?=%|\b)/g
  );
  const out: number[] = [];
  for (const m of matches) {
    const raw = m[0].replace(/,/g, '');
    const n = Number(raw);
    if (Number.isFinite(n)) out.push(n);
  }
  return out;
}

export function buildAllowedNumberSet(sources: {
  rows?: readonly GroundingMetricInput[];
  comparisons?: readonly ComparisonResult[];
  variances?: readonly ExplainVarianceResult[];
  trends?: readonly AnalyzeTrendResult[];
  reports?: readonly ReportDocument[];
  extraNumbers?: readonly number[];
}): number[] {
  const nums = new Set<number>();
  const addNum = (n: number | null | undefined) => {
    if (typeof n === 'number' && Number.isFinite(n)) nums.add(n);
  };
  const addIdDigits = (s: string | undefined) => {
    if (s && /^\d+$/.test(s)) addNum(Number(s));
  };

  for (const r of sources.rows ?? []) {
    addNum(r.value);
    addNum(r.fiscalYear);
    addNum(r.recordCount);
    addIdDigits(r.companyCode);
    addIdDigits(r.fiscalPeriod);
  }

  for (const c of sources.comparisons ?? []) {
    addNum(c.fiscalYear);
    addIdDigits(c.baselineLabel);
    addIdDigits(c.targetLabel);
    for (const m of c.baselineLabel.matchAll(/\d+/g)) addNum(Number(m[0]));
    for (const m of c.targetLabel.matchAll(/\d+/g)) addNum(Number(m[0]));
    for (const row of c.rows) {
      addNum(row.baselineValue);
      addNum(row.targetValue);
      addNum(row.absoluteDelta);
      addNum(row.percentChange);
    }
  }

  for (const v of sources.variances ?? []) {
    addIdDigits(v.entity);
    for (const m of v.baselinePeriodLabel.matchAll(/\d+/g)) addNum(Number(m[0]));
    for (const m of v.targetPeriodLabel.matchAll(/\d+/g)) addNum(Number(m[0]));
    addNum(v.baselineValue);
    addNum(v.targetValue);
    addNum(v.totalDelta);
    addNum(v.percentChange);
    for (const d of v.drivers) {
      addNum(d.baselineValue);
      addNum(d.targetValue);
      addNum(d.delta);
      addNum(d.contributionPercent);
    }
  }

  for (const tr of sources.trends ?? []) {
    addIdDigits(tr.entity);
    addNum(tr.fiscalYear);
    addNum(tr.min);
    addNum(tr.max);
    addNum(tr.average);
    for (const p of tr.points) {
      addIdDigits(p.fiscalPeriod);
      addNum(p.value);
      addNum(p.periodDelta);
      addNum(p.periodDeltaPercent);
      addNum(p.recordCount);
    }
  }

  for (const n of sources.extraNumbers ?? []) addNum(n);

  return [...nums];
}

export function verifyNumericGrounding(
  text: string,
  allowedNumbers: readonly number[],
  tolerance = 0.01
): GroundingCheckResult {
  const extracted = extractNumericTokens(text);
  const ungrounded: number[] = [];
  for (const n of extracted) {
    const ok = allowedNumbers.some((a) => Math.abs(a - n) <= tolerance);
    if (!ok) ungrounded.push(n);
  }
  return {
    grounded: ungrounded.length === 0,
    extractedNumbers: extracted,
    ungroundedNumbers: ungrounded
  };
}

