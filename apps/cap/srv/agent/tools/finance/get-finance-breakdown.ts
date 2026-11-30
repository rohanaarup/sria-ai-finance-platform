/**
 * Approved Tool P1: get_finance_breakdown (§11 Manifest).
 *
 * Computes metric contribution breakdown across an approved dimension
 * (`business_unit`, `fiscal_period`, `company_code`) via `getPerformance`
 * using Decimal arithmetic (ROUND_HALF_UP). Never mixes currencies.
 */
import { z } from 'zod';
import {
  BreakdownSliceSchema,
  MetricIdEnum,
  ProvenanceV2Schema,
  type BreakdownSlice
} from '@sria/contracts';
import type { ExecutionContext } from '../../../ai/tool-registry.ts';
import { getPerformance, type DataSourceOverride } from '../../../dataproduct/financial-performance.ts';
import { dec, toApiNumber, toFixedString } from '../../../lib/finance/decimal.ts';
import { ensureSemanticLoaded } from '../../../semantic/runtime.ts';
import { loadConfig, type EnvironmentTier } from '../../../lib/config/app-config.ts';
import { defaultGate, type MetricGate } from '../../../semantic/gate.ts';
import type { ToolManifest } from '../manifest.ts';

export const GetFinanceBreakdownInputSchema = z.object({
  companyCode: z.string().min(1).regex(/^[A-Za-z0-9_]{1,10}$/, 'Invalid company code'),
  fiscalYear: z.number().int().min(2000).max(2100),
  periodFrom: z.string().regex(/^(0[1-9]|1[0-6])$/).default('01'),
  periodTo: z.string().regex(/^(0[1-9]|1[0-6])$/).default('12'),
  groupBy: z.enum(['business_unit', 'fiscal_period', 'company_code']),
  metrics: z.array(MetricIdEnum).min(1)
}).strict();

export type GetFinanceBreakdownInput = z.infer<typeof GetFinanceBreakdownInputSchema>;

export const GetFinanceBreakdownOutputSchema = z.object({
  companyCode: z.string(),
  fiscalYear: z.number().int(),
  groupBy: z.enum(['business_unit', 'fiscal_period', 'company_code']),
  slices: z.array(BreakdownSliceSchema),
  isSynthetic: z.boolean(),
  provenance: ProvenanceV2Schema
});
export type GetFinanceBreakdownOutput = z.infer<typeof GetFinanceBreakdownOutputSchema>;

export function createGetFinanceBreakdownTool(
  source?: DataSourceOverride,
  gate?: { tier?: EnvironmentTier; registry?: MetricGate }
): ToolManifest<GetFinanceBreakdownInput, GetFinanceBreakdownOutput> {
  return {
    name: 'get_finance_breakdown',
    version: '1.0.0',
    family: 'finance',
    priority: 'P1',
    purpose: 'Break down authorized financial metrics by business unit, fiscal period, or company code with contribution shares.',
    input: GetFinanceBreakdownInputSchema,
    output: GetFinanceBreakdownOutputSchema,
    permissions: ['FinanceAnalyst', 'FinanceManager', 'TenantAdmin'],
    risk: 'low',
    approval: 'never',
    idempotency: 'pure',
    timeoutMs: 10_000,
    retry: { max: 2, on: ['TRANSIENT', 'TOOL_TIMEOUT'] },
    dataClass: 'aggregate',
    digestFields: ['companyCode', 'fiscalYear', 'groupBy', 'slices', 'isSynthetic', 'provenance'],
    audit: {
      action: 'TOOL_GET_FINANCE_BREAKDOWN',
      fields: ['companyCode', 'fiscalYear', 'groupBy', 'isSynthetic']
    },
    failure: {
      userMessage: 'Unable to compute the dimensional breakdown for the requested scope.',
      recoverable: true
    },
    outputDigest: (o) => ({
      companyCode: o.companyCode,
      fiscalYear: o.fiscalYear,
      groupBy: o.groupBy,
      slices: o.slices,
      isSynthetic: o.isSynthetic,
      provenance: {
        sourceSystem: o.provenance.sourceSystem,
        queryHash: o.provenance.queryHash,
        environmentTier: o.provenance.environmentTier,
        freshness: o.provenance.freshness,
        qualityFlags: o.provenance.qualityFlags
      }
    }),
    async execute(input, ctx: ExecutionContext, signal: AbortSignal) {
      await ensureSemanticLoaded();
      const tier = gate?.tier ?? loadConfig().tier;
      (gate?.registry ?? defaultGate()).assertExecutable(input.metrics, tier, ctx.organizationId);

      const res = await getPerformance(
        {
          entities: [input.companyCode],
          fiscalYear: input.fiscalYear,
          periodFrom: input.periodFrom,
          periodTo: input.periodTo,
          metrics: input.metrics,
          groupBy: [input.groupBy]
        },
        { tenant: ctx.organizationId, userId: ctx.userId, roles: ctx.userRoles, runCache: ctx.runCache, signal },
        { source, tier }
      );

      // Compute currency-scoped totals in Decimal for contribution percentages (no cross-currency summing)
      const totalsByCurrencyAndMetric = new Map<string, ReturnType<typeof dec>>();
      for (const g of res.groups) {
        for (const m of g.metrics) {
          if (m.unit !== 'CURRENCY') continue;
          const k = `${g.currency}|${m.metricId}`;
          const prev = totalsByCurrencyAndMetric.get(k) ?? dec(0);
          totalsByCurrencyAndMetric.set(k, prev.plus(dec(m.valueText || m.value)));
        }
      }

      const slices: BreakdownSlice[] = res.groups.map((g) => {
        const rawKey =
          input.groupBy === 'business_unit'
            ? g.key.businessUnit ?? 'UNASSIGNED'
            : input.groupBy === 'fiscal_period'
              ? g.key.fiscalPeriod ?? 'ALL'
              : g.key.companyCode ?? input.companyCode;
        return {
          dimensionKey: input.groupBy,
          dimensionValue: rawKey,
          currency: g.currency,
          recordCount: g.recordCount,
          metrics: g.metrics.map((m) => {
            let sharePercent: number | null = null;
            if (m.unit === 'CURRENCY') {
              const totalDec = totalsByCurrencyAndMetric.get(`${g.currency}|${m.metricId}`) ?? dec(0);
              if (!totalDec.isZero()) {
                const shareDec = dec(m.valueText || m.value).div(totalDec).times(100);
                sharePercent = toApiNumber(dec(toFixedString(shareDec, 2)));
              }
            }
            return {
              metricId: m.metricId,
              label: m.label,
              value: m.value,
              valueText: m.valueText,
              unit: m.unit,
              sharePercent,
              metricVersion: m.metricVersion
            };
          })
        };
      });

      slices.sort((a, b) => a.dimensionValue.localeCompare(b.dimensionValue));

      return {
        companyCode: input.companyCode,
        fiscalYear: input.fiscalYear,
        groupBy: input.groupBy,
        slices,
        isSynthetic: res.provenance.isSynthetic,
        provenance: res.provenance
      };
    }
  };
}
