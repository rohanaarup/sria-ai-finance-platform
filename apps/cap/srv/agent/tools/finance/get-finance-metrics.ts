/**
 * Approved Tool P0: get_finance_metrics (v2.0.0, §11 Manifest).
 *
 * Thin client of the FinancialPerformance data product (srv/dataproduct).
 * Validates metrics via Semantic Layer MetricGate, uses Decimal arithmetic only,
 * and returns digest-only normalized metrics + provenance v2 (never raw rows).
 */
import { z } from 'zod';
import { DataVersionEnum, MetricIdEnum, ProvenanceV2Schema } from '@sria/contracts';
import type { ProvenanceV2 } from '@sria/contracts';
import type { ExecutionContext } from '../../../ai/tool-registry.ts';
import { DataQualityError } from '../../../lib/finance/calculation-engine.ts';
import { getPerformance, legacyFetchRecords, DataProductError } from '../../../dataproduct/financial-performance.ts';
import { validateSourceChoice } from '../../../dataproduct/sources.ts';
import type { DataSourceOverride } from '../../../dataproduct/financial-performance.ts';
import { toApiNumber, toFixedString } from '../../../lib/finance/decimal.ts';
import { evaluateMetrics } from '../../../semantic/evaluate.ts';
import { getSemanticCatalog, ensureSemanticLoaded } from '../../../semantic/runtime.ts';
import { loadConfig, type EnvironmentTier } from '../../../lib/config/app-config.ts';
import { defaultGate, type MetricGate } from '../../../semantic/gate.ts';
import type { ToolManifest } from '../manifest.ts';

export const GetFinanceMetricsParamsSchema = z.object({
  companyCode: z.string().min(1, 'Company code is required').regex(/^[A-Za-z0-9_]{1,10}$/, 'Invalid company code'),
  fiscalYear: z.number().int().min(2000).max(2100),
  fiscalPeriod: z.string().regex(/^([0-1][0-9]|20\d{2}-[0-1][0-9])$/).optional(),
  metrics: z.array(MetricIdEnum).min(1, 'At least one allowlisted metric is required'),
  /** G2-14: which data version to read. Omitted means actual. A source that cannot serve it refuses. */
  dataVersion: DataVersionEnum.optional(),
  /** G2-14: a data source alias from list_data_sources. Validated against the caller's tenant; omitted means the tenant's default source. */
  source: z.string().regex(/^[A-Za-z][A-Za-z0-9_.-]{0,99}$/, 'Invalid source alias').optional()
}).strict();

export type GetFinanceMetricsParams = z.infer<typeof GetFinanceMetricsParamsSchema>;

export interface ComputedMetricValue {
  metricId: string;
  label: string;
  value: number;
  formattedValue: string;
  currency: string;
  isZeroDenominator?: boolean;
  dataState?: string;
  metricVersion?: string;
}

export interface ToolDataQuality {
  currency: string;
  recordCount: number;
  hasDuplicates: boolean;
  duplicateIds: string[];
}

export const GetFinanceMetricsResultSchema = z.object({
  companyCode: z.string(),
  fiscalYear: z.number().int(),
  fiscalPeriod: z.string().optional(),
  sourceType: z.enum(['mock', 's4hana', 'fabric', 'datasphere']),
  isSynthetic: z.boolean(),
  dataVersion: DataVersionEnum.optional(),
  recordCount: z.number().int().nonnegative(),
  calculatedAt: z.string(),
  metrics: z.array(z.object({
    metricId: z.string(),
    label: z.string(),
    value: z.number(),
    formattedValue: z.string(),
    currency: z.string(),
    isZeroDenominator: z.boolean().optional(),
    dataState: z.string().optional(),
    metricVersion: z.string().optional()
  })),
  dataQuality: z.object({
    currency: z.string(),
    recordCount: z.number().int().nonnegative(),
    hasDuplicates: z.boolean(),
    duplicateIds: z.array(z.string())
  }),
  provenance: ProvenanceV2Schema.optional()
});

export interface GetFinanceMetricsResult {
  companyCode: string;
  fiscalYear: number;
  fiscalPeriod?: string;
  sourceType: 'mock' | 's4hana' | 'fabric' | 'datasphere';
  isSynthetic: boolean;
  dataVersion?: 'actual' | 'budget' | 'forecast' | 'scenario';
  recordCount: number;
  calculatedAt: string;
  metrics: ComputedMetricValue[];
  dataQuality: ToolDataQuality;
  provenance?: ProvenanceV2;
}

export function createGetFinanceMetricsTool(
  source?: DataSourceOverride,
  gate?: { tier?: EnvironmentTier; registry?: MetricGate }
): ToolManifest<GetFinanceMetricsParams, GetFinanceMetricsResult> {
  return {
    name: 'get_finance_metrics',
    version: '2.1.0',
    family: 'finance',
    priority: 'P0',
    purpose: 'Retrieve authorized financial metrics calculated deterministically from governed postings.',
    input: GetFinanceMetricsParamsSchema,
    output: GetFinanceMetricsResultSchema,
    permissions: ['FinanceAnalyst', 'FinanceManager', 'TenantAdmin'],
    risk: 'low',
    approval: 'never',
    idempotency: 'pure',
    timeoutMs: 10_000,
    retry: { max: 2, on: ['TRANSIENT', 'TOOL_TIMEOUT'] },
    dataClass: 'aggregate',
    digestFields: [
      'companyCode',
      'fiscalYear',
      'fiscalPeriod',
      'sourceType',
      'isSynthetic',
      'dataVersion',
      'recordCount',
      'calculatedAt',
      'metrics',
      'dataQuality',
      'provenance'
    ],
    audit: {
      action: 'TOOL_GET_FINANCE_METRICS',
      fields: ['companyCode', 'fiscalYear', 'fiscalPeriod', 'recordCount', 'sourceType', 'isSynthetic']
    },
    failure: {
      userMessage: 'Unable to retrieve authorized financial metrics for the requested company and period.',
      recoverable: true
    },
    outputDigest: (r: GetFinanceMetricsResult) => ({
      companyCode: r.companyCode,
      fiscalYear: r.fiscalYear,
      ...(r.fiscalPeriod ? { fiscalPeriod: r.fiscalPeriod } : {}),
      sourceType: r.sourceType,
      isSynthetic: r.isSynthetic,
      ...(r.dataVersion ? { dataVersion: r.dataVersion } : {}),
      recordCount: r.recordCount,
      calculatedAt: r.calculatedAt,
      metrics: r.metrics.map((m) => ({
        metricId: m.metricId,
        label: m.label,
        value: m.value,
        formattedValue: m.formattedValue,
        currency: m.currency,
        dataState: m.dataState,
        metricVersion: m.metricVersion,
        ...(m.isZeroDenominator !== undefined ? { isZeroDenominator: m.isZeroDenominator } : {})
      })),
      dataQuality: r.dataQuality,
      ...(r.provenance ? {
        provenance: {
          sourceSystem: r.provenance.sourceSystem,
          queryHash: r.provenance.queryHash,
          qualityFlags: r.provenance.qualityFlags,
          environmentTier: r.provenance.environmentTier,
          freshness: r.provenance.freshness,
          metricVersions: r.provenance.metricVersions
        }
      } : {})
    }),
    async execute(params: GetFinanceMetricsParams, ctx: ExecutionContext, signal?: AbortSignal): Promise<GetFinanceMetricsResult> {
      await ensureSemanticLoaded();
      const tier = gate?.tier ?? loadConfig().tier;
      (gate?.registry ?? defaultGate()).assertExecutable(params.metrics, tier, ctx.organizationId);
      const period = params.fiscalPeriod ? params.fiscalPeriod.slice(-2) : undefined;
      const currencyOf = (c: string) => new Intl.NumberFormat('en-US', { style: 'currency', currency: c === 'XXX' ? 'USD' : c });

      validateSourceChoice(ctx.organizationId, params.source, tier);
      if (!loadConfig().dataProduct) {
        if (params.dataVersion && params.dataVersion !== 'actual') throw new DataProductError('BAD_QUERY', `The data version "${params.dataVersion}" needs the data product, which is switched off.`);
        return legacyExecute(params, ctx, tier, period, source);
      }

      const result = await getPerformance(
        {
          entities: [params.companyCode],
          fiscalYear: params.fiscalYear,
          periodFrom: period ?? '01',
          periodTo: period ?? '16',
          metrics: params.metrics,
          groupBy: ['company_code'],
          ...(params.dataVersion ? { dataVersion: params.dataVersion } : {})
        },
        { tenant: ctx.organizationId, userId: ctx.userId, roles: ctx.userRoles, runCache: ctx.runCache, signal: signal ?? ctx.signal },
        { source, tier }
      );

      if (result.groups.length > 1) {
        throw new DataQualityError(
          'MIXED_CURRENCIES',
          `Company ${params.companyCode} has postings in ${result.currencies.join(', ')}. Figures are available per currency but are not converted into one total.`
        );
      }
      const group = result.groups[0]!;
      const metricList: ComputedMetricValue[] = group.metrics.map((m) => {
        const pct = m.unit === 'PERCENT';
        return {
          metricId: m.metricId,
          label: m.label,
          value: m.value,
          formattedValue: pct ? `${m.valueText}%` : currencyOf(group.currency).format(m.value),
          currency: pct ? 'PCT' : (group.currency === 'XXX' ? 'USD' : group.currency),
          ...(pct ? { isZeroDenominator: m.isZeroDenominator } : {}),
          dataState: m.dataState,
          metricVersion: m.metricVersion
        };
      });
      const flags = result.provenance.qualityFlags;
      return {
        companyCode: params.companyCode,
        fiscalYear: params.fiscalYear,
        ...(params.fiscalPeriod ? { fiscalPeriod: params.fiscalPeriod } : {}),
        sourceType: result.provenance.sourceType,
        isSynthetic: result.provenance.isSynthetic,
        dataVersion: result.provenance.dataVersion,
        recordCount: result.provenance.recordCount,
        calculatedAt: result.provenance.retrievedAt,
        metrics: metricList,
        dataQuality: {
          currency: group.currency === 'XXX' ? 'USD' : group.currency,
          recordCount: result.provenance.recordCount,
          hasDuplicates: flags.some((f) => f.code === 'DUPLICATE_POSTING_KEY'),
          duplicateIds: flags.filter((f) => f.code === 'DUPLICATE_POSTING_KEY').map((f) => f.message.split(' ')[2]!)
        },
        provenance: result.provenance
      };
    }
  };
}

async function legacyExecute(
  params: GetFinanceMetricsParams,
  ctx: ExecutionContext,
  tier: EnvironmentTier,
  period: string | undefined,
  source?: DataSourceOverride
): Promise<GetFinanceMetricsResult> {
  const { records, caps } = await legacyFetchRecords(
    { companyCode: params.companyCode, fiscalYear: params.fiscalYear, fiscalPeriod: period },
    { tenant: ctx.organizationId, userId: ctx.userId },
    source
  );
  const ev = evaluateMetrics(records, getSemanticCatalog(), params.metrics, {
    tier,
    tenant: ctx.organizationId,
    companyCode: params.companyCode,
    fiscalPeriod: period
  });
  const fmt = new Intl.NumberFormat('en-US', { style: 'currency', currency: ev.currency });
  return {
    companyCode: params.companyCode,
    fiscalYear: params.fiscalYear,
    ...(params.fiscalPeriod ? { fiscalPeriod: params.fiscalPeriod } : {}),
    sourceType: caps.sourceType,
    isSynthetic: caps.isSynthetic,
    recordCount: records.length,
    calculatedAt: new Date().toISOString(),
    metrics: params.metrics.map((id) => {
      const r = ev.results.get(id)!;
      const pct = r.unit === 'PERCENT';
      return {
        metricId: id,
        label: r.label,
        value: toApiNumber(r.value),
        formattedValue: pct ? `${toFixedString(r.value, r.decimals)}%` : fmt.format(toApiNumber(r.value)),
        currency: pct ? 'PCT' : ev.currency,
        ...(pct ? { isZeroDenominator: r.isZeroDenominator } : {}),
        dataState: r.dataState,
        metricVersion: r.metricVersion
      };
    }),
    dataQuality: { currency: ev.currency, recordCount: records.length, hasDuplicates: ev.hasDuplicates, duplicateIds: ev.duplicateIds }
  };
}
