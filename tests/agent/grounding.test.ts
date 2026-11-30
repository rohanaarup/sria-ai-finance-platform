/**
 * G2-05.9 Numeric Grounding Check & Regeneration / Fallback Tests.
 *
 * Ensures final prose answers contain ZERO ungrounded numbers:
 *  - Matching values & small rounding deltas pass grounding check
 *  - Invented/hallucinated figures fail grounding and trigger 1 regeneration
 *  - If regeneration still contains ungrounded figures, falls back to
 *    deterministic templated summary (`source: 'deterministic_fallback'`, 0 ungrounded numbers)
 */
import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { BudgetTracker } from '../../apps/cap/srv/agent/runtime/budgets.ts';
import {
  Responder,
  extractNumericTokens,
  buildAllowedNumberSet,
  verifyNumericGrounding,
  type ObservedMetricRow
} from '../../apps/cap/srv/agent/runtime/responder.ts';

const SAMPLE_ROWS: ObservedMetricRow[] = [
  {
    companyCode: '1000',
    fiscalYear: 2026,
    metricId: 'total_revenue',
    label: 'Total Revenue',
    value: 350000,
    formattedValue: '$350,000.00',
    currency: 'USD',
    dataState: 'AVAILABLE',
    metricVersion: 'total_revenue@v1',
    isSynthetic: true,
    recordCount: 8
  },
  {
    companyCode: '1000',
    fiscalYear: 2026,
    metricId: 'profit_margin',
    label: 'Profit Margin',
    value: 34.29,
    formattedValue: '34.29%',
    currency: 'PCT',
    dataState: 'AVAILABLE',
    metricVersion: 'profit_margin@v1',
    isSynthetic: true,
    recordCount: 8
  }
];

describe('G2-05.9 Numeric Grounding Verification', () => {
  it('extracts numeric literals accurately while ignoring identifiers and placeholders', () => {
    const tokens = extractNumericTokens(
      'Company 1000 (FY 2026): Total Revenue $350,000.00, Profit Margin 34.29% and step-1 [AMOUNT_1].'
    );
    assert.deepEqual(tokens, [1000, 2026, 350000, 34.29]);
  });

  it('accepts observed values and rejects any hallucinated figure', () => {
    const allowed = buildAllowedNumberSet(SAMPLE_ROWS);
    const ok = verifyNumericGrounding(
      'Company 1000 earned $350,000.00 with a 34.29% profit margin in FY 2026.',
      allowed
    );
    assert.equal(ok.grounded, true);
    assert.deepEqual(ok.ungroundedNumbers, []);

    const bad = verifyNumericGrounding(
      'Company 1000 earned $999,500.00 with a 42.5% margin in FY 2026.',
      allowed
    );
    assert.equal(bad.grounded, false);
    assert.deepEqual(bad.ungroundedNumbers, [999500, 42.5]);
  });

  it('regenerates once when model hallucinates and succeeds on grounded retry', async () => {
    let calls = 0;
    const gw = {
      complete: async () => {
        calls += 1;
        const summary =
          calls === 1
            ? 'Company 1000 generated $999,999.00 in FY 2026.' // ungrounded
            : 'Company 1000 generated $350,000.00 Total Revenue (34.29% Profit Margin) in FY 2026.'; // grounded
        return {
          text: summary,
          data: { summary },
          usage: { inputTokens: 80, outputTokens: 25 }
        };
      }
    } as any;

    const responder = new Responder(gw);
    const out = await responder.compose({
      rows: SAMPLE_ROWS,
      qualityWarnings: [],
      ctx: { tenant: 'TENANT_A', userId: 'analyst', runId: 'r1' },
      budgets: new BudgetTracker(),
      useModel: true
    });

    assert.equal(calls, 2);
    assert.equal(out.grounded, true);
    assert.equal(out.source, 'model');
    assert.equal(out.regenerations, 1);
  });

  it('falls back to deterministic templated summary if regeneration still contains ungrounded numbers', async () => {
    let calls = 0;
    const gw = {
      complete: async () => {
        calls += 1;
        const summary = 'Hallucinated $888,888.00 figure for company 1000.';
        return {
          text: summary,
          data: { summary },
          usage: { inputTokens: 80, outputTokens: 25 }
        };
      }
    } as any;

    const responder = new Responder(gw);
    const out = await responder.compose({
      rows: SAMPLE_ROWS,
      qualityWarnings: [],
      ctx: { tenant: 'TENANT_A', userId: 'analyst', runId: 'r2' },
      budgets: new BudgetTracker(),
      useModel: true
    });

    assert.equal(calls, 2, 'at most 1 regeneration after initial model call');
    assert.equal(out.source, 'deterministic_fallback');
    assert.equal(out.grounded, true);

    const verifyFallback = verifyNumericGrounding(out.text, buildAllowedNumberSet(SAMPLE_ROWS));
    assert.equal(verifyFallback.grounded, true, 'deterministic fallback must have 0 ungrounded numbers');
    assert.deepEqual(verifyFallback.ungroundedNumbers, []);
  });
});
