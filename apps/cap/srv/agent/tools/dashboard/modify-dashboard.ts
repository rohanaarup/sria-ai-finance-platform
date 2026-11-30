/**
 * Approved Tool P1: modify_dashboard (§11 Manifest, G2-06.6).
 *
 * Applies structured operations (`set_chart_type`, `rename`, `add_widget`,
 * `remove_widget`, `add_filter`, `refresh`) to an open `DashboardSpec`.
 *
 * GOVERNANCE INVARIANT:
 *  - Presentation edits (`set_chart_type`, `rename`, `add_widget`, `remove_widget`)
 *    execute with ZERO data-provider calls and ZERO model calls, preserving exact
 *    validated numerical figures (`reusedExistingData: true`).
 *  - Data-changing edits (`add_filter`, `refresh`) retrieve fresh authorized metrics
 *    via `get_finance_metrics` (`getPerformance`) and recompile provenance (`reusedExistingData: false`).
 */
import { z } from 'zod';
import {
  DashboardOperationSchema,
  DashboardSpecSchema,
  type DashboardSpec,
  type DashboardWidgetSpec,
  type MetricId,
  type WidgetType
} from '@sria/contracts';
import type { ExecutionContext } from '../../../ai/tool-registry.ts';
import type { DataSourceOverride } from '../../../dataproduct/financial-performance.ts';
import type { ToolManifest } from '../manifest.ts';
import { createGetFinanceMetricsTool } from '../finance/get-finance-metrics.ts';
import { compileDashboardFromToolResults } from '../../skills/create-dashboard.ts';

export const ModifyDashboardInputSchema = z.object({
  operations: z.array(DashboardOperationSchema).min(1).max(10),
  currentSpec: DashboardSpecSchema.optional()
}).strict();

export type ModifyDashboardInput = z.infer<typeof ModifyDashboardInputSchema>;

export const ModifyDashboardOutputSchema = z.object({
  dashboardSpec: DashboardSpecSchema,
  reusedExistingData: z.boolean(),
  appliedOperations: z.array(z.string()),
  preferredChartMode: z.enum(['bar', 'line', 'area', 'donut']).optional(),
  summary: z.string()
});
export type ModifyDashboardOutput = z.infer<typeof ModifyDashboardOutputSchema>;

export function createModifyDashboardTool(
  source?: DataSourceOverride
): ToolManifest<ModifyDashboardInput, ModifyDashboardOutput> {
  const metricsTool = createGetFinanceMetricsTool(source);

  return {
    name: 'modify_dashboard',
    version: '1.0.0',
    family: 'dashboard',
    priority: 'P1',
    purpose: 'Apply structured presentation edits (zero data calls) or governed filter/metric refreshes to an open dashboard.',
    input: ModifyDashboardInputSchema,
    output: ModifyDashboardOutputSchema,
    permissions: ['FinanceAnalyst', 'FinanceManager', 'TenantAdmin'],
    risk: 'low',
    approval: 'never',
    idempotency: 'pure',
    timeoutMs: 10_000,
    retry: { max: 1, on: ['TRANSIENT', 'TOOL_TIMEOUT'] },
    dataClass: 'aggregate',
    digestFields: ['reusedExistingData', 'appliedOperations', 'preferredChartMode', 'summary', 'title', 'widgetCount'],
    audit: {
      action: 'TOOL_MODIFY_DASHBOARD',
      fields: ['reusedExistingData', 'appliedOperations', 'title']
    },
    failure: {
      userMessage: 'Unable to apply the requested modification to the open dashboard.',
      recoverable: true
    },
    outputDigest: (o) => ({
      title: o.dashboardSpec.title,
      widgetCount: o.dashboardSpec.widgets.length,
      reusedExistingData: o.reusedExistingData,
      appliedOperations: o.appliedOperations,
      ...(o.preferredChartMode ? { preferredChartMode: o.preferredChartMode } : {}),
      summary: o.summary
    }),
    async execute(input, ctx: ExecutionContext, signal: AbortSignal): Promise<ModifyDashboardOutput> {
      const baseSpecRaw = input.currentSpec ?? ctx.currentSpec;
      if (!baseSpecRaw) {
        throw new Error('No open dashboard specification found to modify. Open or create a dashboard first.');
      }
      const baseSpec = DashboardSpecSchema.parse(baseSpecRaw);

      let working: DashboardSpec = {
        ...baseSpec,
        widgets: baseSpec.widgets.map((w) => ({ ...w, metricIds: [...w.metricIds] }))
      };
      let preferredChartMode: 'bar' | 'line' | 'area' | 'donut' | undefined;
      const appliedOperations: string[] = [];

      // Collect pending data filter / refresh changes so at most one governed query runs.
      const existingFilters = working.dataProvenance.appliedFilters || {};
      let targetCompany = String(existingFilters['companyCode'] || '1000');
      let targetYear = Number(existingFilters['fiscalYear'] || 2026);
      let targetPeriod = existingFilters['periodFrom']
        ? String(existingFilters['periodFrom'])
        : existingFilters['fiscalPeriod']
          ? String(existingFilters['fiscalPeriod'])
          : undefined;
      let targetMetrics: MetricId[] = (working.results ?? []).map((r) => r.metricId);
      if (targetMetrics.length === 0) targetMetrics = ['total_revenue'];
      let needsDataFetch = false;

      for (const op of input.operations) {
        switch (op.op) {
          case 'set_chart_type': {
            let mappedType: WidgetType | undefined;
            if (op.chartType === 'area') {
              mappedType = 'line_chart';
              preferredChartMode = 'area';
            } else if (op.chartType === 'donut') {
              preferredChartMode = 'donut';
            } else if (op.chartType === 'bar_chart') {
              mappedType = 'bar_chart';
              preferredChartMode = 'bar';
            } else if (op.chartType === 'line_chart') {
              mappedType = 'line_chart';
              preferredChartMode = 'line';
            } else if (op.chartType === 'table') {
              mappedType = 'table';
            }
            if (mappedType) {
              working.widgets = working.widgets.map((w) =>
                w.type === 'bar_chart' || w.type === 'line_chart' || w.type === 'table'
                  ? { ...w, type: mappedType! }
                  : w
              );
            }
            appliedOperations.push(`set_chart_type:${op.chartType}`);
            break;
          }
          case 'rename': {
            working.title = op.title.trim();
            appliedOperations.push(`rename:${working.title}`);
            break;
          }
          case 'add_widget': {
            const newWidget: DashboardWidgetSpec = {
              id: `widget-${working.widgets.length + 1}`,
              type: op.widgetType,
              title: op.title.trim(),
              metricIds: [...op.metricIds]
            };
            working.widgets = [...working.widgets, newWidget];
            appliedOperations.push(`add_widget:${op.widgetType}`);
            break;
          }
          case 'remove_widget': {
            working.widgets = working.widgets.filter((w) => w.id !== op.widgetId);
            appliedOperations.push(`remove_widget:${op.widgetId}`);
            break;
          }
          case 'add_filter': {
            if (op.companyCode) targetCompany = op.companyCode;
            if (op.fiscalYear) targetYear = op.fiscalYear;
            if (op.fiscalPeriod) targetPeriod = op.fiscalPeriod;
            if (op.addMetrics?.length) {
              targetMetrics = [...new Set([...targetMetrics, ...op.addMetrics])];
            }
            if (op.removeMetrics?.length) {
              const drop = new Set(op.removeMetrics);
              const filtered = targetMetrics.filter((m) => !drop.has(m));
              if (filtered.length > 0) targetMetrics = filtered;
            }
            needsDataFetch = true;
            appliedOperations.push('add_filter');
            break;
          }
          case 'refresh': {
            needsDataFetch = true;
            appliedOperations.push('refresh');
            break;
          }
        }
      }

      if (!needsDataFetch) {
        const validated = DashboardSpecSchema.parse(working);
        return {
          dashboardSpec: validated,
          reusedExistingData: true,
          appliedOperations,
          ...(preferredChartMode ? { preferredChartMode } : {}),
          summary: `Updated dashboard presentation (${appliedOperations.join(', ')}) reusing validated figures without querying SAP.`
        };
      }

      // Data-changing edit / refresh goes through governed get_finance_metrics -> getPerformance
      const freshResult = await metricsTool.execute(
        {
          companyCode: targetCompany,
          fiscalYear: targetYear,
          ...(targetPeriod ? { fiscalPeriod: targetPeriod } : {}),
          metrics: targetMetrics
        },
        ctx,
        signal
      );

      const compiled = compileDashboardFromToolResults({
        organizationId: ctx.organizationId,
        userId: ctx.userId,
        preferredTitle: working.title === baseSpec.title ? undefined : working.title,
        toolResults: [freshResult]
      });

      const finalSpec = DashboardSpecSchema.parse({
        ...compiled,
        widgets: compiled.widgets.map((w) =>
          preferredChartMode && (w.type === 'bar_chart' || w.type === 'line_chart')
            ? { ...w, type: preferredChartMode === 'bar' ? 'bar_chart' : 'line_chart' }
            : w
        )
      });

      return {
        dashboardSpec: finalSpec,
        reusedExistingData: false,
        appliedOperations,
        ...(preferredChartMode ? { preferredChartMode } : {}),
        summary: `Refreshed governed data for Company ${targetCompany} (FY ${targetYear}${targetPeriod ? ` P${targetPeriod}` : ''}) covering ${targetMetrics.join(', ')}.`
      };
    }
  };
}

