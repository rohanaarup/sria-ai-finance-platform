/**
 * Approved Tool P0: create_dashboard (§11 Manifest).
 *
 * Compiles verified `GetFinanceMetricsResult` outputs and provenance into a
 * schema-validated `DashboardSpec`. Never invents or alters numerical values.
 */
import { z } from 'zod';
import { DashboardSpecSchema, MetricIdEnum, type DashboardSpec } from '@sria/contracts';
import type { ExecutionContext } from '../../../ai/tool-registry.ts';
import type { DataSourceOverride } from '../../../dataproduct/financial-performance.ts';
import type { ToolManifest } from '../manifest.ts';
import { createGetFinanceMetricsTool, GetFinanceMetricsResultSchema } from '../finance/get-finance-metrics.ts';
import { compileDashboardFromToolResults } from '../../skills/create-dashboard.ts';

export const CreateDashboardInputSchema = z.object({
  companyCode: z.string().regex(/^[A-Za-z0-9_]{1,10}$/, 'Invalid company code'),
  fiscalYear: z.number().int().min(2000).max(2100),
  fiscalPeriod: z.string().regex(/^(0[1-9]|1[0-6])$/).optional(),
  metrics: z.array(MetricIdEnum).min(1),
  title: z.string().min(1).max(160).optional(),
  prompt: z.string().max(500).optional(),
  preFetchedResults: z.array(GetFinanceMetricsResultSchema).optional()
}).strict();

export type CreateDashboardInput = z.infer<typeof CreateDashboardInputSchema>;

export const CreateDashboardOutputSchema = z.object({
  dashboardSpec: DashboardSpecSchema,
  widgetCount: z.number().int().nonnegative(),
  resultCount: z.number().int().nonnegative(),
  isSynthetic: z.boolean()
});
export type CreateDashboardOutput = z.infer<typeof CreateDashboardOutputSchema>;

export function createDashboardTool(
  source?: DataSourceOverride
): ToolManifest<CreateDashboardInput, CreateDashboardOutput> {
  const metricsTool = createGetFinanceMetricsTool(source);

  return {
    name: 'create_dashboard',
    version: '1.0.0',
    family: 'dashboard',
    priority: 'P0',
    purpose: 'Compile a schema-valid DashboardSpec from verified financial metrics and provenance.',
    input: CreateDashboardInputSchema,
    output: CreateDashboardOutputSchema,
    permissions: ['FinanceAnalyst', 'FinanceManager', 'TenantAdmin'],
    risk: 'low',
    approval: 'never',
    idempotency: 'pure',
    timeoutMs: 10_000,
    retry: { max: 1, on: ['TRANSIENT', 'TOOL_TIMEOUT'] },
    dataClass: 'aggregate',
    digestFields: ['widgetCount', 'resultCount', 'isSynthetic', 'title', 'dashboardId'],
    audit: {
      action: 'TOOL_CREATE_DASHBOARD',
      fields: ['dashboardId', 'widgetCount', 'resultCount', 'isSynthetic']
    },
    failure: {
      userMessage: 'Unable to compile the requested dashboard layout.',
      recoverable: true
    },
    outputDigest: (o) => ({
      dashboardId: o.dashboardSpec.dashboardId,
      title: o.dashboardSpec.title,
      widgetCount: o.widgetCount,
      resultCount: o.resultCount,
      isSynthetic: o.isSynthetic
    }),
    async execute(input, ctx: ExecutionContext, signal: AbortSignal): Promise<CreateDashboardOutput> {
      const results =
        input.preFetchedResults && input.preFetchedResults.length > 0
          ? input.preFetchedResults
          : [
              await metricsTool.execute(
                {
                  companyCode: input.companyCode,
                  fiscalYear: input.fiscalYear,
                  ...(input.fiscalPeriod ? { fiscalPeriod: input.fiscalPeriod } : {}),
                  metrics: input.metrics
                },
                ctx,
                signal
              )
            ];

      const spec: DashboardSpec = compileDashboardFromToolResults({
        organizationId: ctx.organizationId,
        userId: ctx.userId,
        prompt: input.prompt,
        preferredTitle: input.title,
        toolResults: results
      });

      return {
        dashboardSpec: spec,
        widgetCount: spec.widgets.length,
        resultCount: spec.results?.length ?? 0,
        isSynthetic: spec.dataProvenance.isSynthetic
      };
    }
  };
}

