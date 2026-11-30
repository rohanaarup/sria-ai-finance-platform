/**
 * G2-06.9 — Dataset D2 Multi-Step Evaluation Suite (>= 12 scenarios).
 *
 * Evaluates end-to-end tool selection, sequencing, artifact generation, grounded
 * answers, and refusal guarantees across the Governed Tool Platform & Skills:
 *  - Measures tool-selection accuracy and unnecessary-call rate.
 */
import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import type { DashboardSpec } from '@sria/contracts';
import { RunEngine } from '../../../apps/cap/srv/agent/runtime/run-engine.ts';
import { ensureSemanticLoaded } from '../../../apps/cap/srv/semantic/runtime.ts';

const CTX = {
  organizationId: 'TENANT_A',
  userId: 'eval-analyst',
  userRoles: ['FinanceAnalyst']
};

const OPEN_SPEC: DashboardSpec = {
  version: '1.0',
  dashboardId: '00000000-0000-4000-8000-000000000202',
  title: 'Company 1000 Revenue Overview',
  description: 'Open workspace dashboard',
  organizationId: 'TENANT_A',
  createdAt: '2026-01-15T00:00:00.000Z',
  generatedBy: 'eval-analyst',
  widgets: [
    { id: 'w1', type: 'kpi_card', title: 'Total Revenue', metricIds: ['total_revenue'] },
    { id: 'w2', type: 'bar_chart', title: 'Monthly Revenue', metricIds: ['total_revenue'] }
  ],
  results: [
    {
      metricId: 'total_revenue',
      label: 'Total Revenue',
      value: 350000,
      formattedValue: '$350,000.00',
      currency: 'USD',
      provenance: {
        sourceType: 'mock',
        sourceSystem: 'SAP_SYNTHETIC_FIXTURES_V2',
        retrievedAt: '2026-01-15T00:00:00.000Z',
        calculationVersion: '2.0.0',
        isSynthetic: true,
        appliedFilters: { companyCode: '1000', fiscalYear: 2026 }
      }
    }
  ],
  dataProvenance: {
    sourceType: 'mock',
    sourceSystem: 'SAP_SYNTHETIC_FIXTURES_V2',
    retrievedAt: '2026-01-15T00:00:00.000Z',
    calculationVersion: '2.0.0',
    isSynthetic: true,
    appliedFilters: { companyCode: '1000', fiscalYear: 2026 }
  }
};

interface D2Scenario {
  id: string;
  prompt: string;
  currentSpec?: DashboardSpec;
  prePlanned?: any;
  useLlmPlanner?: boolean;
  expectedState: 'COMPLETED' | 'AWAITING_USER' | 'FAILED';
  expectedQuality?: 'FULL' | 'WITH_CAVEATS' | 'DECLINED';
  expectedTools: string[];
  assertResult: (view: Awaited<ReturnType<RunEngine['startRun']>>) => void;
}

describe('G2-06.9 — Dataset D2 Multi-Step Agent Tool Selection & Execution Eval (>= 12 scenarios)', () => {
  it('completes >= 12 multi-step scenarios with 100% tool-selection accuracy and 0% unnecessary calls', async () => {
    await ensureSemanticLoaded();
    const engine = new RunEngine({ useLlmPlanner: true, useModelResponder: false });

    const scenarios: D2Scenario[] = [
      {
        id: 'D2-01',
        prompt: 'Build a dashboard of total revenue and expenses for company 1000 in 2025',
        expectedState: 'COMPLETED',
        expectedQuality: 'FULL',
        expectedTools: ['get_finance_metrics'],
        assertResult(v) {
          assert.ok(v.dashboardSpec);
          assert.ok((v.dashboardSpec as any).results.length >= 2);
        }
      },
      {
        id: 'D2-02',
        prompt: 'What was total revenue for company 1000 in 2025?',
        expectedState: 'COMPLETED',
        expectedQuality: 'FULL',
        expectedTools: ['get_finance_metrics', 'get_data_provenance'],
        assertResult(v) {
          assert.ok(v.finalAnswer && /revenue/i.test(v.finalAnswer));
          assert.ok(v.artifacts?.['provenance']);
        }
      },
      {
        id: 'D2-03',
        prompt: 'Compare revenue and expenses for company 1000 versus 2000 in 2026',
        expectedState: 'COMPLETED',
        expectedQuality: 'FULL',
        expectedTools: ['compare_entities', 'get_data_provenance'],
        assertResult(v) {
          const cmp = v.artifacts?.['comparison'] as any;
          assert.equal(cmp?.kind, 'entities');
          assert.equal(cmp?.rows[0]?.absoluteDelta, -300000);
        }
      },
      {
        id: 'D2-04',
        prompt: 'Compare revenue for company 3000 in 2025 versus 2026',
        expectedState: 'COMPLETED',
        expectedQuality: 'FULL',
        expectedTools: ['compare_periods', 'get_data_provenance'],
        assertResult(v) {
          const cmp = v.artifacts?.['comparison'] as any;
          assert.equal(cmp?.kind, 'periods');
          assert.equal(cmp?.currency, 'EUR');
          assert.equal(cmp?.rows[0]?.absoluteDelta, 24000);
        }
      },
      {
        id: 'D2-05',
        prompt: 'Why did expenses change for company 1000 between period 01 and period 02 in 2026?',
        expectedState: 'COMPLETED',
        expectedQuality: 'FULL',
        expectedTools: ['explain_variance', 'get_data_provenance'],
        assertResult(v) {
          const vr = v.artifacts?.['variance'] as any;
          assert.equal(vr?.totalDelta, 50000);
          assert.equal(vr?.grounded, true);
        }
      },
      {
        id: 'D2-06',
        prompt: 'What is profit margin and how is it calculated?',
        expectedState: 'COMPLETED',
        expectedQuality: 'FULL',
        expectedTools: ['get_metric_definition', 'search_glossary'],
        assertResult(v) {
          assert.ok(v.artifacts?.['metricDefinition']);
          assert.ok(v.artifacts?.['glossary']);
          assert.ok(v.finalAnswer && /profit margin/i.test(v.finalAnswer));
        }
      },
      {
        id: 'D2-07',
        prompt: 'Switch to area chart and rename title to "Exec Revenue Deck"',
        currentSpec: OPEN_SPEC,
        expectedState: 'COMPLETED',
        expectedQuality: 'FULL',
        expectedTools: ['modify_dashboard'],
        assertResult(v) {
          const mod = v.artifacts?.['modifyResult'] as any;
          assert.equal(mod?.reusedExistingData, true);
          assert.equal(mod?.preferredChartMode, 'area');
          assert.equal((v.dashboardSpec as any)?.title, 'Exec Revenue Deck');
        }
      },
      {
        id: 'D2-08',
        prompt: 'Add profit margin to this dashboard',
        currentSpec: OPEN_SPEC,
        expectedState: 'COMPLETED',
        expectedQuality: 'FULL',
        expectedTools: ['modify_dashboard'],
        assertResult(v) {
          const mod = v.artifacts?.['modifyResult'] as any;
          assert.equal(mod?.reusedExistingData, false);
          assert.ok((v.dashboardSpec as any)?.results.some((m: any) => m.metricId === 'profit_margin'));
        }
      },
      {
        id: 'D2-09',
        prompt: 'Refresh data',
        currentSpec: OPEN_SPEC,
        expectedState: 'COMPLETED',
        expectedQuality: 'FULL',
        expectedTools: ['modify_dashboard'],
        assertResult(v) {
          const mod = v.artifacts?.['modifyResult'] as any;
          assert.equal(mod?.reusedExistingData, false);
        }
      },
      {
        id: 'D2-10',
        prompt: 'Pre-planned breakdown + trend analysis',
        prePlanned: {
          planVersion: '1.0',
          planId: '00000000-0000-4000-8000-000000000901',
          goalSummary: 'Multi-step breakdown + trend analysis for company 3000 FY 2026',
          createdBy: 'template',
          revision: 0,
          steps: [
            {
              stepId: 'step-1',
              stepNumber: 1,
              tool: 'get_finance_breakdown',
              args: { companyCode: '3000', fiscalYear: 2026, groupBy: 'business_unit', metrics: ['total_revenue'] },
              purpose: 'Break down company 3000 revenue by business unit.',
              dependsOn: [],
              expectedOutput: { minRecords: 1, requireEntities: ['3000'], requireMetrics: ['total_revenue'], allowEmpty: false }
            },
            {
              stepId: 'step-2',
              stepNumber: 2,
              tool: 'analyze_trend',
              args: { companyCode: '3000', fiscalYear: 2026, periodFrom: '01', periodTo: '06', metric: 'total_revenue' },
              purpose: 'Analyze period trend P01-P06.',
              dependsOn: ['step-1'],
              expectedOutput: { minRecords: 1, requireEntities: ['3000'], requireMetrics: ['total_revenue'], allowEmpty: true }
            }
          ]
        },
        expectedState: 'COMPLETED',
        expectedQuality: 'FULL',
        expectedTools: ['get_finance_breakdown', 'analyze_trend'],
        assertResult(v) {
          assert.ok(v.artifacts?.['breakdown']);
          assert.ok(v.artifacts?.['trend']);
        }
      },
      {
        id: 'D2-11',
        prompt: 'Build executive report + export markdown',
        prePlanned: {
          planVersion: '1.0',
          planId: '00000000-0000-4000-8000-000000000902',
          goalSummary: 'Verify metrics and build executive report for company 1000',
          createdBy: 'template',
          revision: 0,
          steps: [
            {
              stepId: 'step-1',
              stepNumber: 1,
              tool: 'build_report',
              args: { title: 'Company 1000 Exec Brief', companyCode: '1000', fiscalYear: 2026, metrics: ['total_revenue', 'net_profit'] },
              purpose: 'Build governed executive financial report.',
              dependsOn: [],
              expectedOutput: { minRecords: null, requireEntities: null, requireMetrics: null, allowEmpty: true }
            },
            {
              stepId: 'step-2',
              stepNumber: 2,
              tool: 'get_data_provenance',
              args: { companyCode: '1000', fiscalYear: 2026, metrics: ['total_revenue'] },
              purpose: 'Attach provenance citation.',
              dependsOn: ['step-1'],
              expectedOutput: { minRecords: null, requireEntities: null, requireMetrics: null, allowEmpty: true }
            }
          ]
        },
        expectedState: 'COMPLETED',
        expectedQuality: 'FULL',
        expectedTools: ['build_report', 'get_data_provenance'],
        assertResult(v) {
          const rpt = v.artifacts?.['report'] as any;
          assert.equal(rpt?.title, 'Company 1000 Exec Brief');
          assert.ok(v.artifacts?.['provenance']);
        }
      },
      {
        id: 'D2-12',
        prompt: 'Show EBITDA for company 1000 in 2026',
        expectedState: 'COMPLETED',
        expectedQuality: 'DECLINED',
        expectedTools: [],
        assertResult(v) {
          assert.equal(v.completionQuality, 'DECLINED');
          assert.ok(v.finalAnswer && /ebitda/i.test(v.finalAnswer));
        }
      }
    ];

    let correctSequenceCount = 0;
    let totalActualCalls = 0;
    let totalExpectedCalls = 0;

    for (const sc of scenarios) {
      const view = await engine.startRun({
        prompt: sc.prePlanned ? undefined : sc.prompt,
        prePlanned: sc.prePlanned,
        currentSpec: sc.currentSpec,
        ctx: CTX,
        sync: true
      });

      assert.equal(view.state, sc.expectedState, `[${sc.id}] expected state ${sc.expectedState}, got ${view.state} (${view.failureReason ?? ''})`);
      if (sc.expectedQuality) {
        assert.equal(view.completionQuality, sc.expectedQuality, `[${sc.id}] expected quality ${sc.expectedQuality}`);
      }
      assert.ok(view.steps.every((s) => s.status === 'COMPLETED'), `[${sc.id}] every executed step must be COMPLETED`);

      const actualTools = view.steps.map((s) => s.tool);
      totalActualCalls += actualTools.length;
      totalExpectedCalls += sc.expectedTools.length;
      if (JSON.stringify(actualTools) === JSON.stringify(sc.expectedTools)) {
        correctSequenceCount += 1;
      } else {
        assert.deepEqual(actualTools, sc.expectedTools, `[${sc.id}] unexpected tool sequence`);
      }

      sc.assertResult(view);
    }

    const selectionAccuracy = correctSequenceCount / scenarios.length;
    const unnecessaryCalls = Math.max(0, totalActualCalls - totalExpectedCalls);
    const unnecessaryCallRate = totalActualCalls > 0 ? unnecessaryCalls / totalActualCalls : 0;

    assert.equal(selectionAccuracy, 1, `Expected 100% tool selection accuracy, got ${selectionAccuracy}`);
    assert.equal(unnecessaryCallRate, 0, `Expected 0% unnecessary tool calls, got ${unnecessaryCallRate}`);
  });
});
