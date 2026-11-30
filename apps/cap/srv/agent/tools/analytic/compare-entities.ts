/**
 * Approved Tool P1: compare_entities (§11 Manifest).
 *
 * Compares financial metrics between two permitted company codes across the same
 * fiscal year and period range using governed `getPerformance` and Decimal arithmetic.
 * Never performs implicit FX conversion.
 */
import { z } from 'zod';
import { ComparisonResultSchema, MetricIdEnum, type ComparisonResult } from '@sria/contracts';
import type { ExecutionContext } from '../../../ai/tool-registry.ts';
import { getPerformance, type DataSourceOverride } from '../../../dataproduct/financial-performance.ts';
import { DataQualityError } from '../../../lib/finance/calculation-engine.ts';
import { ensureSemanticLoaded } from '../../../semantic/runtime.ts';
import { loadConfig, type EnvironmentTier } from '../../../lib/config/app-config.ts';
import { defaultGate, type MetricGate } from '../../../semantic/gate.ts';
import type { ToolManifest } from '../manifest.ts';
import { computeVariancePair } from './variance-math.ts';

export const CompareEntitiesInputSchema = z.object({
  baselineEntity: z.string().regex(/^[A-Za-z0-9_]{1,10}$/, 'Invalid baseline entity'),
  targetEntity: z.string().regex(/^[A-Za-z0-9_]{1,10}$/, 'Invalid target entity'),
  fiscalYear: z.number().int().min(2000).max(2100),
  periodFrom: z.string().regex(/^(0[1-9]|1[0-6])$/).default('01'),
  periodTo: z.string().regex(/^(0[1-9]|1[0-6])$/).default('12'),
  metrics: z.array(MetricIdEnum).min(1)
}).strict().refine((v) => v.baselineEntity !== v.targetEntity, {
  message: 'baselineEntity and targetEntity must differ',
  path: ['targetEntity']
});

export type CompareEntitiesInput = z.infer<typeof CompareEntitiesInputSchema>;

export function createCompareEntitiesTool(
  source?: DataSourceOverride,
  gate?: { tier?: EnvironmentTier; registry?: MetricGate }
): ToolManifest<CompareEntitiesInput, ComparisonResult> {
  return {
    name: 'compare_entities',
    version: '1.0.0',
    family: 'analytic',
    priority: 'P1',
    purpose: 'Compare financial metrics side-by-side across two authorized company codes (absolute & percentage variance).',
    input: CompareEntitiesInputSchema,
    output: ComparisonResultSchema,
    permissions: ['FinanceAnalyst', 'FinanceManager', 'TenantAdmin'],
    risk: 'low',
    approval: 'never',
    idempotency: 'pure',
    timeoutMs: 10_000,
    retry: { max: 2, on: ['TRANSIENT', 'TOOL_TIMEOUT'] },
    dataClass: 'aggregate',
    digestFields: ['kind', 'baselineLabel', 'targetLabel', 'currency', 'fiscalYear', 'rows', 'isSynthetic', 'provenance'],
    audit: {
      action: 'TOOL_COMPARE_ENTITIES',
      fields: ['baselineLabel', 'targetLabel', 'fiscalYear', 'currency', 'isSynthetic']
    },
    failure: {
      userMessage: 'Unable to compare the requested entities cleanly.',
      recoverable: true
    },
    outputDigest: (o) => ({
      kind: o.kind,
      baselineLabel: o.baselineLabel,
      targetLabel: o.targetLabel,
      currency: o.currency,
      fiscalYear: o.fiscalYear,
      rows: o.rows,
      isSynthetic: o.isSynthetic,
      ...(o.provenance ? {
        provenance: {
          sourceSystem: o.provenance.sourceSystem,
          queryHash: o.provenance.queryHash,
          freshness: o.provenance.freshness,
          environmentTier: o.provenance.environmentTier
        }
      } : {})
    }),
    async execute(input, ctx: ExecutionContext, signal: AbortSignal): Promise<ComparisonResult> {
      await ensureSemanticLoaded();
      const tier = gate?.tier ?? loadConfig().tier;
      (gate?.registry ?? defaultGate()).assertExecutable(input.metrics, tier, ctx.organizationId);

      const perf = await getPerformance(
        {
          entities: [input.baselineEntity, input.targetEntity],
          fiscalYear: input.fiscalYear,
          periodFrom: input.periodFrom,
          periodTo: input.periodTo,
          metrics: input.metrics,
          groupBy: ['company_code']
        },
        { tenant: ctx.organizationId, userId: ctx.userId, roles: ctx.userRoles, runCache: ctx.runCache, signal },
        { source, tier }
      );

      const baseGroup = perf.groups.find((g) => g.key.companyCode === input.baselineEntity);
      const tgtGroup = perf.groups.find((g) => g.key.companyCode === input.targetEntity);
      if (!baseGroup || !tgtGroup) {
        throw new Error('One or both entities have no group data in the requested scope.');
      }
      if (baseGroup.currency !== tgtGroup.currency && baseGroup.currency !== 'XXX' && tgtGroup.currency !== 'XXX') {
        throw new DataQualityError(
          'MIXED_CURRENCIES',
          `Cannot directly compare ${input.baselineEntity} (${baseGroup.currency}) and ${input.targetEntity} (${tgtGroup.currency}) without approved FX conversion.`
        );
      }

      const effectiveCurrency = baseGroup.currency === 'XXX' ? (tgtGroup.currency === 'XXX' ? 'USD' : tgtGroup.currency) : baseGroup.currency;
      const rows = input.metrics.map((metricId) => {
        const bm = baseGroup.metrics.find((m) => m.metricId === metricId)!;
        const tm = tgtGroup.metrics.find((m) => m.metricId === metricId)!;
        return computeVariancePair({
          metricId,
          label: bm?.label ?? tm?.label ?? metricId,
          unit: (bm?.unit ?? tm?.unit ?? 'CURRENCY') as 'CURRENCY' | 'PERCENT',
          currency: effectiveCurrency,
          baselineValueText: bm?.valueText ?? '0.00',
          targetValueText: tm?.valueText ?? '0.00'
        });
      });

      return {
        kind: 'entities',
        baselineLabel: `Company ${input.baselineEntity}`,
        targetLabel: `Company ${input.targetEntity}`,
        currency: effectiveCurrency,
        fiscalYear: input.fiscalYear,
        rows,
        isSynthetic: perf.provenance.isSynthetic,
        provenance: perf.provenance,
        qualityFlags: perf.provenance.qualityFlags
      };
    }
  };
}
