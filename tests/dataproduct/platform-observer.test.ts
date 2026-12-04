/**
 * G2-12: the agent's observer reports the platform quality codes to the user exactly like the existing
 * ones, so a result built on flagged data is never summarised as if it were clean.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { AgentPlan } from '@sria/contracts';
import { Observer } from '../../apps/cap/srv/agent/runtime/observer.ts';
import { ensureSemanticLoaded } from '../../apps/cap/srv/semantic/runtime.ts';

const step = {
  stepId: 'step-1', stepNumber: 1, tool: 'get_finance_metrics', args: { companyCode: '1000', fiscalYear: 2026 }, purpose: 'Fetch', dependsOn: [],
  expectedOutput: { minRecords: 1, requireEntities: ['1000'], requireMetrics: ['total_revenue'], allowEmpty: false }
};
const plan: AgentPlan = { planVersion: '1.0', planId: 'p', goalSummary: 'Plan', createdBy: 'template', revision: 0, steps: [step] };
const payload = (flags: Array<{ code: string; severity: string; message: string }>) => ({
  companyCode: '1000', fiscalYear: 2026, sourceType: 'fabric' as const, isSynthetic: true, recordCount: 4, calculatedAt: new Date().toISOString(),
  metrics: [{ metricId: 'total_revenue', label: 'Total Revenue', value: 150000, formattedValue: '$150,000.00', currency: 'USD', dataState: 'AVAILABLE', metricVersion: 'total_revenue@v1' }],
  dataQuality: { currency: 'USD', recordCount: 4, hasDuplicates: false, duplicateIds: [] },
  provenance: { qualityFlags: flags }
});
const observe = (flags: Array<{ code: string; severity: string; message: string }>) => new Observer().evaluate({
  step, stepIndex: 0, plan, attempt: 1, maxToolRetries: 2, replansUsed: 0, maxReplans: 2, priorResults: [],
  outcome: { status: 'SUCCESS', idempotencyKey: 'k', fromIdempotencyCache: false, outputDigest: {}, durationMs: 5, retryable: false, result: payload(flags) }
});

describe('observer and the platform quality codes', () => {
  it('surfaces UNBALANCED_DOCUMENT, MISSING_CURRENCY and INVALID_PERIOD as quality warnings, like the existing codes', async () => {
    await ensureSemanticLoaded();
    const v = observe([
      { code: 'UNBALANCED_DOCUMENT', severity: 'warning', message: 'a' }, { code: 'MISSING_CURRENCY', severity: 'warning', message: 'b' },
      { code: 'INVALID_PERIOD', severity: 'warning', message: 'c' }, { code: 'DUPLICATE_POSTING_KEY', severity: 'warning', message: 'd' }
    ]);
    assert.equal(v.verdict, 'FINISH');
    const w = (v.qualityWarnings ?? []).map((x: string) => x.split(':')[0]);
    for (const code of ['UNBALANCED_DOCUMENT', 'MISSING_CURRENCY', 'INVALID_PERIOD', 'DUPLICATE_POSTING_KEY']) assert.ok(w.includes(code), `${code} missing from ${JSON.stringify(w)}`);
  });
  it('information-only codes are not turned into warnings', async () => {
    await ensureSemanticLoaded();
    const v = observe([{ code: 'SYNTHETIC_DATA', severity: 'info', message: 'synthetic' }]);
    assert.deepEqual(v.qualityWarnings ?? [], []);
  });
});
