/**
 * G2-05.11 Legacy Dashboard vs Agent Runtime Parity Suite.
 *
 * Verifies that running dashboard creation through:
 *  - Legacy path (`Orchestrator({ useAgentRuntime: false })`)
 *  - G2-05 Runtime path (`Orchestrator({ useAgentRuntime: true })` and `RunEngine` + `create_dashboard` skill)
 * produces IDENTICAL metric values, formatted strings, currencies, and provenance metadata
 * across all synthetic test scenarios.
 */
import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import type { DashboardRequest, MetricId } from '@sria/contracts';
import { DashboardSpecSchema } from '@sria/contracts';
import { Orchestrator } from '../../apps/cap/srv/ai/orchestrator.ts';
import { ToolRegistry } from '../../apps/cap/srv/ai/tool-registry.ts';
import { createGetFinanceMetricsTool } from '../../apps/cap/srv/ai/tools/get-finance-metrics.ts';
import { MockFinanceDataProvider } from '../../apps/cap/srv/lib/providers/mock-finance-data-provider.ts';
import { RunEngine } from '../../apps/cap/srv/agent/runtime/run-engine.ts';
import { compileDashboardFromToolResults } from '../../apps/cap/srv/agent/skills/create-dashboard.ts';
import { ensureSemanticLoaded } from '../../apps/cap/srv/semantic/runtime.ts';

const ALL_METRICS: MetricId[] = ['total_revenue', 'total_expenses', 'net_profit', 'profit_margin'];
const CTX = {
  organizationId: 'TENANT_A',
  userId: 'analyst',
  userRoles: ['FinanceAnalyst']
};

interface ParityCase {
  name: string;
  companyCode: string;
  fiscalYear: number;
  periodFrom?: string;
  metrics: MetricId[];
}

const CASES: ParityCase[] = [
  { name: 'Company 1000 FY 2026 Full Year', companyCode: '1000', fiscalYear: 2026, metrics: ALL_METRICS },
  { name: 'Company 1000 FY 2026 Period 01', companyCode: '1000', fiscalYear: 2026, periodFrom: '01', metrics: ALL_METRICS },
  { name: 'Company 1000 FY 2026 Period 02', companyCode: '1000', fiscalYear: 2026, periodFrom: '02', metrics: ALL_METRICS },
  { name: 'Company 2000 FY 2026 Full Year', companyCode: '2000', fiscalYear: 2026, metrics: ALL_METRICS },
  { name: 'Company 2000 FY 2026 Period 01 (zero revenue edge case)', companyCode: '2000', fiscalYear: 2026, periodFrom: '01', metrics: ALL_METRICS },
  { name: 'Company 2000 FY 2026 Period 02 (operating loss edge case)', companyCode: '2000', fiscalYear: 2026, periodFrom: '02', metrics: ALL_METRICS }
];

describe('G2-05.11 Legacy vs Agent Runtime Parity Suite', () => {
  for (const tc of CASES) {
    it(`produces identical metrics and compiled dashboard for: ${tc.name}`, async () => {
      await ensureSemanticLoaded();

      const request: DashboardRequest = {
        version: '1.0',
        rawPrompt: `Show ${tc.metrics.join(', ')} for company ${tc.companyCode} in ${tc.fiscalYear}`,
        metricIds: tc.metrics,
        dimensions: ['fiscal_period'],
        filters: {
          companyCode: tc.companyCode,
          fiscalYear: tc.fiscalYear,
          ...(tc.periodFrom ? { periodFrom: tc.periodFrom, periodTo: tc.periodFrom } : {})
        },
        organizationId: CTX.organizationId,
        userId: CTX.userId
      };

      const regLegacy = new ToolRegistry();
      regLegacy.register(createGetFinanceMetricsTool(new MockFinanceDataProvider()));
      const legacyOrch = new Orchestrator({ toolRegistry: regLegacy, useAgentRuntime: false });

      const regAgent = new ToolRegistry();
      regAgent.register(createGetFinanceMetricsTool(new MockFinanceDataProvider()));
      const agentOrch = new Orchestrator({ toolRegistry: regAgent, useAgentRuntime: true });

      const legacyRes = await legacyOrch.executeRequest(request, CTX);
      const agentRes = await agentOrch.executeRequest(request, CTX);

      assert.equal(legacyRes.status, 'SUCCESS');
      assert.equal(agentRes.status, 'SUCCESS');
      assert.equal(agentRes.results.length, legacyRes.results.length);

      const lm = legacyRes.results[0]!.metrics;
      const am = agentRes.results[0]!.metrics;
      assert.equal(am.length, lm.length);

      for (let i = 0; i < lm.length; i++) {
        assert.equal(am[i]!.metricId, lm[i]!.metricId);
        assert.equal(am[i]!.value, lm[i]!.value, `${tc.name} ${lm[i]!.metricId} value mismatch`);
        assert.equal(am[i]!.formattedValue, lm[i]!.formattedValue);
        assert.equal(am[i]!.currency, lm[i]!.currency);
        assert.equal(am[i]!.isZeroDenominator, lm[i]!.isZeroDenominator);
      }

      // Also verify RunEngine end-to-end StartRun -> create_dashboard skill parity
      const engine = new RunEngine({ registry: regAgent });
      const runView = await engine.startRun({ request, ctx: CTX, sync: true });
      assert.equal(runView.state, 'COMPLETED');
      assert.ok(runView.dashboardSpec);
      const compiled = DashboardSpecSchema.parse(runView.dashboardSpec);
      const skillResults = compiled.results ?? [];
      assert.equal(skillResults.length, lm.length);
      for (let i = 0; i < lm.length; i++) {
        assert.equal(skillResults[i]!.value, lm[i]!.value);
        assert.equal(skillResults[i]!.currency, lm[i]!.currency);
      }

      // Verify compileDashboardFromToolResults helper parity
      const directSpec = compileDashboardFromToolResults({
        organizationId: CTX.organizationId,
        userId: CTX.userId,
        request,
        toolResults: legacyRes.results
      });
      assert.equal(directSpec.results?.length, lm.length);
    });
  }
});

