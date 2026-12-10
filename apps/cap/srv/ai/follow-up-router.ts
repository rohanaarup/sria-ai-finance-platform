/**
 * @deprecated G2-06 compatibility shim over the Governed Agent Runtime (`RunEngine`).
 *
 * Legacy keyword follow-up routing has been retired: every conversational
 * follow-up executes as a governed `RunEngine` run using `modify_dashboard` and
 * the validated `AgentGoal` pipeline (see ADR-010).
 */
import type { DashboardSpec, MetricId, WidgetType } from '@sria/contracts';
import type { Orchestrator } from './orchestrator.ts';
import type { ExecutionContext } from './tool-registry.ts';
import type { DashboardSpecCompiler } from '../dashboard/dashboard-spec-compiler.ts';
import { checkInjection } from './goal/injection-guard.ts';
import { parseFollowUpToOperations } from '../agent/skills/skill-registry.ts';
import { RunEngine } from '../agent/runtime/run-engine.ts';

export type FollowUpType =
  | 'PRESENTATION_ONLY'
  | 'DATA_CHANGING'
  | 'REFRESH'
  | 'UNSUPPORTED';

export interface FollowUpClassification {
  type: FollowUpType;
  reason: string;
  suggestedAction?: string;
  extractedParameters?: {
    preferredVisualType?: WidgetType;
    newTitle?: string;
    addMetrics?: MetricId[];
    newCompanyCode?: string;
    newPeriod?: string;
  };
}

export interface FollowUpExecutionResult {
  type: FollowUpType;
  spec?: DashboardSpec;
  reusedExistingData: boolean;
  message: string;
}

const LEGACY_UNSUPPORTED_RE =
  /\b(predict|forecast|stock price|ebitda|drop|delete from|select \*|union select|rm -rf)\b|<script|' or '1'='1|\b1=1\b/i;

/** @deprecated Use `RunEngine.startRun({ prompt, currentSpec, ctx })` instead. */
export class FollowUpRouter {
  private readonly _engine: RunEngine;

  constructor(
    _orchestrator?: Orchestrator,
    _compiler?: DashboardSpecCompiler,
    engine?: RunEngine
  ) {
    this._engine = engine ?? new RunEngine();
  }

  /** @deprecated Legacy inspection helper delegating to shared `parseFollowUpToOperations`. */
  classify(prompt: string): FollowUpClassification {
    const trimmed = prompt.trim();
    const inj = checkInjection(trimmed);
    if (inj.blocked || LEGACY_UNSUPPORTED_RE.test(trimmed)) {
      return {
        type: 'UNSUPPORTED',
        reason:
          'Follow-up requests for predictive forecasting, unapproved metrics, security bypasses, or database commands are not supported.'
      };
    }

    const lower = trimmed.toLowerCase();
    const addMetrics: MetricId[] = [];
    if (lower.includes('revenue')) addMetrics.push('total_revenue');
    if (lower.includes('expense') || lower.includes('cost')) addMetrics.push('total_expenses');
    if (lower.includes('net profit')) addMetrics.push('net_profit');
    if (lower.includes('profit margin') || lower.includes('margin')) addMetrics.push('profit_margin');

    const ccMatch = /(?:company|entity|code)\s*[:=#]?\s*(\d{4})/i.exec(trimmed);
    const periodMatch = /(?:period|p)\s*0?(\d{1,2})/i.exec(trimmed);

    const ops = parseFollowUpToOperations(trimmed);
    if (ops.length === 1 && ops[0]?.op === 'refresh' && /\b(refresh|reload|fetch latest|sync)\b/.test(lower)) {
      return {
        type: 'REFRESH',
        reason: 'User requested a data refresh for existing dashboard filters.',
        suggestedAction: 'Re-run governed metrics tool via RunEngine.'
      };
    }

    const setChart = ops.find((o) => o.op === 'set_chart_type');
    const rename = ops.find((o) => o.op === 'rename');
    if ((setChart || rename) && !addMetrics.length && !ccMatch && !periodMatch) {
      let preferredVisualType: WidgetType | undefined;
      if (setChart && setChart.op === 'set_chart_type') {
        preferredVisualType =
          setChart.chartType === 'area' || setChart.chartType === 'donut'
            ? 'line_chart'
            : (setChart.chartType as WidgetType);
      }
      return {
        type: 'PRESENTATION_ONLY',
        reason: 'Visual/layout adjustment via governed modify_dashboard tool (zero data retrieval).',
        extractedParameters: {
          ...(preferredVisualType ? { preferredVisualType } : {}),
          ...(rename && rename.op === 'rename' ? { newTitle: rename.title } : {})
        }
      };
    }

    if (addMetrics.length > 0 || ccMatch || periodMatch) {
      return {
        type: 'DATA_CHANGING',
        reason: 'Filter or metric change routed through governed data retrieval.',
        extractedParameters: {
          ...(addMetrics.length > 0 ? { addMetrics } : {}),
          ...(ccMatch ? { newCompanyCode: ccMatch[1] } : {}),
          ...(periodMatch ? { newPeriod: periodMatch[1]!.padStart(2, '0') } : {})
        }
      };
    }

    return {
      type: 'PRESENTATION_ONLY',
      reason: 'Routed to governed RunEngine.',
      extractedParameters: {}
    };
  }

  /**
   * Executes a conversational follow-up strictly through `RunEngine` (no client/legacy bypass).
   */
  async executeFollowUp(
    prompt: string,
    currentSpec: DashboardSpec,
    ctx: ExecutionContext
  ): Promise<FollowUpExecutionResult> {
    const view = await this._engine.startRun({
      prompt,
      currentSpec,
      ctx,
      sync: true
    });

    if (view.completionQuality === 'CONVERSATION' && view.finalAnswer) {
      // G2-16b: a greeting or general question is answered as conversation; it changes nothing on the open dashboard
      return { type: 'UNSUPPORTED', reusedExistingData: true, message: view.finalAnswer };
    }
    if (view.completionQuality === 'DECLINED' || view.goal?.['taskType'] === 'unsupported') {
      const rawMsg = view.finalAnswer || 'Follow-up request is not supported.';
      return {
        type: 'UNSUPPORTED',
        reusedExistingData: true,
        message: /not supported/i.test(rawMsg) ? rawMsg : `${rawMsg} (This request is not supported.)`
      };
    }

    if (view.state === 'FAILED') {
      throw new Error(view.failureReason || 'Follow-up run failed.');
    }

    const modifyResult = view.artifacts?.['modifyResult'] as
      | {
          reusedExistingData?: boolean;
          appliedOperations?: string[];
          summary?: string;
        }
      | undefined;

    const reused = modifyResult?.reusedExistingData ?? true;
    const ops = modifyResult?.appliedOperations ?? [];
    const type: FollowUpType = reused
      ? 'PRESENTATION_ONLY'
      : ops.includes('refresh')
        ? 'REFRESH'
        : 'DATA_CHANGING';

    return {
      type,
      spec: (view.dashboardSpec as DashboardSpec | null) ?? currentSpec,
      reusedExistingData: reused,
      message: modifyResult?.summary || view.finalAnswer || 'Follow-up applied via governed agent runtime.'
    };
  }
}
