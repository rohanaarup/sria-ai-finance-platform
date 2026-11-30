/**
 * Approved Tool P0: get_metric_definition (§11 Manifest).
 *
 * Reads governed semantic metric definitions, formulas, version approval status,
 * executability in the current tier, aliases, and source lineage from SemanticCatalog.
 */
import { z } from 'zod';
import { MetricCatalogEntrySchema } from '@sria/contracts';
import type { ExecutionContext } from '../../../ai/tool-registry.ts';
import { ensureSemanticLoaded, getSemanticCatalog } from '../../../semantic/runtime.ts';
import { loadConfig, type EnvironmentTier } from '../../../lib/config/app-config.ts';
import type { ToolManifest } from '../manifest.ts';

export const GetMetricDefinitionInputSchema = z.object({
  metricId: z.string().min(1).max(60).regex(/^[a-zA-Z0-9_ -]+$/)
}).strict();

export type GetMetricDefinitionInput = z.infer<typeof GetMetricDefinitionInputSchema>;

export const GetMetricDefinitionOutputSchema = z.object({
  found: z.boolean(),
  metricId: z.string(),
  entry: MetricCatalogEntrySchema.nullable(),
  explanation: z.string()
});
export type GetMetricDefinitionOutput = z.infer<typeof GetMetricDefinitionOutputSchema>;

export function createGetMetricDefinitionTool(opts?: {
  tier?: EnvironmentTier;
}): ToolManifest<GetMetricDefinitionInput, GetMetricDefinitionOutput> {
  return {
    name: 'get_metric_definition',
    version: '1.0.0',
    family: 'platform',
    priority: 'P0',
    purpose: 'Look up a governed metric definition, formula, active version, aliases, and lineage.',
    input: GetMetricDefinitionInputSchema,
    output: GetMetricDefinitionOutputSchema,
    permissions: ['FinanceAnalyst', 'FinanceManager', 'MetricApprover', 'TenantAdmin'],
    risk: 'low',
    approval: 'never',
    idempotency: 'pure',
    timeoutMs: 5_000,
    retry: { max: 1, on: ['TRANSIENT'] },
    dataClass: 'metadata',
    digestFields: ['found', 'metricId', 'explanation', 'version', 'status', 'executable', 'aliases'],
    audit: {
      action: 'TOOL_GET_METRIC_DEFINITION',
      fields: ['metricId', 'found', 'version']
    },
    failure: {
      userMessage: 'Unable to retrieve the metric definition from the semantic catalog.',
      recoverable: true
    },
    outputDigest: (o) => ({
      found: o.found,
      metricId: o.metricId,
      explanation: o.explanation,
      ...(o.entry ? {
        version: o.entry.latestVersion.version,
        status: o.entry.latestVersion.status,
        executable: o.entry.executable,
        aliases: o.entry.aliases
      } : {})
    }),
    async execute(input, ctx: ExecutionContext): Promise<GetMetricDefinitionOutput> {
      await ensureSemanticLoaded();
      const catalog = getSemanticCatalog();
      const tier = opts?.tier ?? loadConfig().tier;

      // Resolve alias if user passed a phrase like "sales" instead of "total_revenue"
      const directId = input.metricId.trim().toLowerCase().replace(/\s+/g, '_');
      const res = catalog.resolveTerm(input.metricId.trim(), ctx.organizationId);
      const resolvedId = catalog.definition(directId, ctx.organizationId)
        ? directId
        : (res.metricId ?? directId);

      const entry = catalog
        .catalogEntries(tier, ctx.organizationId)
        .find((e) => e.metricId === resolvedId) ?? null;

      if (!entry) {
        return {
          found: false,
          metricId: resolvedId,
          entry: null,
          explanation: `No governed metric definition found for "${input.metricId}".`
        };
      }

      const v = entry.activeVersion ?? entry.latestVersion;
      const formulaText =
        v.kind === 'DERIVED'
          ? `Derived formula: ${v.expression}`
          : `Base aggregation on ${v.accountType} postings (${v.signRule})`;
      const explanation = `${entry.label} (${entry.metricId} v${v.version}, ${v.status}): ${entry.description}. ${formulaText}. Executable in ${tier}: ${entry.executable ? 'yes' : 'no'}.`;

      return {
        found: true,
        metricId: entry.metricId,
        entry,
        explanation
      };
    }
  };
}

