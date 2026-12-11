/**
 * Run engine step and record helpers (G2-19 split of run-engine.ts).
 * Responsibility: free functions that read or write one run's step state, audit rows and tool-outcome capture. None of them uses engine state.
 * Size ceiling: 300 lines.
 */
import {
  randomUUID
} from 'node:crypto';
import type {
  AgentPlan,
  AnalyzeTrendResult,
  ComparisonResult,
  DashboardSpec,
  ExplainVarianceResult,
  PlanStep,
  ProvenanceV2,
  ReportDocument,
  RunFailureCode
} from '@sria/contracts';
import {
  type ExecutionContext
} from '../../ai/tool-registry.ts';
import type {
  GetFinanceMetricsResult
} from '../../ai/tools/get-finance-metrics.ts';
import {
  redactUnknown
} from '../events/event-bus.ts';
import {
  canonicalJson
} from './idempotency.ts';
import {
  runDb
} from './db-helper.ts';
import {
  type InternalRunRecord,
  type StoredStepState,
  sha256Hex,
  deterministicUuid
} from './run-engine-types.ts';

export function checkAbortedOrWallClock(record: InternalRunRecord, signal: AbortSignal): void {
  if (signal.aborted) {
    const cancelErr = new Error(
      signal.reason instanceof Error ? signal.reason.message : 'Run cancelled by user.'
    );
    (cancelErr as any).isCancelled = true;
    throw cancelErr;
  }
  record.budgets.checkWallClock();
}

export function mapReasonCodeToFailureCode(reasonCode: string): RunFailureCode {
  if (reasonCode.startsWith('BUDGET_')) return reasonCode as RunFailureCode;
  if (reasonCode === 'TOOL_TIMEOUT') return 'TOOL_TIMEOUT';
  if (reasonCode === 'AUTHZ_DENIED' || reasonCode === 'ACCESS_DENIED' || reasonCode === 'AUTH') return 'AUTHZ_DENIED';
  if (reasonCode === 'VALIDATION_ERROR') return 'VALIDATION_ERROR';
  if (reasonCode.includes('TOOL') || reasonCode.includes('EMPTY')) return 'TOOL_ERROR';
  return 'UNRECOVERABLE';
}

export function assertContext(ctx: ExecutionContext): void {
  if (!ctx.organizationId?.trim()) {
    throw new Error('Missing verified organizationId in ExecutionContext.');
  }
  if (!ctx.userId?.trim()) {
    throw new Error('Missing verified userId in ExecutionContext.');
  }
}

export function initializeStepStates(
  plan: AgentPlan,
  _tenantId: string,
  _runId: string
): StoredStepState[] {
  return plan.steps.map((s) => ({
    stepId: s.stepId,
    stepNumber: s.stepNumber,
    revision: plan.revision,
    tool: s.tool,
    purpose: s.purpose,
    args: s.args,
    idempotencyKey: '',
    status: 'PENDING',
    attempt: 0,
    durationMs: null,
    errorCode: null,
    errorMessage: null,
    verdict: null,
    verdictReason: null,
    outputDigest: null
  }));
}

export function ensureStepState(
  record: InternalRunRecord,
  step: PlanStep,
  revision: number
): StoredStepState {
  let existing = record.steps.find(
    (s) => s.stepId === step.stepId && s.revision === revision
  );
  if (!existing) {
    existing = {
      stepId: step.stepId,
      stepNumber: step.stepNumber,
      revision,
      tool: step.tool,
      purpose: step.purpose,
      args: step.args,
      idempotencyKey: '',
      status: 'PENDING',
      attempt: 0,
      durationMs: null,
      errorCode: null,
      errorMessage: null,
      verdict: null,
      verdictReason: null,
      outputDigest: null
    };
    record.steps.push(existing);
  }
  return existing;
}

// ─── Persistence ────────────────────────────────────────────────────────────

export async function persistStep(
  runId: string,
  tenantId: string,
  st: StoredStepState
): Promise<void> {
  const rowId = deterministicUuid(`${runId}:${st.revision}:${st.stepId}`);
  const idempKey =
    st.idempotencyKey || sha256Hex(`${runId}:${st.stepId}:${st.tool}:${canonicalJson(st.args)}`);
  st.idempotencyKey = idempKey;

  await runDb(async (db) => {
    const existing = await db.run(
      SELECT.from('sria.finance.AgentSteps').columns('ID').where({ ID: rowId }).limit(1)
    );
    const rowData = {
      run_ID: runId,
      tenantId,
      stepId: st.stepId,
      stepNumber: st.stepNumber,
      revision: st.revision,
      tool: st.tool,
      purpose: st.purpose.slice(0, 400),
      argsJson: JSON.stringify(redactUnknown(st.args)),
      idempotencyKey: idempKey,
      status: st.status,
      attempt: st.attempt,
      durationMs: st.durationMs,
      errorCode: st.errorCode,
      errorMessage: st.errorMessage ? st.errorMessage.slice(0, 500) : null,
      outputDigestJson: st.outputDigest ? JSON.stringify(st.outputDigest) : null,
      verdict: st.verdict,
      verdictReason: st.verdictReason ? st.verdictReason.slice(0, 400) : null
    };
    if (existing && existing.length > 0) {
      await db.run(UPDATE('sria.finance.AgentSteps').set(rowData).where({ ID: rowId }));
    } else {
      await db.run(INSERT.into('sria.finance.AgentSteps').entries({ ID: rowId, ...rowData }));
    }
  });
}

export async function writeAudit(
  organizationId: string,
  userId: string,
  action: string,
  targetId: string,
  details: Record<string, unknown>
): Promise<void> {
  await runDb(async (db) => {
    await db.run(
      INSERT.into('sria.finance.AuditEvents').entries({
        ID: randomUUID(),
        organizationId,
        workspaceId: 'agent-runtime',
        userId,
        action,
        targetId,
        sourceSystem: 'AgentRuntime',
        metricVersion: 'g2-05',
        details: JSON.stringify(redactUnknown(details)).slice(0, 1000)
      })
    );
  });
}

export function captureToolOutcome(record: InternalRunRecord, toolName: string, result: unknown): void {
  const r = result as Record<string, any>;
  switch (toolName) {
    case 'get_finance_metrics':
      record.toolResults.push(result as GetFinanceMetricsResult);
      if (r.provenance) record.provenances.push(r.provenance as ProvenanceV2);
      return;
    case 'compare_entities':
    case 'compare_periods':
      record.comparisons.push(result as ComparisonResult);
      record.artifacts.comparison = result;
      if (Array.isArray(r.provenances)) {
        for (const p of r.provenances) record.provenances.push(p as ProvenanceV2);
      }
      return;
    case 'explain_variance':
      record.variances.push(result as ExplainVarianceResult);
      record.artifacts.variance = result;
      return;
    case 'analyze_trend':
      record.trends.push(result as AnalyzeTrendResult);
      record.artifacts.trend = result;
      return;
    case 'get_finance_breakdown':
      record.artifacts.breakdown = result;
      if (r.provenance) record.provenances.push(r.provenance as ProvenanceV2);
      return;
    case 'detect_anomalies':
      record.artifacts.anomalies = result;
      return;
    case 'build_report':
      record.reports.push(result as ReportDocument);
      record.artifacts.report = result;
      if (r.provenance) record.provenances.push(r.provenance as ProvenanceV2);
      return;
    case 'export_report':
      record.artifacts.export = result;
      return;
    case 'get_metric_definition':
      record.artifacts.metricDefinition = result;
      if (typeof r.explanation === 'string' && r.explanation.length > 0) {
        record.directNotes.push(r.explanation);
      }
      return;
    case 'search_glossary':
      record.artifacts.glossary = result;
      if (typeof r.exactResolution?.message === 'string' && r.exactResolution.message.length > 0) {
        record.directNotes.push(r.exactResolution.message);
      }
      return;
    case 'get_data_provenance':
      record.artifacts.provenance = result;
      if (r.provenance) record.provenances.push(r.provenance as ProvenanceV2);
      if (typeof r.citation === 'string' && r.citation.length > 0) {
        record.directNotes.push(r.citation);
      }
      return;
    case 'create_dashboard':
      if (r.dashboardSpec) record.dashboardSpec = r.dashboardSpec as DashboardSpec;
      record.artifacts.createDashboard = result;
      return;
    case 'modify_dashboard':
      if (r.dashboardSpec) record.dashboardSpec = r.dashboardSpec as DashboardSpec;
      record.artifacts.modifyResult = result;
      if (typeof r.summary === 'string' && r.summary.length > 0) {
        record.directNotes.push(r.summary);
      }
      return;
    case 'save_dashboard':
    case 'reopen_dashboard':
    case 'refresh_dashboard':
      if (r.dashboardSpec) record.dashboardSpec = r.dashboardSpec as DashboardSpec;
      record.artifacts.dashboardAction = result;
      if (typeof r.summary === 'string' && r.summary.length > 0) {
        record.directNotes.push(r.summary);
      }
      return;
    case 'get_run_status':
      record.artifacts.runStatus = result;
      return;
    default:
      record.artifacts[toolName] = result;
  }
}

/** Record why a run is in safe mode (deduplicated; shown in the run view's modelInfo and in events). */
export function noteSafeMode(record: InternalRunRecord, reason: string): void {
  const list = (record.safeModeReasons ??= []);
  if (!list.includes(reason)) list.push(reason);
}
