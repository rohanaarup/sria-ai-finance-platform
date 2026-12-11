/**
 * Governed Tool Catalog Factory (G2-06, §11).
 *
 * Registers the complete P0, P1, and P2 backend tool families into ToolRegistry v2:
 *  - Finance:   get_finance_metrics (P0), get_finance_breakdown (P1)
 *  - Analytic:  compare_entities (P1), compare_periods (P1), explain_variance (P1),
 *               analyze_trend (P1), detect_anomalies (P2)
 *  - Dashboard: create_dashboard (P0), modify_dashboard (P1), save_dashboard (P1),
 *               reopen_dashboard (P1), refresh_dashboard (P1)
 *  - Platform:  get_metric_definition (P0), search_glossary (P0), get_data_provenance (P0),
 *               get_run_status (P1), build_report (P2), export_report (P2),
 *               list_data_sources (P1), open_bi_report (P1)            [G2-14]
 *  - Analytic (G2-14): get_variance_vs_plan (P1)
 *
 * Outward-facing tools such as `share_dashboard` remain intentionally UNREGISTERED
 * until G2-08 implements approval workflows.
 */
import { ToolRegistry, type ToolAuditSink } from '../../ai/tool-registry.ts';
import type { DataSourceOverride } from '../../dataproduct/financial-performance.ts';
import type { EnvironmentTier } from '../../lib/config/app-config.ts';
import type { MetricGate } from '../../semantic/gate.ts';
import { DashboardRepository } from '../../lib/repositories/dashboard-repository.ts';

import { createGetFinanceMetricsTool } from './finance/get-finance-metrics.ts';
import { createGetFinanceBreakdownTool } from './finance/get-finance-breakdown.ts';
import { createCompareEntitiesTool } from './analytic/compare-entities.ts';
import { createComparePeriodsTool } from './analytic/compare-periods.ts';
import { createExplainVarianceTool } from './analytic/explain-variance.ts';
import { createAnalyzeTrendTool } from './analytic/analyze-trend.ts';
import { createDetectAnomaliesTool } from './analytic/detect-anomalies.ts';
import { createDashboardTool } from './dashboard/create-dashboard-tool.ts';
import { createModifyDashboardTool } from './dashboard/modify-dashboard.ts';
import { createSaveDashboardTool } from './dashboard/save-dashboard.ts';
import { createReopenDashboardTool } from './dashboard/reopen-dashboard.ts';
import { createRefreshDashboardTool } from './dashboard/refresh-dashboard.ts';
import { createShareDashboardTool } from './dashboard/share-dashboard.ts';
import { createDeleteDashboardTool } from './dashboard/delete-dashboard.ts';
import { createGetMetricDefinitionTool } from './platform/get-metric-definition.ts';
import { createSearchGlossaryTool } from './platform/search-glossary.ts';
import { createGetDataProvenanceTool } from './platform/get-data-provenance.ts';
import { createGetRunStatusTool } from './platform/get-run-status.ts';
import { createListDataSourcesTool } from './platform/list-data-sources.ts';
import { createOpenBiReportTool } from './platform/open-bi-report.ts';
import { createGetVarianceVsPlanTool } from './analytic/get-variance-vs-plan.ts';
import { createBuildReportTool } from './platform/build-report.ts';
import { createExportReportTool } from './platform/export-report.ts';
import { createCapabilityTools } from './capabilities/index.ts';
import type { CapabilityRuntime } from '../capabilities/runtime.ts';

export interface GovernedRegistryOptions {
  source?: DataSourceOverride;
  gate?: { tier?: EnvironmentTier; registry?: MetricGate };
  dashboardRepo?: DashboardRepository;
  auditSink?: ToolAuditSink;
  /** G2-17: register the six capability tools (off by default; each is still denied until its class is switched on per tenant) */
  capabilities?: CapabilityRuntime;
}

export function createGovernedToolRegistry(opts: GovernedRegistryOptions = {}): ToolRegistry {
  const registry = new ToolRegistry({ auditSink: opts.auditSink });
  const repo = opts.dashboardRepo ?? new DashboardRepository();
  const gateOpts = opts.gate;
  const tierOpt = opts.gate?.tier ? { tier: opts.gate.tier } : undefined;

  // Finance (P0, P1)
  registry.register(createGetFinanceMetricsTool(opts.source, gateOpts));
  registry.register(createGetFinanceBreakdownTool(opts.source, gateOpts));

  // Analytic (P1, P2)
  registry.register(createCompareEntitiesTool(opts.source, gateOpts));
  registry.register(createComparePeriodsTool(opts.source, gateOpts));
  registry.register(createExplainVarianceTool(opts.source, gateOpts));
  registry.register(createAnalyzeTrendTool(opts.source, gateOpts));
  registry.register(createDetectAnomaliesTool(opts.source, gateOpts));
  registry.register(createGetVarianceVsPlanTool(opts.source, gateOpts)); // G2-14

  // Dashboard (P0, P1 — share_dashboard & delete_dashboard gated behind G2-08 policy approvals)
  registry.register(createDashboardTool(opts.source));
  registry.register(createModifyDashboardTool(opts.source));
  registry.register(createSaveDashboardTool(repo));
  registry.register(createReopenDashboardTool(repo));
  registry.register(createRefreshDashboardTool(opts.source, repo));
  registry.register(createShareDashboardTool(repo));
  registry.register(createDeleteDashboardTool(repo));

  // Platform (P0, P1, P2)
  registry.register(createGetMetricDefinitionTool(tierOpt));
  registry.register(createSearchGlossaryTool());
  registry.register(createGetDataProvenanceTool(opts.source, tierOpt));
  registry.register(createGetRunStatusTool());
  registry.register(createBuildReportTool(opts.source, tierOpt));
  registry.register(createExportReportTool());
  registry.register(createListDataSourcesTool(tierOpt)); // G2-14
  registry.register(createOpenBiReportTool()); // G2-14

  // G2-17 capability tools (policy classes default to DENY)
  if (opts.capabilities) for (const t of createCapabilityTools(opts.capabilities)) registry.register(t);

  return registry;
}

export {
  createGetFinanceMetricsTool,
  createGetFinanceBreakdownTool,
  createCompareEntitiesTool,
  createComparePeriodsTool,
  createExplainVarianceTool,
  createAnalyzeTrendTool,
  createDetectAnomaliesTool,
  createDashboardTool,
  createModifyDashboardTool,
  createSaveDashboardTool,
  createReopenDashboardTool,
  createRefreshDashboardTool,
  createShareDashboardTool,
  createDeleteDashboardTool,
  createGetMetricDefinitionTool,
  createSearchGlossaryTool,
  createGetDataProvenanceTool,
  createGetRunStatusTool,
  createBuildReportTool,
  createExportReportTool,
  createListDataSourcesTool,
  createOpenBiReportTool,
  createGetVarianceVsPlanTool
};

