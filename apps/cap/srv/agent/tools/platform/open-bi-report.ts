/**
 * Tool P1: open_bi_report (v1.0.0, §11 Manifest). Read-only, no side effects.
 *
 * Returns a link to a BI report that is REGISTERED for the caller's tenant and allowed for the
 * caller's role. A report of another tenant answers exactly like one that does not exist. With no BI
 * configured the answer is a clear, NON-ERROR "not available". The tool never returns or accepts a
 * token: embedding is a separate server-side service that is not a model tool.
 */
import { z } from 'zod';
import { BiLinkResultSchema } from '@sria/contracts';
import type { ExecutionContext } from '../../../ai/tool-registry.ts';
import { ensureBiReportsLoaded, getBiLink } from '../../../bi/bi-links.ts';
import type { ToolManifest } from '../manifest.ts';

export const OpenBiReportInputSchema = z.object({
  reportId: z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/, 'Invalid report id')
}).strict();
export type OpenBiReportInput = z.infer<typeof OpenBiReportInputSchema>;

export const OpenBiReportOutputSchema = BiLinkResultSchema;
export type OpenBiReportOutput = z.infer<typeof OpenBiReportOutputSchema>;

export function createOpenBiReportTool(): ToolManifest<OpenBiReportInput, OpenBiReportOutput> {
  return {
    name: 'open_bi_report',
    version: '1.0.0',
    family: 'platform',
    priority: 'P1',
    purpose: 'Get a link to a registered BI report the user is allowed to open (link-out; never a token).',
    input: OpenBiReportInputSchema,
    output: OpenBiReportOutputSchema,
    permissions: ['FinanceAnalyst', 'FinanceManager', 'TenantAdmin'],
    risk: 'low',
    approval: 'never',
    idempotency: 'pure',
    timeoutMs: 5_000,
    retry: { max: 1, on: ['TRANSIENT', 'TOOL_TIMEOUT'] },
    dataClass: 'metadata',
    digestFields: ['available', 'link', 'reason', 'message'],
    audit: { action: 'TOOL_OPEN_BI_REPORT', fields: ['available', 'reason'] },
    failure: { userMessage: 'Unable to look up that BI report.', recoverable: true },
    outputDigest: (o) => o.available
      ? { available: true, link: { reportId: o.link.reportId, title: o.link.title, platform: o.link.platform, embeddable: o.link.embeddable } }
      : { available: false, reason: o.reason, message: o.message },
    async execute(input, ctx: ExecutionContext): Promise<OpenBiReportOutput> {
      await ensureBiReportsLoaded();
      return getBiLink({ tenant: ctx.organizationId, roles: ctx.userRoles, reportId: input.reportId });
    }
  };
}
