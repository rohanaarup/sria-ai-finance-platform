/**
 * Approved Tool P2: build_report (§11 Manifest).
 *
 * Synthesizes an executive ReportDocument from governed finance metrics and
 * provenance metadata fetched through `getPerformance`, attaching exact metric
 * versions and source citations. Never touches raw ledger rows directly.
 */
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { MetricIdEnum, ReportDocumentSchema, type ReportDocument } from '@sria/contracts';
import type { ExecutionContext } from '../../../ai/tool-registry.ts';
import type { DataSourceOverride } from '../../../dataproduct/financial-performance.ts';
import { loadConfig, type EnvironmentTier } from '../../../lib/config/app-config.ts';
import type { ToolManifest } from '../manifest.ts';
import { createGetFinanceMetricsTool } from '../finance/get-finance-metrics.ts';
import { buildAllowedNumberSet, verifyNumericGrounding } from '../../composer/grounding-verifier.ts';

export const BuildReportInputSchema = z.object({
  title: z.string().min(1).max(160).default('Executive Financial Performance Report'),
  companyCode: z.string().regex(/^[A-Za-z0-9_]{1,10}$/, 'Invalid company code'),
  fiscalYear: z.number().int().min(2000).max(2100),
  fiscalPeriod: z.string().regex(/^(0[1-9]|1[0-6])$/).optional(),
  metrics: z.array(MetricIdEnum).min(1).default(['total_revenue', 'total_expenses', 'net_profit', 'profit_margin'])
}).strict();

export type BuildReportInput = z.infer<typeof BuildReportInputSchema>;

export function createBuildReportTool(
  source?: DataSourceOverride,
  opts?: { tier?: EnvironmentTier }
): ToolManifest<BuildReportInput, ReportDocument> {
  const metricsTool = createGetFinanceMetricsTool(source, opts);

  return {
    name: 'build_report',
    version: '1.0.0',
    family: 'platform',
    priority: 'P2',
    purpose: 'Assemble a structured, provenance-cited executive financial report from governed metrics.',
    input: BuildReportInputSchema,
    output: ReportDocumentSchema,
    permissions: ['FinanceAnalyst', 'FinanceManager', 'TenantAdmin'],
    risk: 'low',
    approval: 'never',
    idempotency: 'pure',
    timeoutMs: 10_000,
    retry: { max: 2, on: ['TRANSIENT', 'TOOL_TIMEOUT'] },
    dataClass: 'aggregate',
    digestFields: ['reportId', 'title', 'generatedAt', 'isSynthetic', 'summary', 'citations'],
    audit: {
      action: 'TOOL_BUILD_REPORT',
      fields: ['reportId', 'title', 'isSynthetic']
    },
    failure: {
      userMessage: 'Unable to assemble the requested financial report.',
      recoverable: true
    },
    outputDigest: (o) => ({
      reportId: o.reportId,
      title: o.title,
      generatedAt: o.generatedAt,
      isSynthetic: o.isSynthetic,
      summary: o.summary,
      citations: o.citations
    }),
    async execute(input, ctx: ExecutionContext, signal: AbortSignal): Promise<ReportDocument> {
      const res = await metricsTool.execute(
        {
          companyCode: input.companyCode,
          fiscalYear: input.fiscalYear,
          ...(input.fiscalPeriod ? { fiscalPeriod: input.fiscalPeriod } : {}),
          metrics: input.metrics
        },
        ctx,
        signal
      );

      const metricLines = res.metrics.map((m) => `${m.label}: ${m.formattedValue}`).join(', ');
      const periodLabel = input.fiscalPeriod ? `FY ${input.fiscalYear} P${input.fiscalPeriod}` : `FY ${input.fiscalYear}`;
      const summary = `Company ${input.companyCode} (${periodLabel}): ${metricLines}.${res.isSynthetic ? ' Source: synthetic test fixtures.' : ''}`;

      const allowed = buildAllowedNumberSet({
        rows: res.metrics.map((m) => ({
          companyCode: res.companyCode,
          fiscalYear: res.fiscalYear,
          fiscalPeriod: res.fiscalPeriod,
          value: m.value,
          recordCount: res.recordCount
        }))
      });
      const check = verifyNumericGrounding(summary, allowed);
      if (!check.grounded) {
        throw new Error(`Report summary failed grounding verification: ${check.ungroundedNumbers.join(', ')}`);
      }

      const metricVersions: Record<string, string> = {};
      for (const m of res.metrics) {
        metricVersions[m.metricId] = m.metricVersion ?? `${m.metricId}@v1`;
      }

      return {
        reportId: randomUUID(),
        title: input.title.trim(),
        generatedAt: new Date().toISOString(),
        organizationId: ctx.organizationId,
        generatedBy: ctx.userId,
        isSynthetic: res.isSynthetic,
        summary,
        sections: [
          {
            heading: `Key Metrics — Company ${input.companyCode} (${periodLabel})`,
            body: summary,
            rows: res.metrics.map((m) => ({
              metricId: m.metricId,
              label: m.label,
              value: m.value,
              formattedValue: m.formattedValue,
              currency: m.currency,
              metricVersion: m.metricVersion ?? 'v1',
              dataState: m.dataState ?? 'AVAILABLE'
            }))
          }
        ],
        citations: {
          sourceType: res.sourceType,
          sourceSystem: res.provenance?.sourceSystem ?? (res.sourceType === 'mock' ? 'SyntheticFixtureProvider' : 'SAP_S4HANA'),
          retrievedAt: res.calculatedAt,
          metricVersions,
          ...(res.provenance?.queryHash ? { queryHash: res.provenance.queryHash } : {}),
          environmentTier: res.provenance?.environmentTier ?? (opts?.tier ?? loadConfig().tier)
        }
      };
    }
  };
}

