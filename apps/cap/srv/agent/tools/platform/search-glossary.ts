/**
 * Approved Tool P0: search_glossary (§11 Manifest).
 *
 * Resolves business terminology deterministically via SemanticCatalog (`resolveTerm`
 * and `scanText`), returning matched catalog metric IDs and any unsupported terms.
 */
import { z } from 'zod';
import type { ExecutionContext } from '../../../ai/tool-registry.ts';
import { ensureSemanticLoaded, getSemanticCatalog } from '../../../semantic/runtime.ts';
import type { ToolManifest } from '../manifest.ts';

export const SearchGlossaryInputSchema = z.object({
  query: z.string().min(1).max(300)
}).strict();

export type SearchGlossaryInput = z.infer<typeof SearchGlossaryInputSchema>;

export const SearchGlossaryOutputSchema = z.object({
  query: z.string(),
  exactResolution: z.object({
    status: z.enum(['RESOLVED', 'UNSUPPORTED', 'UNKNOWN']),
    metricId: z.string().nullable(),
    message: z.string()
  }),
  scannedMetricIds: z.array(z.string()),
  unsupportedTerms: z.array(z.string()),
  matches: z.array(z.object({
    term: z.string(),
    metricId: z.string().nullable()
  }))
});
export type SearchGlossaryOutput = z.infer<typeof SearchGlossaryOutputSchema>;

export function createSearchGlossaryTool(): ToolManifest<SearchGlossaryInput, SearchGlossaryOutput> {
  return {
    name: 'search_glossary',
    version: '1.0.0',
    family: 'platform',
    priority: 'P0',
    purpose: 'Resolve finance terms and phrases to governed catalog metrics using the deterministic glossary.',
    input: SearchGlossaryInputSchema,
    output: SearchGlossaryOutputSchema,
    permissions: ['FinanceAnalyst', 'FinanceManager', 'MetricApprover', 'TenantAdmin'],
    risk: 'low',
    approval: 'never',
    idempotency: 'pure',
    timeoutMs: 5_000,
    retry: { max: 1, on: ['TRANSIENT'] },
    dataClass: 'metadata',
    digestFields: ['query', 'exactResolution', 'scannedMetricIds', 'unsupportedTerms', 'matches'],
    audit: {
      action: 'TOOL_SEARCH_GLOSSARY',
      fields: ['query', 'scannedMetricIds', 'unsupportedTerms']
    },
    failure: {
      userMessage: 'Unable to search the governed finance glossary.',
      recoverable: true
    },
    outputDigest: (o) => ({
      query: o.query,
      exactResolution: o.exactResolution,
      scannedMetricIds: o.scannedMetricIds,
      unsupportedTerms: o.unsupportedTerms,
      matches: o.matches
    }),
    async execute(input, ctx: ExecutionContext): Promise<SearchGlossaryOutput> {
      await ensureSemanticLoaded();
      const catalog = getSemanticCatalog();
      const exact = catalog.resolveTerm(input.query, ctx.organizationId);
      const scan = catalog.scanText(input.query, ctx.organizationId);

      return {
        query: input.query,
        exactResolution: {
          status: exact.status,
          metricId: exact.metricId,
          message: exact.message
        },
        scannedMetricIds: scan.metricIds,
        unsupportedTerms: scan.unsupported,
        matches: scan.matches
      };
    }
  };
}

