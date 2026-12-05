/**
 * Approved Tool P0: get_data_provenance (§11 Manifest).
 *
 * Exposes verified provenance metadata (source system, API/adapter version,
 * retrieval timestamp, freshness TTL, metric versions, quality flags, synthetic flag)
 * for any permitted entity/period or open dashboard so answers cite exact lineage.
 */
import { z } from 'zod';
import { MetricIdEnum, ProvenanceV2Schema } from '@sria/contracts';
import type { ExecutionContext } from '../../../ai/tool-registry.ts';
import { getPerformance, type DataSourceOverride } from '../../../dataproduct/financial-performance.ts';
import { loadConfig, type EnvironmentTier } from '../../../lib/config/app-config.ts';
import { ensureSemanticLoaded } from '../../../semantic/runtime.ts';
import { platformLabel } from '../../../dataproduct/sources.ts';
import type { ToolManifest } from '../manifest.ts';

export const GetDataProvenanceInputSchema = z.object({
  companyCode: z.string().regex(/^[A-Za-z0-9_]{1,10}$/, 'Invalid company code'),
  fiscalYear: z.number().int().min(2000).max(2100),
  fiscalPeriod: z.string().regex(/^(0[1-9]|1[0-6])$/).optional(),
  metrics: z.array(MetricIdEnum).min(1).default(['total_revenue'])
}).strict();

export type GetDataProvenanceInput = z.infer<typeof GetDataProvenanceInputSchema>;

export const GetDataProvenanceOutputSchema = z.object({
  provenance: ProvenanceV2Schema,
  citation: z.string()
});
export type GetDataProvenanceOutput = z.infer<typeof GetDataProvenanceOutputSchema>;

export function createGetDataProvenanceTool(
  source?: DataSourceOverride,
  opts?: { tier?: EnvironmentTier }
): ToolManifest<GetDataProvenanceInput, GetDataProvenanceOutput> {
  return {
    name: 'get_data_provenance',
    version: '1.0.0',
    family: 'platform',
    priority: 'P0',
    purpose: 'Retrieve source system, freshness, calculation version, query hash, and quality flags for data citations.',
    input: GetDataProvenanceInputSchema,
    output: GetDataProvenanceOutputSchema,
    permissions: ['FinanceAnalyst', 'FinanceManager', 'TenantAdmin'],
    risk: 'low',
    approval: 'never',
    idempotency: 'pure',
    timeoutMs: 8_000,
    retry: { max: 2, on: ['TRANSIENT', 'TOOL_TIMEOUT'] },
    dataClass: 'metadata',
    digestFields: ['citation', 'provenance'],
    audit: {
      action: 'TOOL_GET_DATA_PROVENANCE',
      fields: ['citation']
    },
    failure: {
      userMessage: 'Unable to verify data provenance for the requested scope.',
      recoverable: true
    },
    outputDigest: (o) => ({
      citation: o.citation,
      provenance: {
        sourceType: o.provenance.sourceType,
        sourceSystem: o.provenance.sourceSystem,
        retrievedAt: o.provenance.retrievedAt,
        freshness: o.provenance.freshness,
        metricVersions: o.provenance.metricVersions,
        queryHash: o.provenance.queryHash,
        environmentTier: o.provenance.environmentTier,
        isSynthetic: o.provenance.isSynthetic
      }
    }),
    async execute(input, ctx: ExecutionContext, signal: AbortSignal): Promise<GetDataProvenanceOutput> {
      await ensureSemanticLoaded();
      const tier = opts?.tier ?? loadConfig().tier;

      const perf = await getPerformance(
        {
          entities: [input.companyCode],
          fiscalYear: input.fiscalYear,
          periodFrom: input.fiscalPeriod ?? '01',
          periodTo: input.fiscalPeriod ?? '12',
          metrics: input.metrics,
          groupBy: ['company_code']
        },
        { tenant: ctx.organizationId, userId: ctx.userId, roles: ctx.userRoles, runCache: ctx.runCache, signal },
        { source, tier }
      );

      const p = perf.provenance;
      const versions = Object.entries(p.metricVersions).map(([k, v]) => `${k}=${v}`).join(', ');
      const citation = `Source: ${p.sourceSystem} (${platformLabel(p.sourceType, p.isSynthetic)}, version=${p.dataVersion}, tier=${p.environmentTier}), Retrieved: ${p.retrievedAt}, Freshness age: ${p.freshness.ageSeconds}s/${p.freshness.ttlSeconds}s, Versions: ${versions}, QueryHash: ${p.queryHash.slice(0, 12)}.`;

      return {
        provenance: p,
        citation
      };
    }
  };
}

