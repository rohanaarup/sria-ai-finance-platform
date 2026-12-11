/**
 * G2-19 golden event trace: five scenarios run through the real run engine (deterministic mock data, template planner, no model)
 * and their ORDERED, normalised events are compared with the recorded files in tests/fixtures/traces. Any refactor of the run engine
 * must leave these identical. The same files feed the trace viewer. Re-record on purpose with: UPDATE_TRACES=1 npm run test:root
 *
 * Normalised = ids, timestamps, durations, token counts and free text are dropped; only the shape of the run is kept (no figures).
 */
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AgentPlan, PlanStep } from '@sria/contracts';
import { RunEngine } from '../../apps/cap/srv/agent/runtime/run-engine.ts';
import { ApprovalService, resetApprovalService } from '../../apps/cap/srv/agent/approvals/approval-service.ts';
import { PolicyDecisionPoint } from '../../apps/cap/srv/agent/policy/decision-point.ts';
import { connectTestDb } from '../../apps/cap/test/helpers/test-db.ts';
import { ensureSemanticLoaded } from '../../apps/cap/srv/semantic/runtime.ts';

const dir = resolve(dirname(fileURLToPath(import.meta.url)), '../fixtures/traces');
const CTX = { organizationId: 'TENANT_A', userId: 'analyst', userRoles: ['FinanceAnalyst', 'FinanceManager'] };
const OPEN = { minRecords: null, requireEntities: null, requireMetrics: null, allowEmpty: true };
const P = { fiscalYear: 2026, periodFrom: '01', periodTo: '12' };
const plan = (steps: Array<Partial<PlanStep> & { stepId: string; tool: string; args: Record<string, unknown> }>): AgentPlan => ({
  planVersion: '1.0', planId: randomUUID(), goalSummary: 'recorded scenario', createdBy: 'template', revision: 0,
  steps: steps.map((s, i) => ({ stepNumber: i + 1, purpose: `step ${i + 1}`, dependsOn: [], expectedOutput: OPEN, ...s })) as PlanStep[]
});

export interface Scenario { id: string; title: string; request: string; prompt?: string; prePlanned?: () => AgentPlan }
export const SCENARIOS: Scenario[] = [
  { id: 'single-metric', title: 'Single metric', request: 'Show revenue for company 1000 in 2026', prompt: 'Show revenue for company 1000 in 2026' },
  { id: 'comparison', title: 'Comparison', request: 'Compare revenue of company 1000 and 2000 for 2026', prompt: 'Compare revenue of company 1000 and 2000 for 2026' },
  { id: 'variance', title: 'Variance explained', request: 'Explain the change in revenue for company 1000 between FY2025 and FY2026', prePlanned: () => plan([{ stepId: 's1', tool: 'explain_variance', args: { companyCode: '1000', metric: 'total_revenue', baseline: { ...P, fiscalYear: 2025 }, target: P, breakdownBy: 'business_unit' } }]) },
  { id: 'anomaly', title: 'Anomaly check', request: 'Check revenue for company 1000 in 2026 for unusual months', prePlanned: () => plan([{ stepId: 's1', tool: 'detect_anomalies', args: { companyCode: '1000', fiscalYear: 2026, metric: 'total_revenue', thresholdSigma: 2 } }]) },
  { id: 'multi-step', title: 'Multi-step review', request: 'Review company 1000 for 2026: figures, unusual months, then explain the change', prePlanned: () => plan([
    { stepId: 's1', tool: 'get_finance_metrics', args: { companyCode: '1000', fiscalYear: 2026, metrics: ['total_revenue'] } },
    { stepId: 's2', tool: 'detect_anomalies', args: { companyCode: '1000', fiscalYear: 2026, metric: 'total_revenue', thresholdSigma: 2 } },
    { stepId: 's3', tool: 'explain_variance', dependsOn: ['s1', 's2'], args: { companyCode: '1000', metric: 'total_revenue', baseline: { ...P, fiscalYear: 2025 }, target: P, breakdownBy: 'business_unit' } }]) }
];

const normEvent = (e: any) => ({ type: e.type, ...(e.stepId ? { stepId: e.stepId } : {}), ...(e.status ? { status: e.status } : {}), ...(e.tool?.name ? { tool: e.tool.name } : {}) });

export async function recordScenario(s: Scenario) {
  resetApprovalService();
  const engine = new RunEngine({ approvalService: new ApprovalService(), policyDecisionPoint: new PolicyDecisionPoint() });
  const run = await engine.startRun({ ...(s.prompt ? { prompt: s.prompt } : { prePlanned: s.prePlanned!() }), ctx: CTX, sync: true });
  const events = await engine.getRunEvents(run.runId, CTX, { requestedVisibility: 'admin' });
  return {
    scenario: s.id, title: s.title, request: s.request, source: 'mock data, template planner, no model', state: run.state,
    steps: run.steps.map((x) => ({ stepId: x.stepId, tool: x.tool, status: x.status })),
    events: events.map(normEvent)
  };
}

before(async () => { await ensureSemanticLoaded(); await connectTestDb(); });

for (const s of SCENARIOS) {
  test(`golden trace: ${s.id}`, async () => {
    const got = await recordScenario(s);
    const file = join(dir, `${s.id}.json`);
    if (process.env.UPDATE_TRACES === '1' || !existsSync(file)) { mkdirSync(dir, { recursive: true }); writeFileSync(file, JSON.stringify(got, null, 2) + '\n'); }
    assert.equal(got.state, 'COMPLETED', `${s.id} did not complete`);
    assert.deepEqual(got, JSON.parse(readFileSync(file, 'utf8')), `${s.id}: the ordered events changed; if intended, re-record with UPDATE_TRACES=1`);
  });
}
