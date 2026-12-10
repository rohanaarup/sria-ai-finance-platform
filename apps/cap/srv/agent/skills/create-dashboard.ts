/**
 * create_dashboard Skill (G2-05).
 *
 * Bridges verified `get_finance_metrics` tool outputs into:
 *  - A deterministic, schema-valid `DashboardSpec` via `DashboardSpecCompiler`
 *  - Normalized `ObservedMetricRow[]` for `Responder` numeric grounding checks
 *
 * Preserves full numeric parity with the legacy Orchestrator dashboard path.
 */
import type {
  AgentGoal,
  DashboardRequest,
  DashboardSpec,
  MetricId,
  MetricResult,
  ProvenanceMetadata
} from '@sria/contracts';
import type { GetFinanceMetricsResult } from '../../ai/tools/get-finance-metrics.ts';
import { DashboardSpecCompiler } from '../../dashboard/dashboard-spec-compiler.ts';
import { redact } from '../../ai/gateway/redaction.ts';
import type { ObservedMetricRow } from '../runtime/responder.ts';

export interface CreateDashboardSkillInput {
  organizationId: string;
  userId: string;
  request?: DashboardRequest;
  goal?: AgentGoal | null;
  prompt?: string;
  toolResults: GetFinanceMetricsResult[];
  preferredTitle?: string;
}

export function extractObservedMetricRows(toolResults: readonly GetFinanceMetricsResult[]): ObservedMetricRow[] {
  const rows: ObservedMetricRow[] = [];
  for (const r of toolResults) {
    if (!r || !Array.isArray(r.metrics)) continue;
    for (const m of r.metrics) {
      rows.push({
        companyCode: r.companyCode,
        fiscalYear: r.fiscalYear,
        ...(r.fiscalPeriod ? { fiscalPeriod: r.fiscalPeriod } : {}),
        metricId: m.metricId,
        label: m.label,
        value: m.value,
        formattedValue: m.formattedValue,
        currency: m.currency,
        dataState: m.dataState,
        metricVersion: m.metricVersion,
        isSynthetic: r.isSynthetic,
        recordCount: r.recordCount
      });
    }
  }
  return rows;
}

export function collectQualityWarnings(toolResults: readonly GetFinanceMetricsResult[]): string[] {
  const warnings = new Set<string>();
  for (const r of toolResults) {
    if (!r?.provenance?.qualityFlags) continue;
    for (const f of r.provenance.qualityFlags) {
      if (f.severity === 'warning' || f.code === 'SYNTHETIC_DATA' || f.code === 'ZERO_DENOMINATOR' || f.code === 'CURRENCY_MIX') {
        warnings.add(f.message);
      }
    }
  }
  return [...warnings];
}

export function compileDashboardFromToolResults(input: CreateDashboardSkillInput): DashboardSpec {
  const { organizationId, userId, request, goal, prompt, toolResults, preferredTitle } = input;
  const compiler = new DashboardSpecCompiler();

  const first = toolResults[0];
  if (!first) {
    throw new Error('[create_dashboard] Cannot compile dashboard without tool results.');
  }

  const appliedFilters: Record<string, unknown> = request?.filters
    ? { ...request.filters }
    : {
        companyCode: goal?.entities?.[0] || first.companyCode,
        fiscalYear: goal?.period?.fiscalYear ?? first.fiscalYear,
        ...(goal?.period?.periodFrom || first.fiscalPeriod
          ? { periodFrom: goal?.period?.periodFrom ?? first.fiscalPeriod }
          : {}),
        ...(goal?.period?.periodTo ? { periodTo: goal.period.periodTo } : {})
      };

  const baseProvenance: ProvenanceMetadata = {
    sourceType: first.sourceType,
    sourceSystem: first.provenance?.sourceSystem ?? (first.sourceType === 'mock' ? 'SyntheticFixtureProvider' : 'SAP_S4HANA'),
    retrievedAt: first.calculatedAt || new Date().toISOString(),
    calculationVersion: '1.0.0',
    appliedFilters,
    isSynthetic: toolResults.some((r) => r.isSynthetic),
    ...(first.provenance ? { v2: first.provenance } : {})
  };

  const metricResults: MetricResult[] = [];
  const metricIdSet = new Set<MetricId>();

  for (const r of toolResults) {
    const rowProv: ProvenanceMetadata = {
      sourceType: r.sourceType,
      sourceSystem: r.provenance?.sourceSystem ?? (r.sourceType === 'mock' ? 'SyntheticFixtureProvider' : 'SAP_S4HANA'),
      retrievedAt: r.calculatedAt || baseProvenance.retrievedAt,
      calculationVersion: '1.0.0',
      appliedFilters: {
        companyCode: r.companyCode,
        fiscalYear: r.fiscalYear,
        ...(r.fiscalPeriod ? { fiscalPeriod: r.fiscalPeriod } : {})
      },
      isSynthetic: r.isSynthetic,
      ...(r.provenance ? { v2: r.provenance } : {})
    };

    for (const m of r.metrics) {
      metricIdSet.add(m.metricId as MetricId);
      metricResults.push({
        metricId: m.metricId as MetricId,
        label: m.label,
        value: m.value,
        formattedValue: m.formattedValue,
        currency: m.currency || 'USD',
        ...(toolResults.length > 1 ? { dimensionKey: 'company_code' as const, dimensionValue: r.companyCode } : {}),
        ...(m.isZeroDenominator !== undefined ? { isZeroDenominator: m.isZeroDenominator } : {}),
        provenance: rowProv
      });
    }
  }

  const effectiveRequest: DashboardRequest = request ?? {
    version: '1.0',
    organizationId,
    userId,
    rawPrompt: prompt || goal?.rationale || 'Create finance dashboard',
    metricIds: metricIdSet.size > 0 ? [...metricIdSet] : ['total_revenue'],
    dimensions: ['month'],
    filters: {
      companyCode: (appliedFilters.companyCode as string) || first.companyCode,
      fiscalYear: Number(appliedFilters.fiscalYear ?? first.fiscalYear),
      ...(appliedFilters.periodFrom ? { periodFrom: String(appliedFilters.periodFrom) } : {}),
      ...(appliedFilters.periodTo ? { periodTo: String(appliedFilters.periodTo) } : {})
    }
  };

  return compiler.compile(effectiveRequest, metricResults, baseProvenance, {
    ...(preferredTitle ? { title: preferredTitle } : {}),
    // The description is stored and returned with the dashboard, so it carries the REDACTED prompt (G2-16 redaction audit):
    // e-mails, phone numbers, account numbers, amounts and secrets typed by the user never reach the stored spec.
    ...(prompt ? { description: `Generated from prompt: "${redact(prompt).text}". Computed deterministically with full provenance.` } : {})
  });
}
