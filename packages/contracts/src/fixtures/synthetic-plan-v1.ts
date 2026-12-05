import type { FinanceRecord } from '../metric-result.js';
import { SYNTHETIC_FINANCE_RECORDS } from './synthetic-fixtures.js';

/**
 * SYNTHETIC budget fixtures (G2-13). Derived deterministically from the base actual fixtures
 * (companies 1000 and 2000, fiscal year 2026): revenue lines ×1.20, expense lines ×0.90, in whole
 * cents. They are fake test data: they exist so version isolation and variance can be tested by
 * hand. They are NOT a budget of any company, and a Finance-owned budget source is still to be
 * decided (D-28).
 */
export const SYNTHETIC_PLAN_LABEL = 'SYNTHETIC_BUDGET_FIXTURE_DO_NOT_USE_IN_PRODUCTION';

const factor = (type: FinanceRecord['accountType']) => (type === 'REVENUE' ? 120 : type === 'EXPENSE' ? 90 : 100);

export const SYNTHETIC_BUDGET_RECORDS_V1: readonly FinanceRecord[] = Object.freeze(
  SYNTHETIC_FINANCE_RECORDS.map((r) => ({
    ...r,
    recordId: `BUD-${r.recordId}`,
    amount: Math.round(Math.round(r.amount * 100) * factor(r.accountType) / 100) / 100
  }))
);
