import React, { useState } from 'react';
import {
  AlertTriangle,
  ArrowUp,
  Ban,
  CheckCircle2,
  FileSearch,
  GitCompareArrows,
  PanelLeft,
  PanelRight,
  Plus,
  RefreshCw,
  ShieldAlert,
} from 'lucide-react';
import type {
  AgentRunView,
  ComparisonResult,
  DashboardSpec,
  ExplainVarianceResult,
  FeedbackCategory,
  FeedbackEventView,
  FeedbackRating,
  PlanEditPatch,
  ReportDocument,
} from '@sria/contracts';
import type {
  BusinessUnitSlice,
  CompanyComparisonPoint,
  PeriodSeriesPoint,
  SystemHealthStatus,
} from '../../services/api-client';
import { InterpretationCard } from './InterpretationCard';
import { PlanPreview } from './PlanPreview';
import { ApprovalCard } from './ApprovalCard';
import { ComparisonView } from './ComparisonView';
import { VarianceView } from './VarianceView';
import { ReportPreview } from './ReportPreview';
import { DashboardRenderer } from '../dashboard/DashboardRenderer';
import { FeedbackBar } from './FeedbackBar';
import { SriaBotAvatar, deriveBotMood, getBotMoodLabel } from '../brand/SriaBotAvatar';
import {
  deriveHonestRunBanner,
  getRunDisplayTitle,
} from './workspace-format';
import { WORKSPACE_STRINGS } from '../../i18n/en';

export interface ConversationCanvasProps {
  run: AgentRunView | null;
  systemStatus: SystemHealthStatus | null;
  isLoading: boolean;
  isReopened: boolean;
  errorMessage: string | null;
  periodSeries: PeriodSeriesPoint[];
  buSlices: BusinessUnitSlice[];
  comparisonData?: CompanyComparisonPoint[];
  comparisonMode: boolean;
  feedbacks: FeedbackEventView[];
  railCollapsed?: boolean;
  activityCollapsed?: boolean;
  onToggleRail?: () => void;
  onToggleActivity?: () => void;
  onNewTask?: () => void;
  onSubmitPrompt: (prompt: string, opts?: { compareEntities?: boolean }) => void;
  onFollowUp: (prompt: string) => void;
  onSubmitClarification: (runId: string, answer: string) => void;
  onApproveStep: (approvalId: string, comment?: string) => Promise<void>;
  onRejectStep: (approvalId: string, comment?: string) => Promise<void>;
  onEditPlan: (runId: string, patch: PlanEditPatch) => Promise<void>;
  onCancelRun: (runId: string) => void;
  onOpenEvidence: () => void;
  onSubmitFeedback: (input: {
    runId: string;
    rating: FeedbackRating;
    category: FeedbackCategory;
    comment?: string;
  }) => Promise<unknown>;
  onDismissError: () => void;
}

const CAPABILITY_STARTERS = [
  {
    tag: 'KPI & P&L Analysis',
    title: 'Company 1000 Revenue & Net Profit',
    prompt: 'Show revenue and net profit for company 1000 in 2026',
  },
  {
    tag: 'Entity Comparison',
    title: 'Compare Company 1000 vs 2000',
    prompt: 'Compare revenue for company 1000 vs 2000 in FY 2026',
  },
  {
    tag: 'Variance Driver Investigation',
    title: 'Explain P01 to P02 Revenue Variance',
    prompt: 'Explain revenue variance for company 1000 between period 01 and 02 in 2026',
  },
  {
    tag: 'Governed Multi-Entity Plan',
    title: '3-Company Plan Preview & Approval',
    prompt: 'Create revenue dashboard for companies 1000, 2000, and 3000 in 2026',
  },
];

const QUICK_FOLLOWUPS = [
  'Compare with company 2000',
  'Change chart to line chart',
  'Explain this variance trend',
  'Filter to period 02',
];

/**
 * G2-09 Conversational AGENT SRIA Bot Workspace:
 * Animated SRIA Bot presence, conversational user/bot turns, interactive
 * Plan Preview & governed widgets, plus a docked conversational prompt bar.
 */
export const ConversationCanvas: React.FC<ConversationCanvasProps> = ({
  run,
  systemStatus,
  isLoading,
  isReopened,
  errorMessage,
  periodSeries,
  buSlices,
  comparisonData,
  comparisonMode,
  feedbacks,
  railCollapsed = false,
  activityCollapsed = false,
  onToggleRail,
  onToggleActivity,
  onNewTask,
  onSubmitPrompt,
  onFollowUp,
  onSubmitClarification,
  onApproveStep,
  onRejectStep,
  onEditPlan,
  onCancelRun,
  onOpenEvidence,
  onSubmitFeedback,
  onDismissError,
}) => {
  const [draft, setDraft] = useState('');
  const [compareToggle, setCompareToggle] = useState(false);

  const isSyntheticGlobal = systemStatus?.isSynthetic ?? true;
  const honestBanner = run ? deriveHonestRunBanner(run, systemStatus, isReopened) : null;
  const botMood = deriveBotMood(run, isLoading);
  const botStatusText = getBotMoodLabel(botMood);

  const comparisonArtifact = run?.artifacts?.['comparison'] as ComparisonResult | undefined;
  const varianceArtifact = run?.artifacts?.['variance'] as ExplainVarianceResult | undefined;
  const reportArtifact = run?.artifacts?.['report'] as ReportDocument | undefined;
  const exportArtifact = run?.artifacts?.['export'] as
    | { format: string; content: string; filename?: string }
    | undefined;
  const spec = run?.dashboardSpec as DashboardSpec | null | undefined;

  const isFollowUpReady = Boolean(run && run.state === 'COMPLETED');

  const submitChat = (e?: React.FormEvent) => {
    e?.preventDefault();
    const clean = draft.trim();
    if (!clean || isLoading) return;
    setDraft('');
    if (isFollowUpReady) {
      onFollowUp(clean);
    } else {
      onSubmitPrompt(clean, { compareEntities: compareToggle });
    }
  };

  return (
    <main aria-label="AGENT SRIA Conversational Bot Workspace" className="sria-conv-canvas">
      {/* Top Bot Identity Stage Header */}
      <header className="sria-bot-stage-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          {onToggleRail && (
            <button
              type="button"
              onClick={onToggleRail}
              aria-label={railCollapsed ? 'History — Show task history rail' : 'Hide Rail — Hide task history rail'}
              title={railCollapsed ? 'Show Tasks' : 'Hide Tasks'}
              style={{
                minWidth: 30,
                minHeight: 30,
                padding: '4px 8px',
                borderRadius: 8,
                border: '1px solid var(--border-strong)',
                background: 'var(--surface-subtle)',
                color: 'var(--text-primary)',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                fontSize: 11.5,
                fontWeight: 650,
              }}
            >
              <PanelLeft size={14} />
              <span>{railCollapsed ? 'History' : 'Hide Rail'}</span>
            </button>
          )}
          <SriaBotAvatar mood={botMood} size="sm" showBadge />
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ fontSize: 13.5, fontWeight: 750, color: 'var(--text-primary)' }}>
                AGENT SRIA Bot
              </span>
              <span
                className={`sria-voice-meter ${
                  botMood === 'thinking' || botMood === 'acting' ? 'sria-voice-meter--active' : ''
                }`}
                aria-hidden="true"
              >
                <span className="sria-voice-meter__bar" />
                <span className="sria-voice-meter__bar" />
                <span className="sria-voice-meter__bar" />
                <span className="sria-voice-meter__bar" />
                <span className="sria-voice-meter__bar" />
              </span>
            </div>
            <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }} role="status">
              {botStatusText}
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          {run && onNewTask && (
            <button
              type="button"
              onClick={onNewTask}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                minHeight: 30,
                padding: '4px 10px',
                borderRadius: 8,
                border: '1px solid var(--border-strong)',
                background: 'var(--surface-subtle)',
                color: 'var(--text-primary)',
                fontSize: 12,
                fontWeight: 650,
              }}
            >
              <Plus size={13} />
              <span>New Chat</span>
            </button>
          )}

          {onToggleActivity && activityCollapsed && (
            <button
              type="button"
              data-testid="activity-expand-btn"
              onClick={onToggleActivity}
              aria-label="Activity Inspector — Expand Agent Activity Panel"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                minHeight: 30,
                padding: '4px 10px',
                borderRadius: 8,
                border: '1px solid var(--border-strong)',
                background: 'var(--surface-subtle)',
                color: 'var(--text-primary)',
                fontSize: 12,
                fontWeight: 650,
              }}
            >
              <PanelRight size={14} />
              <span>Activity Inspector</span>
            </button>
          )}
        </div>
      </header>

      {/* Scrollable Conversation Thread */}
      <div className="sria-conv-canvas__scroll">
        <div className="sria-conv-canvas__inner">
          {/* Always-honest Synthetic Data Notice */}
          {(honestBanner?.showSyntheticBanner ?? isSyntheticGlobal) && (
            <div
              data-testid="synthetic-data-banner"
              role="note"
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                padding: '8px 12px',
                borderRadius: 9,
                background: 'var(--warning-subtle)',
                border: '1px solid var(--warning-border)',
                color: 'var(--text-primary)',
                fontSize: 12,
              }}
            >
              <AlertTriangle size={14} style={{ color: 'var(--warning)', flexShrink: 0 }} />
              <span>{WORKSPACE_STRINGS.honestStates.syntheticBanner}</span>
            </div>
          )}

          {errorMessage && (
            <div
              role="alert"
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 10,
                padding: '10px 14px',
                borderRadius: 9,
                background: 'var(--negative-subtle)',
                border: '1px solid var(--negative-border)',
                color: 'var(--negative)',
                fontSize: 12.5,
              }}
            >
              <span>{errorMessage}</span>
              <button
                type="button"
                onClick={onDismissError}
                style={{
                  minHeight: 26,
                  padding: '3px 9px',
                  borderRadius: 6,
                  border: '1px solid var(--negative-border)',
                  background: 'var(--surface)',
                  color: 'var(--negative)',
                  fontSize: 11,
                  fontWeight: 650,
                }}
              >
                Dismiss
              </button>
            </div>
          )}

          {!run ? (
            <section className="sria-bot-welcome" aria-label="AGENT SRIA Welcome Stage">
              <div className="sria-holo-stage" style={{ padding: '14px 18px 11px 18px' }}>
                <span className="sria-holo-stage__reticle sria-holo-stage__reticle--tl" />
                <span className="sria-holo-stage__reticle sria-holo-stage__reticle--tr" />
                <span className="sria-holo-stage__reticle sria-holo-stage__reticle--bl" />
                <span className="sria-holo-stage__reticle sria-holo-stage__reticle--br" />
                <SriaBotAvatar
                  mood={botMood}
                  size="hero"
                  speaking={botMood === 'thinking' || botMood === 'acting' || isLoading}
                />
                <div className="sria-holo-stage__chip font-mono">
                  <span
                    style={{
                      width: 6,
                      height: 6,
                      borderRadius: '50%',
                      background: isLoading ? '#38BDF8' : '#F5B700',
                    }}
                  />
                  <span>{isLoading ? 'Synchronizing SAP Stream' : 'Holographic Co-Pilot'}</span>
                </div>
              </div>

              <div>
                <h1 style={{ margin: 0, fontSize: 25, fontWeight: 800, letterSpacing: '-0.025em', color: 'var(--text-primary)' }}>
                  Hi, I&apos;m AGENT SRIA. How can I help with SAP finance today?
                </h1>
                <p style={{ margin: '7px 0 0 0', fontSize: 13.5, color: 'var(--text-secondary)', maxWidth: '58ch', lineHeight: 1.5 }}>
                  Ask a question below or pick an interactive finance workflow. I validate every plan against SAP
                  semantics, ask before multi-entity actions, and verify all figures deterministically.
                </p>
              </div>

              <div className="sria-capability-grid">
                {CAPABILITY_STARTERS.map((item, idx) => (
                  <button
                    key={idx}
                    type="button"
                    data-testid={`starter-task-btn-${idx}`}
                    disabled={isLoading}
                    onClick={() => onSubmitPrompt(item.prompt)}
                    className="sria-capability-card"
                  >
                    <span className="sria-capability-card__tag">{item.tag}</span>
                    <strong style={{ fontSize: 13.5, color: 'var(--text-primary)' }}>{item.title}</strong>
                    <span style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.4 }}>
                      &ldquo;{item.prompt}&rdquo;
                    </span>
                  </button>
                ))}
              </div>
            </section>
          ) : (
            <>
              {/* User Conversational Turn */}
              <div className="sria-chat-user-bubble" aria-label="Your finance question">
                {run.promptDigest || getRunDisplayTitle(run)}
              </div>

              {/* AGENT SRIA Bot Turn */}
              <div className="sria-chat-bot-turn">
                <SriaBotAvatar
                  mood={botMood}
                  size="md"
                  showBadge
                  speaking={botMood === 'thinking' || botMood === 'acting'}
                />

                <div className="sria-chat-bot-turn__body">
                  {/* Task Metadata & Honest State Banner */}
                  <section
                    data-testid="current-task-header"
                    data-run-id={run.runId}
                    aria-label="Current task header"
                    style={{
                      background: 'var(--surface)',
                      border: '1px solid var(--border)',
                      borderRadius: 12,
                      padding: '13px 15px',
                      boxShadow: 'var(--shadow-xs)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 10,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                      <div>
                        <h1 style={{ margin: 0, fontSize: 17, fontWeight: 750, color: 'var(--text-primary)' }}>
                          {getRunDisplayTitle(run)}
                        </h1>
                        {honestBanner?.freshnessText && (
                          <div className="font-mono" style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 3 }}>
                            {honestBanner.freshnessText}
                          </div>
                        )}
                      </div>

                      <button
                        type="button"
                        data-testid="canvas-evidence-btn"
                        onClick={onOpenEvidence}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 5,
                          minHeight: 30,
                          padding: '5px 11px',
                          borderRadius: 7,
                          border: '1px solid var(--border-strong)',
                          background: 'var(--surface-subtle)',
                          color: 'var(--text-primary)',
                          fontSize: 12,
                          fontWeight: 650,
                        }}
                      >
                        <FileSearch size={13} />
                        <span>Review Evidence</span>
                      </button>
                    </div>

                    {honestBanner && (
                      <div
                        className="sria-honest-banner"
                        role="status"
                        style={{
                          background:
                            honestBanner.tone === 'positive'
                              ? 'var(--positive-subtle)'
                              : honestBanner.tone === 'negative'
                                ? 'var(--negative-subtle)'
                                : honestBanner.tone === 'warning'
                                  ? 'var(--warning-subtle)'
                                  : 'var(--surface-subtle)',
                          border: `1px solid ${
                            honestBanner.tone === 'positive'
                              ? 'var(--positive-border)'
                              : honestBanner.tone === 'negative'
                                ? 'var(--negative-border)'
                                : honestBanner.tone === 'warning'
                                  ? 'var(--warning-border)'
                                  : 'var(--border)'
                          }`,
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
                          {honestBanner.tone === 'positive' ? (
                            <CheckCircle2 size={15} style={{ color: 'var(--positive)', marginTop: 2 }} />
                          ) : honestBanner.tone === 'negative' ? (
                            <ShieldAlert size={15} style={{ color: 'var(--negative)', marginTop: 2 }} />
                          ) : run.state === 'CANCELLED' ? (
                            <Ban size={15} style={{ color: 'var(--text-secondary)', marginTop: 2 }} />
                          ) : (
                            <AlertTriangle size={15} style={{ color: 'var(--warning)', marginTop: 2 }} />
                          )}
                          <div>
                            <div style={{ fontWeight: 700, color: 'var(--text-primary)' }}>{honestBanner.headline}</div>
                            <div style={{ color: 'var(--text-secondary)', marginTop: 2 }}>{honestBanner.detail}</div>
                          </div>
                        </div>
                      </div>
                    )}

                    {honestBanner?.showStaleBanner && (
                      <div
                        data-testid="reopened-stale-banner"
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 10,
                          flexWrap: 'wrap',
                          padding: '8px 11px',
                          borderRadius: 8,
                          background: 'var(--info-subtle)',
                          border: '1px solid var(--info-border)',
                          fontSize: 12,
                          color: 'var(--text-primary)',
                        }}
                      >
                        <span>{WORKSPACE_STRINGS.honestStates.staleReopened}</span>
                        {run.promptDigest && (
                          <button
                            type="button"
                            onClick={() => onSubmitPrompt(run.promptDigest!)}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 4,
                              minHeight: 28,
                              padding: '4px 10px',
                              borderRadius: 6,
                              border: '1px solid var(--border-strong)',
                              background: 'var(--surface)',
                              color: 'var(--text-primary)',
                              fontSize: 11.5,
                              fontWeight: 650,
                            }}
                          >
                            <RefreshCw size={12} />
                            <span>Re-run Fresh</span>
                          </button>
                        )}
                      </div>
                    )}
                  </section>

                  {run.goal && (
                    <InterpretationCard
                      goal={run.goal}
                      state={run.state}
                      onSubmitClarification={(ans) => onSubmitClarification(run.runId, ans)}
                    />
                  )}

                  {run.planPreview && (
                    <PlanPreview
                      runId={run.runId}
                      revision={run.revisions.length}
                      preview={run.planPreview}
                      planApproval={
                        run.pendingApprovals?.find(
                          (a) => a.stepId === '__PLAN_PREVIEW__' || a.stepId === 'plan_preview'
                        ) ?? null
                      }
                      onApprove={onApproveStep}
                      onReject={onRejectStep}
                      onEditPlan={
                        run.state === 'AWAITING_APPROVAL' || run.state === 'PAUSED'
                          ? onEditPlan
                          : undefined
                      }
                      onCancel={onCancelRun}
                    />
                  )}

                  {run.pendingApprovals &&
                    run.pendingApprovals
                      .filter((a) => a.stepId !== '__PLAN_PREVIEW__' && a.stepId !== 'plan_preview')
                      .map((approval) => (
                        <ApprovalCard
                          key={approval.approvalId}
                          approval={approval}
                          onApprove={onApproveStep}
                          onReject={onRejectStep}
                        />
                      ))}

                  {run.finalAnswer && (
                    <section
                      data-testid="agent-final-answer"
                      aria-label="Verified Summary"
                      style={{
                        padding: '13px 16px',
                        borderRadius: 12,
                        background: 'var(--surface)',
                        border: '1px solid var(--border-strong)',
                        boxShadow: 'var(--shadow-xs)',
                      }}
                    >
                      <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-secondary)', marginBottom: 5 }}>
                        AGENT SRIA · Verified Answer
                      </div>
                      <p style={{ margin: 0, fontSize: 13.5, lineHeight: 1.55, color: 'var(--text-primary)' }}>
                        {run.finalAnswer}
                      </p>
                    </section>
                  )}

                  {comparisonArtifact && <ComparisonView comparison={comparisonArtifact} />}
                  {varianceArtifact && <VarianceView variance={varianceArtifact} />}
                  {reportArtifact && <ReportPreview report={reportArtifact} exportedContent={exportArtifact} />}
                  {spec && (
                    <DashboardRenderer
                      spec={spec}
                      periodSeries={periodSeries}
                      buSlices={buSlices}
                      comparisonData={comparisonData}
                      comparisonMode={comparisonMode}
                      isStale={Boolean(honestBanner?.showStaleBanner)}
                      visibleSections={{ summary: true, charts: true, insights: true, table: true }}
                    />
                  )}

                  {/* Quick conversational follow-up suggestions */}
                  {isFollowUpReady && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                      <span style={{ fontSize: 11.5, fontWeight: 650, color: 'var(--text-secondary)' }}>
                        Continue with SRIA:
                      </span>
                      {QUICK_FOLLOWUPS.map((f) => (
                        <button
                          key={f}
                          type="button"
                          onClick={() => onFollowUp(f)}
                          disabled={isLoading}
                          style={{
                            minHeight: 28,
                            padding: '4px 10px',
                            borderRadius: 999,
                            border: '1px solid var(--border-strong)',
                            background: 'var(--surface)',
                            color: 'var(--text-primary)',
                            fontSize: 11.5,
                            fontWeight: 550,
                          }}
                        >
                          {f}
                        </button>
                      ))}
                    </div>
                  )}

                  <FeedbackBar
                    runId={run.runId}
                    feedbacks={feedbacks}
                    onSubmitFeedback={onSubmitFeedback}
                  />
                </div>
              </div>
            </>
          )}
        </div>
      </div>

      {/* Docked Conversational Bot Composer */}
      <div className="sria-bot-dock">
        <form onSubmit={submitChat} className="sria-bot-dock__form" aria-label="Chat with AGENT SRIA Bot">
          <div className="sria-bot-dock__row">
            <textarea
              data-testid="agent-chat-input"
              aria-label="Message AGENT SRIA Bot"
              rows={2}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                  e.preventDefault();
                  submitChat();
                }
              }}
              placeholder={
                isFollowUpReady
                  ? 'Ask SRIA a follow-up (e.g. "Compare with company 2000" or "Switch to line chart")...'
                  : 'Ask AGENT SRIA Bot anything about SAP finance, comparisons, or variances...'
              }
              className="sria-bot-dock__input"
              disabled={isLoading}
            />
            <button
              type="submit"
              data-testid="agent-chat-send-btn"
              aria-label="Send message to AGENT SRIA Bot"
              disabled={isLoading || draft.trim().length === 0}
              className="sria-bot-dock__send"
            >
              <ArrowUp size={17} />
            </button>
          </div>

          <div className="sria-bot-dock__chips">
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              {!isFollowUpReady && (
                <button
                  type="button"
                  aria-pressed={compareToggle}
                  onClick={() => setCompareToggle((v) => !v)}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                    minHeight: 26,
                    padding: '2px 9px',
                    borderRadius: 999,
                    border: `1px solid ${compareToggle ? 'var(--accent)' : 'var(--border)'}`,
                    background: compareToggle ? 'var(--accent-subtle)' : 'var(--surface-subtle)',
                    color: compareToggle ? 'var(--accent)' : 'var(--text-secondary)',
                    fontSize: 11,
                    fontWeight: 650,
                  }}
                >
                  <GitCompareArrows size={12} />
                  <span>Compare 1000 vs 2000</span>
                </button>
              )}
              <span>Deterministic SAP calculations · Ctrl+Enter to send</span>
            </div>
            <span>{WORKSPACE_STRINGS.visibility.cotNotice}</span>
          </div>
        </form>
      </div>
    </main>
  );
};
