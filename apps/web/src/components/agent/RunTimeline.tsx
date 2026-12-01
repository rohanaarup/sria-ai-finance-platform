import React from 'react';
import {
  Activity,
  AlertTriangle,
  Ban,
  CheckCircle2,
  GitBranch,
  Loader2,
  Radio,
  ShieldAlert,
  XCircle,
} from 'lucide-react';
import type {
  AgentEvent,
  AgentRunView,
  ComparisonResult,
  ExplainVarianceResult,
  PlanEditPatch,
  ReportDocument,
} from '@sria/contracts';
import { TERMINAL_RUN_STATES } from '@sria/contracts';
import { Info } from 'lucide-react';
import { InterpretationCard } from './InterpretationCard';
import { StepCard } from './StepCard';
import { ComparisonView } from './ComparisonView';
import { VarianceView } from './VarianceView';
import { ReportPreview } from './ReportPreview';
import { ExplainDrawer } from './ExplainDrawer';
import { PlanPreview } from './PlanPreview';
import { ApprovalCard } from './ApprovalCard';
import { RunControls } from './RunControls';
import { ContextUsed } from '../memory/ContextUsed';

export interface RunTimelineProps {
  run: AgentRunView | null;
  events: AgentEvent[];
  streamMode: 'sse' | 'polling' | 'idle';
  onCancel?: (runId: string) => void;
  onRetry?: (runId: string) => void;
  onPause?: (runId: string) => void;
  onResume?: (runId: string) => void;
  onRetryStep?: (runId: string, stepId: string) => void;
  onApproveStep?: (approvalId: string, comment?: string) => Promise<void> | void;
  onRejectStep?: (approvalId: string, comment?: string) => Promise<void> | void;
  onEditPlan?: (runId: string, patch: PlanEditPatch) => Promise<void> | void;
  onSubmitClarification?: (runId: string, answer: string) => void;
  canInspectToolDetails?: boolean;
}

const STATE_BADGE: Record<
  string,
  { label: string; color: string; bg: string; border: string }
> = {
  CREATED: { label: 'Queued', color: 'var(--text-secondary)', bg: 'var(--bg-subtle)', border: 'var(--border)' },
  UNDERSTANDING: { label: 'Understanding', color: 'var(--accent)', bg: 'var(--accent-subtle)', border: 'var(--accent-border)' },
  AWAITING_USER: { label: 'Needs Input', color: 'var(--warning)', bg: 'var(--warning-subtle)', border: 'var(--warning-border)' },
  PLANNING: { label: 'Planning', color: 'var(--accent)', bg: 'var(--accent-subtle)', border: 'var(--accent-border)' },
  AWAITING_APPROVAL: { label: 'Needs Approval', color: 'var(--warning)', bg: 'var(--warning-subtle)', border: 'var(--warning-border)' },
  ACTING: { label: 'Acting', color: 'var(--accent)', bg: 'var(--accent-subtle)', border: 'var(--accent-border)' },
  OBSERVING: { label: 'Observing', color: 'var(--info)', bg: 'var(--info-subtle)', border: 'var(--info-border)' },
  REPLANNING: { label: 'Replanning', color: 'var(--warning)', bg: 'var(--warning-subtle)', border: 'var(--warning-border)' },
  PAUSED: { label: 'Paused', color: 'var(--warning)', bg: 'var(--warning-subtle)', border: 'var(--warning-border)' },
  RESPONDING: { label: 'Responding', color: 'var(--info)', bg: 'var(--info-subtle)', border: 'var(--info-border)' },
  COMPLETED: { label: 'Completed', color: 'var(--positive)', bg: 'var(--positive-subtle)', border: 'var(--positive-border)' },
  FAILED: { label: 'Failed', color: 'var(--negative)', bg: 'var(--negative-subtle)', border: 'var(--negative-border)' },
  CANCELLED: { label: 'Cancelled', color: 'var(--warning)', bg: 'var(--warning-subtle)', border: 'var(--warning-border)' },
};

const QUALITY_BADGE: Record<string, { label: string; color: string; bg: string; border: string }> = {
  FULL: { label: 'Verified · Full Answer', color: 'var(--positive)', bg: 'var(--positive-subtle)', border: 'var(--positive-border)' },
  WITH_CAVEATS: { label: 'Completed · With Caveats', color: 'var(--warning)', bg: 'var(--warning-subtle)', border: 'var(--warning-border)' },
  DECLINED: { label: 'Declined Safely', color: 'var(--info)', bg: 'var(--info-subtle)', border: 'var(--info-border)' },
};

export const RunTimeline: React.FC<RunTimelineProps> = ({
  run,
  events,
  streamMode,
  onCancel,
  onRetry,
  onPause,
  onResume,
  onRetryStep,
  onApproveStep,
  onRejectStep,
  onEditPlan,
  onSubmitClarification,
  canInspectToolDetails = true,
}) => {
  const [showEventLog, setShowEventLog] = React.useState(false);
  const [explainOpen, setExplainOpen] = React.useState(false);

  if (!run && events.length === 0) return null;

  const argsByStep = new Map<string, Record<string, unknown>>();
  for (const ev of events) {
    if (ev.stepId && ev.tool?.argsRedacted) {
      argsByStep.set(ev.stepId, ev.tool.argsRedacted);
    }
  }

  const comparisonArtifact = run?.artifacts?.['comparison'] as ComparisonResult | undefined;
  const varianceArtifact = run?.artifacts?.['variance'] as ExplainVarianceResult | undefined;
  const reportArtifact = run?.artifacts?.['report'] as ReportDocument | undefined;
  const exportArtifact = run?.artifacts?.['export'] as { format: string; content: string; filename?: string } | undefined;

  const currentState = run?.state ?? events[events.length - 1]?.status ?? 'CREATED';
  const isTerminal = run ? TERMINAL_RUN_STATES.has(run.state) : ['COMPLETED', 'FAILED', 'CANCELLED'].includes(currentState);
  const badge = STATE_BADGE[currentState] ?? STATE_BADGE.CREATED;
  const usage = run?.usage ?? events[events.length - 1]?.budget;

  return (
    <section
      data-testid="agent-run-inspector"
      aria-label="Agent Run Inspector"
      style={{
        background: 'var(--surface)',
        border: '1px solid var(--border)',
        borderRadius: 11,
        padding: '14px 18px',
        boxShadow: 'var(--shadow-sm)',
        marginBottom: 18,
        display: 'flex',
        flexDirection: 'column',
        gap: 12,
      }}
    >
      {/* Header row */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          {!isTerminal ? (
            <Loader2 size={16} className="animate-spin" style={{ color: 'var(--accent)' }} />
          ) : currentState === 'COMPLETED' ? (
            <CheckCircle2 size={16} style={{ color: 'var(--positive)' }} />
          ) : currentState === 'CANCELLED' ? (
            <Ban size={16} style={{ color: 'var(--warning)' }} />
          ) : (
            <XCircle size={16} style={{ color: 'var(--negative)' }} />
          )}
          <span style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--text-primary)' }}>
            Run Inspector
          </span>
          <span
            data-testid="agent-run-state-badge"
            style={{
              fontSize: 11,
              fontWeight: 700,
              padding: '2px 9px',
              borderRadius: 999,
              background: badge.bg,
              color: badge.color,
              border: `1px solid ${badge.border}`,
            }}
          >
            {badge.label}
          </span>
          <span
            title={streamMode === 'sse' ? 'Streaming live via Server-Sent Events' : 'Polling run state'}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              fontSize: 10.5,
              color: streamMode === 'sse' ? 'var(--positive)' : 'var(--text-tertiary)',
            }}
          >
            <Radio size={11} />
            <span>{streamMode === 'sse' ? 'SSE Live' : streamMode === 'polling' ? 'Polling' : 'Synced'}</span>
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          {run && (
            <span className="font-mono" style={{ fontSize: 10.5, color: 'var(--text-tertiary)' }}>
              run {run.runId.slice(0, 8)}{run.traceId ? ` · trace ${run.traceId.slice(0, 8)}` : ''}
            </span>
          )}
          {run && (
            <button
              type="button"
              data-testid="agent-explain-btn"
              onClick={() => setExplainOpen(true)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                fontSize: 11.5,
                fontWeight: 600,
                padding: '4px 10px',
                borderRadius: 6,
                background: 'var(--surface-subtle)',
                color: 'var(--text-secondary)',
                border: '1px solid var(--border)',
                cursor: 'pointer',
              }}
            >
              <Info size={12} />
              <span>Explain how this was produced</span>
            </button>
          )}
          {run && (
            <RunControls
              run={run}
              onPause={onPause}
              onResume={onResume}
              onCancel={onCancel}
              onRetry={onRetry}
              onRetryStep={onRetryStep}
            />
          )}
        </div>
      </div>

      {/* Budget meter bar */}
      {usage && (
        <div
          className="font-mono"
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: 12,
            fontSize: 11,
            color: 'var(--text-secondary)',
            padding: '6px 10px',
            borderRadius: 7,
            background: 'var(--surface-subtle)',
            border: '1px solid var(--border)',
          }}
        >
          <span>Steps: {usage.steps}{run ? `/${run.budget.maxSteps}` : ''}</span>
          <span>Tools: {usage.toolCalls}{run ? `/${run.budget.maxToolCalls}` : ''}</span>
          <span>Replans: {usage.replans}{run ? `/${run.budget.maxReplans}` : ''}</span>
          <span>Models: {usage.modelCalls}{run ? `/${run.budget.maxModelCalls}` : ''}</span>
          <span>Tokens: {usage.tokens}{run ? `/${run.budget.maxTokens}` : ''}</span>
          <span>Elapsed: {usage.elapsedMs}ms</span>
        </div>
      )}

      {/* G2-08 Plan Preview (shown when run awaits approval or preview was generated) */}
      {run?.planPreview && (
        <PlanPreview
          runId={run.runId}
          revision={run.revisions.length}
          preview={run.planPreview}
          planApproval={run.pendingApprovals?.find((a) => a.stepId === 'plan_preview') ?? null}
          onApprove={onApproveStep}
          onReject={onRejectStep}
          onEditPlan={
            run.state === 'AWAITING_APPROVAL' || run.state === 'PAUSED' ? onEditPlan : undefined
          }
          onCancel={onCancel}
        />
      )}

      {/* G2-08 Step-level Bound Approval Cards */}
      {run?.pendingApprovals &&
        run.pendingApprovals
          .filter((a) => a.stepId !== 'plan_preview')
          .map((approval) => (
            <ApprovalCard
              key={approval.approvalId}
              approval={approval}
              onApprove={onApproveStep}
              onReject={onRejectStep}
            />
          ))}

      {/* Interpreted Goal */}
      {run?.goal && (
        <InterpretationCard
          goal={run.goal}
          state={run.state}
          onSubmitClarification={
            onSubmitClarification
              ? (ans) => onSubmitClarification(run.runId, ans)
              : undefined
          }
        />
      )}

      {/* G2-07 Context Used disclosure (sections & IDs only, never raw content) */}
      {run?.contextUsed && <ContextUsed contextUsed={run.contextUsed} />}

      {/* Failure banner with code & retry */}
      {run && (run.state === 'FAILED' || run.state === 'CANCELLED') && run.failureReason && (
        <div
          role="alert"
          style={{
            display: 'flex',
            alignItems: 'flex-start',
            gap: 10,
            padding: '10px 12px',
            borderRadius: 8,
            background: run.state === 'CANCELLED' ? 'var(--warning-subtle)' : 'var(--negative-subtle)',
            border: `1px solid ${run.state === 'CANCELLED' ? 'var(--warning-border)' : 'var(--negative-border)'}`,
            color: run.state === 'CANCELLED' ? 'var(--warning)' : 'var(--negative)',
            fontSize: 12.5,
          }}
        >
          {run.state === 'CANCELLED' ? (
            <AlertTriangle size={15} style={{ flexShrink: 0, marginTop: 2 }} />
          ) : (
            <ShieldAlert size={15} style={{ flexShrink: 0, marginTop: 2 }} />
          )}
          <div style={{ flex: 1 }}>
            <div style={{ fontWeight: 700 }}>
              {run.failureCode ? `Failure Code: ${run.failureCode}` : 'Run Terminated'}
            </div>
            <div style={{ marginTop: 2 }}>{run.failureReason}</div>
          </div>
        </div>
      )}

      {/* Step Cards */}
      {run && run.steps.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
            Execution Steps ({run.steps.length})
          </div>
          {run.steps.map((step) => (
            <StepCard
              key={`${step.revision}-${step.stepId}`}
              step={step}
              argsRedacted={argsByStep.get(step.stepId) ?? null}
              canInspectDetails={canInspectToolDetails}
            />
          ))}
        </div>
      )}

      {/* Bounded Plan Revisions */}
      {run && run.revisions.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, fontWeight: 700, color: 'var(--warning)' }}>
            <GitBranch size={13} />
            <span>Plan Revisions ({run.revisions.length})</span>
          </div>
          {run.revisions.map((rev) => (
            <div
              key={rev.revision}
              style={{
                fontSize: 12,
                padding: '7px 10px',
                borderRadius: 7,
                background: 'var(--warning-subtle)',
                border: '1px solid var(--warning-border)',
                color: 'var(--text-primary)',
              }}
            >
              <strong>Revision #{rev.revision}:</strong> {rev.reason}
              <span className="font-mono" style={{ display: 'block', fontSize: 10.5, color: 'var(--text-secondary)', marginTop: 2 }}>
                +{rev.diff.added.length} added · ~{rev.diff.modified.length} modified · -{rev.diff.removed.length} removed
              </span>
            </div>
          ))}
        </div>
      )}

      {/* Analytical & Report Result Viewers */}
      {comparisonArtifact && <ComparisonView comparison={comparisonArtifact} />}
      {varianceArtifact && <VarianceView variance={varianceArtifact} />}
      {reportArtifact && <ReportPreview report={reportArtifact} exportedContent={exportArtifact} />}

      {/* Grounded Answer Summary */}
      {run?.finalAnswer && (
        <div
          data-testid="agent-final-answer"
          style={{
            padding: '10px 12px',
            borderRadius: 8,
            background: 'var(--surface-subtle)',
            border: '1px solid var(--border-strong)',
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-primary)' }}>
              Verified Summary
            </span>
            {run.completionQuality && QUALITY_BADGE[run.completionQuality] && (
              <span
                style={{
                  fontSize: 10.5,
                  fontWeight: 650,
                  padding: '2px 8px',
                  borderRadius: 999,
                  background: QUALITY_BADGE[run.completionQuality]!.bg,
                  color: QUALITY_BADGE[run.completionQuality]!.color,
                  border: `1px solid ${QUALITY_BADGE[run.completionQuality]!.border}`,
                }}
              >
                {QUALITY_BADGE[run.completionQuality]!.label}
              </span>
            )}
          </div>
          <p style={{ margin: 0, fontSize: 12.5, lineHeight: 1.5, color: 'var(--text-primary)' }}>
            {run.finalAnswer}
          </p>
        </div>
      )}

      {/* Server-driven SSE Event Timeline */}
      {events.length > 0 && (
        <div style={{ borderTop: '1px solid var(--border)', paddingTop: 8 }}>
          <button
            type="button"
            onClick={() => setShowEventLog((v) => !v)}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              background: 'none',
              border: 'none',
              padding: 0,
              fontSize: 11.5,
              fontWeight: 600,
              color: 'var(--text-secondary)',
              cursor: 'pointer',
            }}
          >
            <Activity size={13} />
            <span>
              Event Stream ({events.length} {events.length === 1 ? 'event' : 'events'}) · {showEventLog ? 'Hide' : 'Show timeline'}
            </span>
          </button>
          {showEventLog && (
            <ol
              data-testid="agent-event-list"
              style={{
                margin: '8px 0 0 0',
                padding: '0 0 0 18px',
                display: 'flex',
                flexDirection: 'column',
                gap: 4,
                fontSize: 11.5,
                color: 'var(--text-secondary)',
              }}
            >
              {events.map((ev) => (
                <li key={ev.seq} style={{ lineHeight: 1.4 }}>
                  <span className="font-mono" style={{ fontSize: 10.5, color: 'var(--text-tertiary)' }}>
                    #{ev.seq} [{ev.type}]
                  </span>{' '}
                  <span>{ev.summary}</span>
                </li>
              ))}
            </ol>
          )}
        </div>
      )}

      <ExplainDrawer open={explainOpen} onClose={() => setExplainOpen(false)} run={run} />
    </section>
  );
};

