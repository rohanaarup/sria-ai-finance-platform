/**
 * Grounded Responder Facade (G2-05 -> G2-06 compatibility wrapper).
 *
 * Delegates numeric grounding verification and narrative composition to the
 * shared G2-06 modules in `srv/agent/composer/{grounding-verifier,narrative}.ts`.
 */
import type { LLMGateway } from '../../ai/gateway/llm-gateway.ts';
import {
  extractNumericTokens,
  verifyNumericGrounding,
  type GroundingCheckResult
} from '../composer/grounding-verifier.ts';
import {
  NarrativeComposer,
  buildDeterministicSummary,
  type ComposeInput,
  type ComposeResult,
  type ObservedMetricRow
} from '../composer/narrative.ts';

export {
  extractNumericTokens,
  verifyNumericGrounding,
  buildDeterministicSummary,
  type GroundingCheckResult,
  type ObservedMetricRow,
  type ComposeInput,
  type ComposeResult
};

export function buildAllowedNumberSet(rows: readonly ObservedMetricRow[]): number[] {
  const nums = new Set<number>();
  for (const r of rows) {
    if (Number.isFinite(r.value)) nums.add(r.value);
    if (Number.isFinite(r.fiscalYear)) nums.add(r.fiscalYear);
    if (Number.isFinite(r.recordCount)) nums.add(r.recordCount);
    const co = Number(r.companyCode);
    if (r.companyCode && /^\d+$/.test(r.companyCode) && Number.isFinite(co)) nums.add(co);
    if (r.fiscalPeriod && /^\d+$/.test(r.fiscalPeriod)) nums.add(Number(r.fiscalPeriod));
  }
  return [...nums];
}

export class Responder {
  private readonly _composer: NarrativeComposer;

  constructor(gateway?: LLMGateway) {
    this._composer = new NarrativeComposer(gateway);
  }

  async compose(params: ComposeInput): Promise<ComposeResult> {
    return this._composer.compose(params);
  }
}
