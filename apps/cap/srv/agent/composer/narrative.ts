/**
 * Grounded Narrative Composer (G2-06, ADR-003, ADR-018).
 *
 * Receives ONLY allowlisted observed-result digests delimited as untrusted
 * `<data>` blocks and composes a user-facing summary. Verifies every numeric
 * token against observed outputs (`verifyNumericGrounding`); regenerates at
 * most once on failure, then falls back to a deterministic summary with zero
 * ungrounded numbers.
 */
import type {
  AgentGoal,
  AnalyzeTrendResult,
  ComparisonResult,
  ExplainVarianceResult,
  ProvenanceV2,
  ReportDocument
} from '@sria/contracts';
import type { LLMGateway } from '../../ai/gateway/llm-gateway.ts';
import { getGateway } from '../../ai/gateway/index.ts';
import { LLMError } from '../../ai/gateway/types.ts';
import { loadPrompt } from '../../ai/prompts/registry.ts';
import { neutralizeUserText } from '../../ai/goal/injection-guard.ts';
import { BudgetTracker } from '../runtime/budgets.ts';
import {
  buildAllowedNumberSet,
  verifyNumericGrounding,
  type GroundingMetricInput
} from './grounding-verifier.ts';

export interface ObservedMetricRow extends GroundingMetricInput {
  companyCode: string;
  fiscalYear: number;
  fiscalPeriod?: string;
  metricId: string;
  label: string;
  value: number;
  formattedValue: string;
  currency: string;
  dataState?: string;
  metricVersion?: string;
  isSynthetic: boolean;
  recordCount: number;
}

export interface ComposeInput {
  goal?: AgentGoal | null;
  rows: readonly ObservedMetricRow[];
  comparisons?: readonly ComparisonResult[];
  variances?: readonly ExplainVarianceResult[];
  trends?: readonly AnalyzeTrendResult[];
  reports?: readonly ReportDocument[];
  extraDigests?: readonly Record<string, unknown>[];
  directNotes?: readonly string[];
  provenances?: readonly ProvenanceV2[];
  qualityWarnings: readonly string[];
  ctx: { tenant: string; userId: string; runId: string };
  budgets: BudgetTracker;
  signal?: AbortSignal;
  useModel?: boolean;
  citeProvenance?: boolean;
}

export interface ComposeResult {
  text: string;
  grounded: boolean;
  source: 'model' | 'deterministic_fallback' | 'declined';
  regenerations: number;
}

export function buildDeterministicSummary(
  rows: readonly ObservedMetricRow[],
  qualityWarnings: readonly string[] = [],
  extra: {
    comparisons?: readonly ComparisonResult[];
    variances?: readonly ExplainVarianceResult[];
    trends?: readonly AnalyzeTrendResult[];
    reports?: readonly ReportDocument[];
    directNotes?: readonly string[];
    provenances?: readonly ProvenanceV2[];
    citeProvenance?: boolean;
  } = {}
): string {
  const parts: string[] = [];

  if (extra.directNotes?.length) {
    parts.push(...extra.directNotes);
  }

  for (const c of extra.comparisons ?? []) {
    const items = c.rows
      .map((r) => `${r.label}: ${c.baselineLabel} ${r.baselineText} vs ${c.targetLabel} ${r.targetText} (delta ${r.absoluteDeltaText}, ${r.percentChangeText})`)
      .join('; ');
    parts.push(
      `${c.baselineLabel} vs ${c.targetLabel}${c.fiscalYear ? ` (FY ${c.fiscalYear})` : ''}: ${items}.${c.isSynthetic ? ' Source: synthetic test fixtures.' : ''}`
    );
  }

  for (const v of extra.variances ?? []) {
    parts.push(v.narrative);
  }

  for (const t of extra.trends ?? []) {
    parts.push(
      `Company ${t.entity} ${t.metricLabel} (FY ${t.fiscalYear}): trend ${t.direction}, avg ${t.average ?? 'N/A'}, range ${t.min ?? 'N/A'}–${t.max ?? 'N/A'} (${t.points.length} periods).${t.isSynthetic ? ' Source: synthetic test fixtures.' : ''}`
    );
  }

  for (const rep of extra.reports ?? []) {
    parts.push(`${rep.title}: ${rep.summary}`);
  }

  if (rows.length > 0 && !(extra.comparisons?.length || extra.variances?.length)) {
    const byScope = new Map<string, ObservedMetricRow[]>();
    for (const r of rows) {
      const key = `${r.companyCode}|${r.fiscalYear}|${r.fiscalPeriod ?? ''}`;
      const list = byScope.get(key) ?? [];
      list.push(r);
      byScope.set(key, list);
    }
    for (const [, group] of byScope) {
      const first = group[0]!;
      const periodPart = first.fiscalPeriod ? ` period ${first.fiscalPeriod}` : '';
      const metricsText = group.map((m) => `${m.label}: ${m.formattedValue}`).join(', ');
      parts.push(`Company ${first.companyCode} (FY ${first.fiscalYear}${periodPart}): ${metricsText}.`);
    }
    if (rows.some((r) => r.isSynthetic)) {
      parts.push('Source: synthetic test fixtures.');
    }
  }

  if (extra.citeProvenance && extra.provenances?.length) {
    const p = extra.provenances[0]!;
    const vers = Object.entries(p.metricVersions).map(([k, v]) => `${k}=${v}`).join(', ');
    parts.push(`Provenance: ${p.sourceSystem} (tier=${p.environmentTier}, retrieved=${p.retrievedAt}${vers ? `, versions=${vers}` : ''}).`);
  }

  if (parts.length === 0) {
    parts.push('No financial metric results were produced for this request.');
  }

  if (qualityWarnings.length > 0) {
    parts.push(`Caveats: ${qualityWarnings.join('; ')}.`);
  }
  return parts.join(' ');
}

export class NarrativeComposer {
  private readonly _gatewayOpt?: LLMGateway;

  constructor(gateway?: LLMGateway) {
    this._gatewayOpt = gateway;
  }

  async compose(params: ComposeInput): Promise<ComposeResult> {
    const {
      goal,
      rows,
      comparisons = [],
      variances = [],
      trends = [],
      reports = [],
      extraDigests = [],
      directNotes = [],
      provenances = [],
      qualityWarnings,
      ctx,
      budgets,
      signal,
      useModel = true,
      citeProvenance = true
    } = params;

    if (goal?.taskType === 'unsupported') {
      return {
        text: goal.unsupportedReason || 'This request is outside what the assistant can do.',
        grounded: true,
        source: 'declined',
        regenerations: 0
      };
    }

    const extraCtx = { comparisons, variances, trends, reports, directNotes, provenances, citeProvenance };
    const hasObserved =
      rows.length > 0 ||
      comparisons.length > 0 ||
      variances.length > 0 ||
      trends.length > 0 ||
      reports.length > 0 ||
      directNotes.length > 0;

    if (!hasObserved) {
      return {
        text: buildDeterministicSummary(rows, qualityWarnings, extraCtx),
        grounded: true,
        source: 'deterministic_fallback',
        regenerations: 0
      };
    }

    const allowedNumbers = buildAllowedNumberSet({ rows, comparisons, variances, trends, reports });
    const gw = this._gatewayOpt ?? getGateway();

    // Deterministic path for explain_metric, modify_dashboard, mock mode, or when model synthesis is off
    if (!useModel || gw.mode === 'mock') {
      const deterministic = buildDeterministicSummary(rows, qualityWarnings, extraCtx);
      return { text: deterministic, grounded: true, source: 'deterministic_fallback', regenerations: 0 };
    }

    // Build digest-only untrusted payload (zero raw rows, unlisted fields stripped by callers)
    const prompt0 = loadPrompt('response-summary');
    const digestPayload = JSON.stringify({
      metrics: rows.map((r) => ({
        companyCode: r.companyCode,
        fiscalYear: r.fiscalYear,
        fiscalPeriod: r.fiscalPeriod ?? null,
        metric: r.label,
        value: r.value,
        formatted: r.formattedValue,
        currency: r.currency,
        dataState: r.dataState,
        metricVersion: r.metricVersion
      })),
      comparisons: comparisons.map((c) => ({
        kind: c.kind,
        baseline: c.baselineLabel,
        target: c.targetLabel,
        currency: c.currency,
        rows: c.rows
      })),
      variances: variances.map((v) => ({
        entity: v.entity,
        metric: v.metricLabel,
        baselinePeriod: v.baselinePeriodLabel,
        targetPeriod: v.targetPeriodLabel,
        totalDelta: v.totalDelta,
        percentChange: v.percentChange,
        topDrivers: v.drivers.slice(0, 3)
      })),
      trends: trends.map((t) => ({
        entity: t.entity,
        metric: t.metricLabel,
        fiscalYear: t.fiscalYear,
        direction: t.direction,
        min: t.min,
        max: t.max,
        average: t.average
      })),
      extraDigests: extraDigests.slice(0, 5),
      qualityWarnings
    });

    const sanitizedDataBlock = `<data type="tool_output_digests">\n${neutralizeUserText(digestPayload)}\n</data>`;

    let regenerations = 0;
    let feedback = '';
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        budgets.checkTokensBeforeModelCall(600);
        const res = await gw.complete(
          {
            task: 'response_grounding',
            system: prompt0.template,
            promptId: prompt0.id,
            promptVersion: prompt0.version,
            promptHash: prompt0.hash,
            messages: [{ role: 'user', content: `${sanitizedDataBlock}${feedback}` }],
            temperature: 0,
            maxOutputTokens: 350,
            context: ctx,
            redaction: { allowedIdentifiers: rows.map((r) => r.companyCode) }
          },
          { signal }
        );
        budgets.checkAndRecordModelCall(res.usage.inputTokens + res.usage.outputTokens);

        const check = verifyNumericGrounding(res.text, allowedNumbers);
        // A redaction placeholder such as [AMOUNT_1] has no digits-only token, so the numeric check passes it. It must never be shown
        // to a user: treat it as a failed draft (regenerate once, then the deterministic summary).
        const hasPlaceholder = /\[(?:SECRET|EMAIL|IBAN|CARD|PHONE|AMOUNT|ID)_\d+\]/.test(res.text);
        if (check.grounded && !hasPlaceholder && res.text.trim()) {
          return { text: res.text.trim(), grounded: true, source: 'model', regenerations };
        }
        regenerations += 1;
        feedback = hasPlaceholder
          ? `\nYour previous draft contained a redaction placeholder in square brackets. Never write placeholders; only state numbers present in <data>.`
          : `\nYour previous draft contained ungrounded numbers (${check.ungroundedNumbers.join(', ')}). Only state numbers present in <data>.`;
      } catch (err) {
        if (err instanceof LLMError && err.code === 'ABORTED') throw err;
        break;
      }
    }

    const fallback = buildDeterministicSummary(rows, qualityWarnings, extraCtx);
    return { text: fallback, grounded: true, source: 'deterministic_fallback', regenerations };
  }
}

