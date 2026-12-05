/**
 * Tool P1: list_data_sources (v1.0.0, §11 Manifest). Read-only, no side effects.
 *
 * Tells the agent (and through it the user) which data sources the CALLER'S tenant may read and which
 * data versions each can serve. Returns an alias, platform type, label, synthetic/verified flags and
 * data versions. It never returns an endpoint, host, credential alias or connection detail.
 */
import { z } from 'zod';
import { DataSourceInfoSchema } from '@sria/contracts';
import type { ExecutionContext } from '../../../ai/tool-registry.ts';
import { loadConfig, type EnvironmentTier } from '../../../lib/config/app-config.ts';
import { listDataSources } from '../../../dataproduct/sources.ts';
import type { ToolManifest } from '../manifest.ts';

export const ListDataSourcesInputSchema = z.object({}).strict();
export type ListDataSourcesInput = z.infer<typeof ListDataSourcesInputSchema>;

export const ListDataSourcesOutputSchema = z.object({ sources: z.array(DataSourceInfoSchema).max(50) }).strict();
export type ListDataSourcesOutput = z.infer<typeof ListDataSourcesOutputSchema>;

export function createListDataSourcesTool(opts?: { tier?: EnvironmentTier }): ToolManifest<ListDataSourcesInput, ListDataSourcesOutput> {
  return {
    name: 'list_data_sources',
    version: '1.0.0',
    family: 'platform',
    priority: 'P1',
    purpose: 'List the data sources this workspace may read, with their platform type and available data versions.',
    input: ListDataSourcesInputSchema,
    output: ListDataSourcesOutputSchema,
    permissions: ['FinanceAnalyst', 'FinanceManager', 'TenantAdmin'],
    risk: 'low',
    approval: 'never',
    idempotency: 'pure',
    timeoutMs: 5_000,
    retry: { max: 1, on: ['TRANSIENT', 'TOOL_TIMEOUT'] },
    dataClass: 'metadata',
    digestFields: ['sources'],
    audit: { action: 'TOOL_LIST_DATA_SOURCES', fields: ['sources'] },
    failure: { userMessage: 'Unable to list the data sources for this workspace.', recoverable: true },
    outputDigest: (o) => ({ sources: o.sources.map((s) => ({ alias: s.alias, platformType: s.platformType, label: s.label, isSynthetic: s.isSynthetic, verified: s.verified, dataVersions: s.dataVersions, isDefault: s.isDefault })) }),
    async execute(_input, ctx: ExecutionContext): Promise<ListDataSourcesOutput> {
      const tier = opts?.tier ?? loadConfig().tier;
      return { sources: listDataSources(ctx.organizationId, tier) };
    }
  };
}
