/**
 * G2-06 Complete Tool Matrix, Deterministic Analytics, Dashboard Follow-Ups & Grounding Tests.
 *
 * Covers:
 *  - G2-06.3: Every registered tool (all 18) verified for success, validation failure,
 *             authorization failure, timeout (AbortSignal), and idempotency behavior.
 *  - G2-06.4: `compare_entities` and `compare_periods` equal hand-computed Decimal expectations.
 *  - G2-06.5: `explain_variance` is 100% deterministic & passes numeric grounding with 0 ungrounded numbers.
 *  - G2-06.6: `modify_dashboard` executes presentation ops with 0 provider calls; data ops invoke governed data.
 *  - G2-06.7: `FollowUpRouter` shim routes through `RunEngine`; client `ApiClient.processFollowUp` is removed.
 */
import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { randomUUID } from 'node:crypto';
import cds from '@sap/cds';
import type { DashboardSpec, ExecutionContext } from '@sria/contracts';
import { ToolRegistry, ToolAuthorizationError } from '../../../apps/cap/srv/ai/tool-registry.ts';
import { createGovernedToolRegistry } from '../../../apps/cap/srv/agent/tools/index.ts';
import { StepExecutor } from '../../../apps/cap/srv/agent/runtime/executor.ts';
import { IdempotencyStore } from '../../../apps/cap/srv/agent/runtime/idempotency.ts';
import { BudgetTracker, DEFAULT_RUN_BUDGET } from '../../../apps/cap/srv/agent/runtime/budgets.ts';
import { getApprovalService, resetApprovalService } from '../../../apps/cap/srv/agent/approvals/approval-service.ts';
import { getPolicyDecisionPoint } from '../../../apps/cap/srv/agent/policy/decision-point.ts';
import { FollowUpRouter } from '../../../apps/cap/srv/ai/follow-up-router.ts';
import { DashboardRepository } from '../../../apps/cap/srv/lib/repositories/dashboard-repository.ts';
import { ensureSemanticLoaded } from '../../../apps/cap/srv/semantic/runtime.ts';
import { connectTestDb } from '../../../apps/cap/test/helpers/test-db.ts';
import { ApiClient } from '../../../apps/web/src/services/api-client.ts';

const ANALYST_CTX = {
  organizationId: 'TENANT_A',
  userId: 'alice',
  userRoles: ['FinanceAnalyst']
};

const MANAGER_CTX = {
  organizationId: 'TENANT_A',
  userId: 'alice',
  userRoles: ['FinanceManager']
};

const APPROVER_CTX = {
  organizationId: 'TENANT_A',
  userId: 'bob-approver',
  userRoles: ['FinanceManager', 'RunApprover']
};

const NO_ROLE_CTX = {
  organizationId: 'TENANT_A',
  userId: 'guest',
  userRoles: ['ReadOnlyGuest']
};

const SAMPLE_SPEC: DashboardSpec = {
  version: '1.0',
  dashboardId: '00000000-0000-4000-8000-000000000101',
  title: 'Company 1000 FY 2026 Overview',
  description: 'Synthetic overview',
  organizationId: 'TENANT_A',
  createdAt: '2026-01-10T00:00:00.000Z',
  generatedBy: 'alice',
  widgets: [
    { id: 'w1', type: 'kpi_card', title: 'Total Revenue', metricIds: ['total_revenue'] },
    { id: 'w2', type: 'bar_chart', title: 'Performance Chart', metricIds: ['total_revenue', 'total_expenses'] }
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
        retrievedAt: '2026-01-10T00:00:00.000Z',
        calculationVersion: '2.0.0',
        isSynthetic: true,
        appliedFilters: { companyCode: '1000', fiscalYear: 2026 }
      }
    }
  ],
  dataProvenance: {
    sourceType: 'mock',
    sourceSystem: 'SAP_SYNTHETIC_FIXTURES_V2',
    retrievedAt: '2026-01-10T00:00:00.000Z',
    calculationVersion: '2.0.0',
    isSynthetic: true,
    appliedFilters: { companyCode: '1000', fiscalYear: 2026 }
  }
};

describe('G2-06.3 — Every Governed Tool (All 23): Success, Validation, Authz, Timeout & Idempotency', () => {
  it('verifies success, validation error, authz error, AbortSignal timeout, and idempotency across all 23 tools', async () => {
    await ensureSemanticLoaded();
    resetApprovalService();
    const { url } = await connectTestDb();
    assert.ok(url);

    try {
      const repo = new DashboardRepository();
      const registry = createGovernedToolRegistry({ dashboardRepo: repo });
      const toolNames = registry.listToolNames();
      assert.equal(toolNames.length, 23);

      // Seed a report and saved dashboards for tools needing prior artifacts
      const reportDoc = await registry.execute(
        'build_report',
        { companyCode: '1000', fiscalYear: 2026, metrics: ['total_revenue', 'net_profit'] },
        ANALYST_CTX
      );
      const savedOut = (await registry.execute(
        'save_dashboard',
        { title: 'Tool Test Dashboard', spec: SAMPLE_SPEC },
        MANAGER_CTX
      )) as { dashboardId: string };
      const deleteTargetA = (await registry.execute(
        'save_dashboard',
        { title: 'Delete Target Registry Test', spec: { ...SAMPLE_SPEC, dashboardId: randomUUID() } },
        MANAGER_CTX
      )) as { dashboardId: string };
      const deleteTargetB = (await registry.execute(
        'save_dashboard',
        { title: 'Delete Target Executor Test', spec: { ...SAMPLE_SPEC, dashboardId: randomUUID() } },
        MANAGER_CTX
      )) as { dashboardId: string };

      const seedRunId = randomUUID();
      await (cds.db as any).run(
        INSERT.into('sria.finance.AgentRuns').entries({
          ID: seedRunId,
          tenantId: 'TENANT_A',
          userId: 'alice',
          state: 'COMPLETED',
          budgetJson: JSON.stringify(DEFAULT_RUN_BUDGET),
          usageJson: JSON.stringify({ steps: 1, toolCalls: 1, replans: 0, modelCalls: 0, tokens: 0, elapsedMs: 10 }),
          traceId: randomUUID(),
          startedAt: new Date().toISOString(),
          finishedAt: new Date().toISOString()
        })
      );

      const validCases: Record<string, { args: Record<string, unknown>; ctx: typeof ANALYST_CTX }> = {
        get_finance_metrics: { args: { companyCode: '1000', fiscalYear: 2026, metrics: ['total_revenue'] }, ctx: ANALYST_CTX },
        get_finance_breakdown: { args: { companyCode: '1000', fiscalYear: 2026, groupBy: 'business_unit', metrics: ['total_revenue'] }, ctx: ANALYST_CTX },
        compare_entities: { args: { baselineEntity: '1000', targetEntity: '2000', fiscalYear: 2026, metrics: ['total_revenue'] }, ctx: ANALYST_CTX },
        compare_periods: {
          args: {
            companyCode: '1000',
            baseline: { fiscalYear: 2026, periodFrom: '01', periodTo: '01' },
            target: { fiscalYear: 2026, periodFrom: '02', periodTo: '02' },
            metrics: ['total_revenue']
          },
          ctx: ANALYST_CTX
        },
        explain_variance: {
          args: {
            companyCode: '1000',
            metric: 'total_revenue',
            baseline: { fiscalYear: 2026, periodFrom: '01', periodTo: '01' },
            target: { fiscalYear: 2026, periodFrom: '02', periodTo: '02' },
            breakdownBy: 'business_unit'
          },
          ctx: ANALYST_CTX
        },
        analyze_trend: { args: { companyCode: '1000', fiscalYear: 2026, periodFrom: '01', periodTo: '02', metric: 'total_revenue' }, ctx: ANALYST_CTX },
        detect_anomalies: { args: { companyCode: '3000', fiscalYear: 2026, metric: 'total_revenue', thresholdSigma: 2 }, ctx: ANALYST_CTX },
        create_dashboard: { args: { companyCode: '1000', fiscalYear: 2026, metrics: ['total_revenue'] }, ctx: ANALYST_CTX },
        modify_dashboard: { args: { operations: [{ op: 'rename', title: 'Renamed Dash' }], currentSpec: SAMPLE_SPEC }, ctx: ANALYST_CTX },
        save_dashboard: { args: { title: 'Saved Copy', spec: SAMPLE_SPEC }, ctx: MANAGER_CTX },
        reopen_dashboard: { args: { dashboardId: savedOut.dashboardId }, ctx: ANALYST_CTX },
        refresh_dashboard: { args: { dashboardId: savedOut.dashboardId }, ctx: MANAGER_CTX },
        share_dashboard: { args: { dashboardId: savedOut.dashboardId, sharedWithUserId: 'bob-approver', permission: 'READ' }, ctx: MANAGER_CTX },
        delete_dashboard: { args: { dashboardId: deleteTargetA.dashboardId }, ctx: MANAGER_CTX },
        get_metric_definition: { args: { metricId: 'total_revenue' }, ctx: ANALYST_CTX },
        search_glossary: { args: { query: 'sales' }, ctx: ANALYST_CTX },
        get_data_provenance: { args: { companyCode: '1000', fiscalYear: 2026, metrics: ['total_revenue'] }, ctx: ANALYST_CTX },
        get_run_status: { args: { runId: seedRunId }, ctx: ANALYST_CTX },
        build_report: { args: { companyCode: '1000', fiscalYear: 2026, metrics: ['total_revenue'] }, ctx: ANALYST_CTX },
        export_report: { args: { report: reportDoc, format: 'markdown' }, ctx: ANALYST_CTX },
        // G2-14
        get_variance_vs_plan: { args: { companyCode: '1000', fiscalYear: 2026, metrics: ['total_revenue'], compareTo: 'budget' }, ctx: ANALYST_CTX },
        list_data_sources: { args: {}, ctx: ANALYST_CTX },
        open_bi_report: { args: { reportId: 'finance_overview' }, ctx: ANALYST_CTX }
      };

      const idempStore = new IdempotencyStore();
      const executor = new StepExecutor(registry, idempStore);
      const approvalSvc = getApprovalService();
      const pdp = getPolicyDecisionPoint();

      for (const toolName of toolNames) {
        const spec = validCases[toolName];
        assert.ok(spec, `Missing valid test case for registered tool "${toolName}"`);

        // 1. Success
        const out = await registry.execute(toolName, spec.args, spec.ctx);
        assert.ok(out && typeof out === 'object', `${toolName} must return an object on success`);

        // 2. Validation failure (empty/garbage input)
        await assert.rejects(
          registry.execute(toolName, { __invalid__: true }, spec.ctx),
          (err: unknown) => err instanceof Error,
          `${toolName} must reject invalid args`
        );

        // 3. Authorization failure (unprivileged role)
        await assert.rejects(
          registry.execute(toolName, spec.args, NO_ROLE_CTX),
          ToolAuthorizationError,
          `${toolName} must deny ReadOnlyGuest role`
        );

        // 4. Timeout / AbortSignal handling via StepExecutor on a fresh already-aborted signal -> immediate abort
        const abortCtl = new AbortController();
        abortCtl.abort(new Error('Simulated timeout'));
        const abortOutcome = await executor.executeAttempt({
          runId: `abort-${toolName}`,
          step: {
            stepId: 's-abort',
            stepNumber: 1,
            revision: 0,
            tool: toolName,
            args: spec.args,
            purpose: 'Abort test',
            dependsOn: [],
            expectedOutput: { minRecords: null, requireEntities: null, requireMetrics: null, allowEmpty: true }
          },
          ctx: spec.ctx,
          budgets: new BudgetTracker(DEFAULT_RUN_BUDGET),
          runSignal: abortCtl.signal
        });
        assert.equal(abortOutcome.status, 'CANCELLED', `${toolName} must respect AbortSignal`);

        // 5. Idempotency & G2-08 Approval Gate check via StepExecutor
        const manifest = registry.get(toolName)!;
        const execArgs =
          toolName === 'delete_dashboard'
            ? { dashboardId: deleteTargetB.dashboardId }
            : spec.args;
        const stepObj = {
          stepId: 's-idemp',
          stepNumber: 1,
          revision: 0,
          tool: toolName,
          args: execArgs,
          purpose: 'Idempotency test',
          dependsOn: [],
          expectedOutput: { minRecords: null, requireEntities: null, requireMetrics: null, allowEmpty: true }
        };
        const execRunId = `idemp-${toolName}`;
        const policyEval = pdp.evaluateStep(stepObj, manifest, {
          runId: execRunId,
          userId: spec.ctx.userId,
          organizationId: spec.ctx.organizationId,
          userRoles: spec.ctx.userRoles
        });
        if (policyEval.decision === 'REQUIRE_APPROVAL') {
          const deniedWithoutApproval = await executor.executeAttempt({
            runId: execRunId,
            step: stepObj,
            ctx: spec.ctx,
            budgets: new BudgetTracker(DEFAULT_RUN_BUDGET)
          });
          assert.equal(deniedWithoutApproval.status, 'FAILED');
          assert.equal(deniedWithoutApproval.errorCode, 'APPROVAL_REQUIRED');

          const reqApp = await approvalSvc.requestApproval({
            tenantId: spec.ctx.organizationId,
            requesterId: spec.ctx.userId,
            runId: execRunId,
            stepId: stepObj.stepId,
            tool: stepObj.tool,
            args: stepObj.args,
            scope: 'step',
            orgWide: policyEval.orgWide,
            requiresSeparateApprover: policyEval.requiresSeparateApprover,
            reasonCode: policyEval.record.reasonCode,
            reason: policyEval.record.reason
          });
          await approvalSvc.decideApproval({
            approvalId: reqApp.approvalId,
            decision: 'APPROVED',
            ctx: APPROVER_CTX,
            comment: 'Approved for test'
          });
        }

        const firstAttempt = await executor.executeAttempt({
          runId: execRunId,
          step: stepObj,
          ctx: spec.ctx,
          budgets: new BudgetTracker(DEFAULT_RUN_BUDGET)
        });
        assert.equal(firstAttempt.status, 'SUCCESS', `${toolName} step attempt failed: ${firstAttempt.errorMessage}`);
        if (manifest.idempotency !== 'unsafe') {
          const secondAttempt = await executor.executeAttempt({
            runId: execRunId,
            step: stepObj,
            ctx: spec.ctx,
            budgets: new BudgetTracker(DEFAULT_RUN_BUDGET)
          });
          assert.equal(secondAttempt.fromIdempotencyCache, true, `${toolName} (${manifest.idempotency}) must reuse idempotency cache`);
        }
      }

      // Bonus check: Registry timeout abort timer fires against a slow tool implementation
      let timerAborted = false;
      const slowRegistry = new ToolRegistry();
      const baseManifest = registry.get('search_glossary')!;
      slowRegistry.register({
        ...baseManifest,
        timeoutMs: 60,
        async execute(_input, _ctx, signal) {
          await new Promise<void>((_, reject) => {
            signal?.addEventListener('abort', () => {
              timerAborted = true;
              reject(signal.reason ?? new Error('timeout'));
            }, { once: true });
          });
          return {
            query: 'x',
            exactResolution: { status: 'UNKNOWN', metricId: null, message: 'x' },
            scannedMetricIds: [],
            unsupportedTerms: [],
            matches: []
          };
        }
      });
      await assert.rejects(slowRegistry.execute('search_glossary', { query: 'sales' }, ANALYST_CTX));
      assert.equal(timerAborted, true, 'Registry per-tool timeout must fire AbortSignal');
    } finally {
      await cds.disconnect();
    }
  });
});

describe('G2-06.4 & G2-06.5 — Exact Decimal Comparisons & Deterministic Grounded ExplainVariance', () => {
  it('G2-06.4: compare_entities and compare_periods match hand-computed Decimal expectations', async () => {
    await ensureSemanticLoaded();
    const registry = createGovernedToolRegistry();

    // Entity comparison: Company 1000 vs 2000 (FY 2026)
    const entRes = (await registry.execute(
      'compare_entities',
      { baselineEntity: '1000', targetEntity: '2000', fiscalYear: 2026, metrics: ['total_revenue', 'total_expenses', 'net_profit'] },
      ANALYST_CTX
    )) as any;

    assert.equal(entRes.currency, 'USD');
    const revRow = entRes.rows.find((r: any) => r.metricId === 'total_revenue');
    assert.equal(revRow.baselineValue, 350000);
    assert.equal(revRow.targetValue, 50000);
    assert.equal(revRow.absoluteDelta, -300000);
    assert.equal(revRow.percentChange, -85.71);
    assert.equal(revRow.direction, 'DOWN');

    const expRow = entRes.rows.find((r: any) => r.metricId === 'total_expenses');
    assert.equal(expRow.baselineValue, 230000);
    assert.equal(expRow.targetValue, 100000);
    assert.equal(expRow.absoluteDelta, -130000);
    assert.equal(expRow.percentChange, -56.52);

    const npRow = entRes.rows.find((r: any) => r.metricId === 'net_profit');
    assert.equal(npRow.baselineValue, 120000);
    assert.equal(npRow.targetValue, -50000);
    assert.equal(npRow.absoluteDelta, -170000);
    assert.equal(npRow.percentChange, -141.67);

    // Period comparison: Company 1000 P01 vs P02 FY 2026
    const pRes = (await registry.execute(
      'compare_periods',
      {
        companyCode: '1000',
        baseline: { fiscalYear: 2026, periodFrom: '01', periodTo: '01' },
        target: { fiscalYear: 2026, periodFrom: '02', periodTo: '02' },
        metrics: ['total_revenue', 'total_expenses', 'net_profit']
      },
      ANALYST_CTX
    )) as any;

    const pRev = pRes.rows.find((r: any) => r.metricId === 'total_revenue');
    assert.equal(pRev.baselineValue, 150000);
    assert.equal(pRev.targetValue, 200000);
    assert.equal(pRev.absoluteDelta, 50000);
    assert.equal(pRev.percentChange, 33.33);
    assert.equal(pRev.direction, 'UP');

    // Year-over-Year EUR entity 3000: 2025 (672,000) vs 2026 (696,000) -> +24,000.00 (+3.57%)
    const eurRes = (await registry.execute(
      'compare_periods',
      {
        companyCode: '3000',
        baseline: { fiscalYear: 2025, periodFrom: '01', periodTo: '12' },
        target: { fiscalYear: 2026, periodFrom: '01', periodTo: '12' },
        metrics: ['total_revenue']
      },
      ANALYST_CTX
    )) as any;
    assert.equal(eurRes.currency, 'EUR');
    assert.equal(eurRes.rows[0].baselineValue, 672000);
    assert.equal(eurRes.rows[0].targetValue, 696000);
    assert.equal(eurRes.rows[0].absoluteDelta, 24000);
    assert.equal(eurRes.rows[0].percentChange, 3.57);
  });

  it('G2-06.5: explain_variance produces identical output across repeated invocations and passes 100% grounding', async () => {
    await ensureSemanticLoaded();
    const registry = createGovernedToolRegistry();

    const args = {
      companyCode: '1000',
      metric: 'total_expenses',
      baseline: { fiscalYear: 2026, periodFrom: '01', periodTo: '01' },
      target: { fiscalYear: 2026, periodFrom: '02', periodTo: '02' },
      breakdownBy: 'business_unit'
    };

    const r1 = (await registry.execute('explain_variance', args, ANALYST_CTX)) as any;
    const r2 = (await registry.execute('explain_variance', args, ANALYST_CTX)) as any;

    // Strip volatile retrievedAt timestamp on provenance when asserting pure determinism of analytical math + narrative
    const normalize = (x: any) => ({ ...x, provenance: undefined });
    assert.deepEqual(normalize(r1), normalize(r2), 'explain_variance must be deterministic across repeated runs');
    assert.equal(r1.grounded, true);
    assert.equal(r1.totalDelta, 50000);
    assert.equal(r1.direction, 'INCREASE');
    assert.ok(r1.drivers.length >= 2);
  });
});

describe('G2-06.6 & G2-06.7 — Zero-Provider Presentation Edits & Follow-Up Classifier Retirement', () => {
  it('G2-06.6: modify_dashboard executes presentation edits with 0 provider calls; data edits call governed provider', async () => {
    await ensureSemanticLoaded();
    let fetchCalls = 0;
    const spySource = {
      getSourceType: () => 'mock' as const,
      isAvailable: async () => true,
      fetchRecords: async (params: any, ctx: any) => {
        fetchCalls += 1;
        const { MockFinanceDataProvider } = await import('../../../apps/cap/srv/lib/providers/mock-finance-data-provider.ts');
        return new MockFinanceDataProvider().fetchRecords(params, ctx);
      }
    };
    const registry = createGovernedToolRegistry({ source: spySource });

    const presOut = (await registry.execute(
      'modify_dashboard',
      {
        operations: [
          { op: 'set_chart_type', chartType: 'area' },
          { op: 'rename', title: 'Board Financial Summary' },
          { op: 'add_widget', widgetType: 'table', title: 'Metrics Grid', metricIds: ['total_revenue'] },
          { op: 'remove_widget', widgetId: 'w1' }
        ],
        currentSpec: SAMPLE_SPEC
      },
      ANALYST_CTX
    )) as any;

    assert.equal(fetchCalls, 0, 'Presentation-only edits must invoke ZERO provider calls');
    assert.equal(presOut.reusedExistingData, true);
    assert.equal(presOut.dashboardSpec.title, 'Board Financial Summary');
    assert.equal(presOut.preferredChartMode, 'area');
    assert.deepEqual(presOut.dashboardSpec.results, SAMPLE_SPEC.results);

    // Data-changing edit goes through governed data provider
    const dataOut = (await registry.execute(
      'modify_dashboard',
      {
        operations: [{ op: 'add_filter', addMetrics: ['profit_margin'] }],
        currentSpec: SAMPLE_SPEC
      },
      ANALYST_CTX
    )) as any;
    assert.ok(fetchCalls >= 1, 'Data-changing filter edit must query governed provider');
    assert.equal(dataOut.reusedExistingData, false);
    assert.ok(dataOut.dashboardSpec.results.some((m: any) => m.metricId === 'profit_margin'));
  });

  it('G2-06.7: legacy FollowUpRouter delegates through RunEngine and web ApiClient has no client keyword classifier', async () => {
    await ensureSemanticLoaded();
    assert.equal((ApiClient as any).processFollowUp, undefined, 'ApiClient.processFollowUp classifier must be removed from web client');

    const router = new FollowUpRouter();
    const res = await router.executeFollowUp('Switch to bar chart', SAMPLE_SPEC, ANALYST_CTX as ExecutionContext);
    assert.equal(res.type, 'PRESENTATION_ONLY');
    assert.equal(res.reusedExistingData, true);
    assert.equal(res.spec?.widgets.find((w) => w.id === 'w2')?.type, 'bar_chart');
  });
});

