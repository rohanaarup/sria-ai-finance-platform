/**
 * Tool P1: get_variance_vs_plan (v1.0.0, §11 Manifest). Read-only.
 *
 * Actual versus a plan version (budget, forecast or scenario) for one company and period. The numbers
 * are computed by the backend (srv/dataproduct/variance.ts) with exact decimals, per currency, with no
 * conversion; the model never produces or edits a figure. A source that cannot serve the plan version
 * refuses: the tool never answers with actuals in its place.
 */
import { z } from 'zod';
import { MetricIdEnum, PlanVersionEnum, VarianceResultSchema } from '@sria/contracts';
import type { ExecutionContext } from '../../../ai/tool-registry.ts';
import { getVariance } from '../../../dataproduct/variance.ts';
import type { DataSourceOverride } from '../../../dataproduct/financial-performance.ts';
import { validateSourceChoice } from '../../../dataproduct/sources.ts';
import { ensureSemanticLoaded } from '../../../semantic/runtime.ts';
import { loadConfig, type EnvironmentTier } from '../../../lib/config/app-config.ts';
import { defaultGate, type MetricGate } from '../../../semantic/gate.ts';
import type { ToolManifest } from '../manifest.ts';

export const GetVarianceVsPlanInputSchema = z.object({
  companyCode: z.string().regex(/^[A-Za-z0-9_]{1,10}$/, 'Invalid company code'),
  fiscalYear: z.number().int().min(2000).max(2100),
  fiscalPeriod: z.string().regex(/^(0[1-9]|1[0-6])$/).optional(),
  metrics: z.array(MetricIdEnum).min(1).max(10),
  compareTo: PlanVersionEnum,
  source: z.string().regex(/^[A-Za-z][A-Za-z0-9_.-]{0,99}$/).optional()
}).strict();
export type GetVarianceVsPlanInput = z.infer<typeof GetVarianceVsPlanInputSchema>;

export const GetVarianceVsPlanOutputSchema = VarianceResultSchema;
export type GetVarianceVsPlanOutput = z.infer<typeof GetVarianceVsPlanOutputSchema>;

export function createGetVarianceVsPlanTool(
  source?: DataSourceOverride,
  gate?: { tier?: EnvironmentTier; registry?: MetricGate }
): ToolManifest<GetVarianceVsPlanInput, GetVarianceVsPlanOutput> {
  return {
    name: 'get_variance_vs_plan',
    version: '1.0.0',
    family: 'analytic',
    priority: 'P1',
    purpose: 'Compare actual results with a budget, forecast or scenario for one company and period (exact, per currency).',
    input: GetVarianceVsPlanInputSchema,
    output: GetVarianceVsPlanOutputSchema,
    permissions: ['FinanceAnalyst', 'FinanceManager', 'TenantAdmin'],
    risk: 'low',
    approval: 'never',
    idempotency: 'pure',
    timeoutMs: 15_000,
    retry: { max: 1, on: ['TRANSIENT', 'TOOL_TIMEOUT'] },
    dataClass: 'aggregate',
    digestFields: ['query', 'entries', 'provenance', 'converted'],
    audit: { action: 'TOOL_GET_VARIANCE_VS_PLAN', fields: ['query'] },
    failure: { userMessage: 'Unable to compare actuals with that plan version for the requested company and period.', recoverable: true },
    outputDigest: (o) => ({
      query: { entities: o.query.entities, fiscalYear: o.query.fiscalYear, periodFrom: o.query.periodFrom, periodTo: o.query.periodTo, compareTo: o.query.compareTo },
      entries: o.entries.map((e) => ({ key: e.key, currency: e.currency, metricId: e.metricId, label: e.label, actual: e.actual, plan: e.plan, variance: e.variance, variancePercent: e.variancePercent, missing: e.missing, isZeroDenominator: e.isZeroDenominator })),
      converted: o.converted,
      provenance: {
        actual: { sourceType: o.provenance.actual.sourceType, sourceSystem: o.provenance.actual.sourceSystem, dataVersion: o.provenance.actual.dataVersion, isSynthetic: o.provenance.actual.isSynthetic, freshness: o.provenance.actual.freshness, queryHash: o.provenance.actual.queryHash },
        plan: { sourceType: o.provenance.plan.sourceType, sourceSystem: o.provenance.plan.sourceSystem, dataVersion: o.provenance.plan.dataVersion, isSynthetic: o.provenance.plan.isSynthetic, freshness: o.provenance.plan.freshness, queryHash: o.provenance.plan.queryHash }
      }
    }),
    async execute(input, ctx: ExecutionContext, signal?: AbortSignal): Promise<GetVarianceVsPlanOutput> {
      await ensureSemanticLoaded();
      const tier = gate?.tier ?? loadConfig().tier;
      (gate?.registry ?? defaultGate()).assertExecutable(input.metrics, tier, ctx.organizationId);
      validateSourceChoice(ctx.organizationId, input.source, tier);
      const period = input.fiscalPeriod;
      return getVariance(
        {
          entities: [input.companyCode], fiscalYear: input.fiscalYear, periodFrom: period ?? '01', periodTo: period ?? '12',
          metrics: input.metrics, groupBy: ['company_code'], compareTo: input.compareTo
        },
        { tenant: ctx.organizationId, userId: ctx.userId, roles: ctx.userRoles, runCache: ctx.runCache, signal: signal ?? ctx.signal },
        { source, tier }
      );
    }
  };
}
