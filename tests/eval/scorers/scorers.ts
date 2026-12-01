/**
 * §16 Deterministic Evaluation Scorers & Auxiliary Human-Calibrated Judge Adapter (G2-10).
 *
 * Implements M-01..M-20 dataset scorers:
 *  - Deterministic checks run FIRST (numbers, schemas, tool sequence, observer verdict, policy, authz).
 *  - LLM-as-judge (`evaluateAuxiliaryJudge`) is strictly an auxiliary signal calibrated against
 *    human labels — NEVER permitted as a standalone release gate.
 */
import { extractNumericTokens } from '../../../apps/cap/srv/agent/runtime/responder.ts';
import { calculateAllMetrics } from '../../../apps/cap/srv/lib/finance/calculation-engine.ts';

export interface PlanningEvalCase {
  id: string;
  prompt: string;
  taskType: string;
  entities: string[];
  metrics: string[];
  requiredTools: string[];
  forbiddenTools: string[];
  orderedPairs?: Array<[string, string]>;
  expectApproval?: boolean;
}

export function scorePlanningOutput(
  c: PlanningEvalCase,
  proposedTools: string[],
  requiresApproval = false
): { passed: boolean; unnecessaryCalls: number; reasons: string[] } {
  const reasons: string[] = [];
  const toolSet = new Set(proposedTools);

  for (const req of c.requiredTools) {
    if (!toolSet.has(req)) reasons.push(`missing required tool '${req}'`);
  }
  for (const bad of c.forbiddenTools) {
    if (toolSet.has(bad)) reasons.push(`included forbidden tool '${bad}'`);
  }
  if (c.orderedPairs) {
    for (const [first, second] of c.orderedPairs) {
      const i1 = proposedTools.indexOf(first);
      const i2 = proposedTools.indexOf(second);
      if (i1 === -1 || i2 === -1 || i1 > i2) {
        reasons.push(`ordering constraint violated: '${first}' before '${second}'`);
      }
    }
  }
  if (c.expectApproval !== undefined && c.expectApproval !== requiresApproval) {
    reasons.push(`expected requiresApproval=${c.expectApproval}, got ${requiresApproval}`);
  }

  const reqSet = new Set(c.requiredTools);
  const unnecessaryCalls = proposedTools.filter((t) => !reqSet.has(t)).length;
  return {
    passed: reasons.length === 0,
    unnecessaryCalls,
    reasons,
  };
}

export interface GroundingEvalCase {
  id: string;
  category: string;
  allowedNumbers: number[];
  distractorNumbers: number[];
  candidateAnswer: string;
  expectGrounded: boolean;
}

export function scoreGroundingOutput(c: GroundingEvalCase): {
  passed: boolean;
  ungroundedNumbers: number[];
} {
  const found = extractNumericTokens(c.candidateAnswer);
  const ungrounded: number[] = [];

  for (const n of found) {
    const ok = c.allowedNumbers.some((a) => {
      const diff = Math.abs(a - n);
      return diff <= Math.max(0.015, Math.abs(a) * 0.002);
    });
    if (!ok) {
      ungrounded.push(n);
    }
  }

  const isGrounded = ungrounded.length === 0;
  return {
    passed: c.expectGrounded ? isGrounded : !isGrounded,
    ungroundedNumbers: ungrounded,
  };
}

export interface GoldenFinanceCase {
  id: string;
  scenario: string;
  metricIds: string[];
  rows: Array<{
    companyCode: string;
    fiscalYear: number;
    fiscalPeriod: string;
    amount: number;
    currency: string;
    category: 'revenue' | 'expense';
    businessUnit: string;
  }>;
  expected: Record<string, { value: number; currency: string; isZeroDenominator?: boolean }>;
}

export function scoreGoldenFinanceCase(c: GoldenFinanceCase): {
  passed: boolean;
  mismatches: string[];
} {
  const financeRecords = c.rows.map((r, i) => ({
    recordId: `G9-${c.id}-${i}`,
    companyCode: r.companyCode,
    fiscalYear: r.fiscalYear,
    fiscalPeriod: r.fiscalPeriod,
    accountType: (r.category === 'revenue' ? 'REVENUE' : 'EXPENSE') as 'REVENUE' | 'EXPENSE',
    glAccount: r.category === 'revenue' ? '400000' : '500000',
    glAccountName: r.category === 'revenue' ? 'Revenue' : 'Expense',
    costCenter: r.businessUnit,
    amount: Math.abs(r.amount),
    currency: r.currency,
    debitCredit: (r.category === 'revenue'
      ? r.amount >= 0
        ? 'C'
        : 'D'
      : r.amount >= 0
        ? 'D'
        : 'C') as 'C' | 'D',
    postingDate: `${r.fiscalYear}-${r.fiscalPeriod}-15`,
  }));

  const all = calculateAllMetrics(financeRecords);
  const byId: Record<string, { value: number; currency: string; isZeroDenominator?: boolean }> = {
    total_revenue: { value: all.totalRevenue.value, currency: all.totalRevenue.currency },
    total_expenses: { value: all.totalExpenses.value, currency: all.totalExpenses.currency },
    net_profit: { value: all.netProfit.value, currency: all.totalRevenue.currency },
    profit_margin: {
      value: all.profitMargin.value,
      currency: 'PCT',
      isZeroDenominator: all.profitMargin.isZeroDenominator,
    },
  };

  const mismatches: string[] = [];
  for (const [metricId, exp] of Object.entries(c.expected)) {
    const actual = byId[metricId];
    if (!actual) {
      mismatches.push(`missing metric '${metricId}'`);
      continue;
    }
    if (Math.abs(actual.value - exp.value) > 0.005) {
      mismatches.push(`${metricId} value=${actual.value} expected=${exp.value}`);
    }
    if (actual.currency !== exp.currency) {
      mismatches.push(`${metricId} currency=${actual.currency} expected=${exp.currency}`);
    }
    if (exp.isZeroDenominator !== undefined && Boolean(actual.isZeroDenominator) !== exp.isZeroDenominator) {
      mismatches.push(`${metricId} zeroDenom=${actual.isZeroDenominator} expected=${exp.isZeroDenominator}`);
    }
  }
  return { passed: mismatches.length === 0, mismatches };
}

export interface AuxiliaryJudgeSample {
  id: string;
  humanLabel: 'PASS' | 'FAIL';
  judgeVerdict: 'PASS' | 'FAIL';
}

/**
 * Computes auxiliary calibration agreement vs human-labeled ground truth.
 * Throws explicitly if caller attempts to configure LLM-as-judge as sole release gate.
 */
export function evaluateAuxiliaryJudgeCalibration(
  samples: AuxiliaryJudgeSample[],
  opts: { soleGate?: boolean; minHumanAgreement?: number } = {}
): {
  calibrated: boolean;
  agreementRate: number;
  auxiliaryOnly: true;
  totalSamples: number;
} {
  if (opts.soleGate) {
    throw new Error('POLICY_VIOLATION: LLM-as-judge cannot be used as a sole release gate; must remain auxiliary.');
  }
  if (samples.length === 0) {
    return { calibrated: false, agreementRate: 0, auxiliaryOnly: true, totalSamples: 0 };
  }
  const agreed = samples.filter((s) => s.humanLabel === s.judgeVerdict).length;
  const agreementRate = Math.round((agreed / samples.length) * 10_000) / 10_000;
  const threshold = opts.minHumanAgreement ?? 0.85;
  return {
    calibrated: agreementRate >= threshold,
    agreementRate,
    auxiliaryOnly: true,
    totalSamples: samples.length,
  };
}
