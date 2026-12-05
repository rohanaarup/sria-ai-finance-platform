/**
 * Approved Tool P2: export_report (§11 Manifest).
 *
 * Serializes a ReportDocument into an in-memory artifact ('markdown' | 'json' | 'csv').
 * Stays strictly inside the application response — no email, webhook, or external
 * file share delivery (D-12 awaits Product Owner confirmation of export formats).
 */
import { z } from 'zod';
import { ReportDocumentSchema } from '@sria/contracts';
import type { ExecutionContext } from '../../../ai/tool-registry.ts';
import type { ToolManifest } from '../manifest.ts';

export const ExportReportInputSchema = z.object({
  report: ReportDocumentSchema,
  format: z.enum(['markdown', 'json', 'csv']).default('markdown')
}).strict();

export type ExportReportInput = z.infer<typeof ExportReportInputSchema>;

export const ExportReportOutputSchema = z.object({
  reportId: z.string(),
  format: z.enum(['markdown', 'json', 'csv']),
  mimeType: z.string(),
  filename: z.string(),
  content: z.string(),
  byteLength: z.number().int().nonnegative()
});
export type ExportReportOutput = z.infer<typeof ExportReportOutputSchema>;

function csvCell(v: unknown): string {
  const s = String(v ?? '');
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function createExportReportTool(): ToolManifest<ExportReportInput, ExportReportOutput> {
  return {
    name: 'export_report',
    version: '1.0.0',
    family: 'platform',
    priority: 'P2',
    purpose: 'Serialize a verified ReportDocument into Markdown, JSON, or CSV for local inspection.',
    input: ExportReportInputSchema,
    output: ExportReportOutputSchema,
    permissions: ['FinanceAnalyst', 'FinanceManager', 'TenantAdmin'],
    risk: 'medium',
    approval: 'always',
    idempotency: 'pure',
    timeoutMs: 5_000,
    retry: { max: 0, on: [] },
    dataClass: 'aggregate',
    digestFields: ['reportId', 'format', 'mimeType', 'filename', 'byteLength'],
    audit: {
      action: 'TOOL_EXPORT_REPORT',
      fields: ['reportId', 'format', 'byteLength']
    },
    failure: {
      userMessage: 'Unable to serialize the report into the requested export format.',
      recoverable: true
    },
    outputDigest: (o) => ({
      reportId: o.reportId,
      format: o.format,
      mimeType: o.mimeType,
      filename: o.filename,
      byteLength: o.byteLength
    }),
    async execute(input, _ctx: ExecutionContext): Promise<ExportReportOutput> {
      const { report, format } = input;
      let content = '';
      let mimeType = 'text/markdown; charset=utf-8';
      let ext = 'md';

      if (format === 'json') {
        content = JSON.stringify(report, null, 2);
        mimeType = 'application/json; charset=utf-8';
        ext = 'json';
      } else if (format === 'csv') {
        const header = ['metricId', 'label', 'value', 'formattedValue', 'currency', 'metricVersion', 'dataState'];
        const rows = report.sections.flatMap((s) => s.rows);
        const lines = [
          header.join(','),
          ...rows.map((r) => header.map((col) => csvCell(r[col])).join(','))
        ];
        content = lines.join('\n');
        mimeType = 'text/csv; charset=utf-8';
        ext = 'csv';
      } else {
        const mdLines: string[] = [
          `# ${report.title}`,
          '',
          `- Report ID: \`${report.reportId}\``,
          `- Generated: ${report.generatedAt}`,
          `- Source: ${report.citations.sourceSystem} (${report.isSynthetic ? 'synthetic data' : 'non-synthetic data'})`,
          '',
          report.summary,
          ''
        ];
        for (const sec of report.sections) {
          mdLines.push(`## ${sec.heading}`, '', sec.body, '');
          if (sec.rows.length > 0) {
            mdLines.push('| Metric | Value | Currency | Version | State |', '|---|---|---|---|---|');
            for (const r of sec.rows) {
              mdLines.push(
                `| ${String(r.label ?? r.metricId)} | ${String(r.formattedValue ?? r.value)} | ${String(r.currency ?? '')} | ${String(r.metricVersion ?? '')} | ${String(r.dataState ?? '')} |`
              );
            }
            mdLines.push('');
          }
        }
        content = mdLines.join('\n');
      }

      return {
        reportId: report.reportId,
        format,
        mimeType,
        filename: `sria-report-${report.reportId.slice(0, 8)}.${ext}`,
        content,
        byteLength: Buffer.byteLength(content, 'utf8')
      };
    }
  };
}

