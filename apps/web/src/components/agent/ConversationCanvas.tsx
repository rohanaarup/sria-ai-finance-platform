import React from 'react';
import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  FileSearch,
  RefreshCw,
  ShieldAlert,
  Sparkles,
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
import { PromptComposer } from '../ai/PromptComposer';
import { InterpretationCard } from './InterpretationCard';
import { PlanPreview } from './PlanPreview';
import { ApprovalCard } from './ApprovalCard';
import { ComparisonView } from './ComparisonView';
import { VarianceView } from './VarianceView';
import { ReportPreview } from './ReportPreview';
import { DashboardRenderer } from '../dashboard/DashboardRenderer';
import { FollowUpComposer } from '../dashboard/FollowUpComposer';
import { FeedbackBar } from './FeedbackBar';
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

const STARTER_TASKS = [
  'Show revenue and net profit for company 1000 in 2026',
  'Compare revenue for company 1000 vs 2000 in FY 2026',
  'Explain revenue variance for company 1000 between period 01 and 02 in 2026',
  'Create revenue dashboard for companies 1000, 2000, and 3000 in 2026',
];

/**
 * G2-09 Center Canvas: Conversation, Honest Status Banners, Plan Preview,
 * Allowlisted Result Widgets, Verified Summary, Follow-Up & Feedback.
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
  const isSyntheticGlobal = systemStatus?.isSynthetic ?? true;
  const honestBanner = run ? deriveHonestRunBanner(run, systemStatus, isReopened) : null;

  const comparisonArtifact = run?.artifacts?.['comparison'] as ComparisonResult | undefined;
  const varianceArtifact = run?.artifacts?.['variance'] as ExplainVarianceResult | undefined;
  const reportArtifact = run?.artifacts?.['report'] as ReportDocument | undefined;
  const exportArtifact = run?.artifacts?.['export'] as
    | { format: string; content: string; filename?: string }
    | undefined;
  const spec = run?.dashboardSpec as DashboardSpec | null | undefined;

  return (
    <main aria-label="Conversation and Results Canvas" className="sria-conv-canvas">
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
                padding: '3px 8px',
                borderRadius: 5,
                border: '1px solid var(--negative-border)',
                background: 'var(--surface)',
                color: 'var(--negative)',
                fontSize: 11,
              }}
            >
              Dismiss
            </button>
          </div>
        )}

        {!run ? (
          <section className="sria-agent-hero" aria-label="AGENT SRIA Overview">
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '3px 10px',
                  borderRadius: 999,
                  background: 'var(--accent-subtle)',
                  border: '1px solid var(--accent-border)',
                  color: 'var(--accent)',
                  fontSize: 11.5,
                  fontWeight: 750,
                  letterSpacing: '0.04em',
                }}
              >
                <Sparkles size={13} />
                <span>{WORKSPACE_STRINGS.brand.title}</span>
              </span>
              <span style={{ fontSize: 12, color: 'var(--text-secondary)', fontWeight: 600 }}>
                {WORKSPACE_STRINGS.brand.subtitle}
              </span>
            </div>

            <div>
              <h1 style={{ margin: 0, fontSize: 24, fontWeight: 800, letterSpacing: '-0.025em', color: 'var(--text-primary)' }}>
                {WORKSPACE_STRINGS.brand.heroTitle}
              </h1>
              <p style={{ margin: '6px 0 0 0', fontSize: 13.5, color: 'var(--text-secondary)', maxWidth: '64ch' }}>
                {WORKSPACE_STRINGS.brand.heroSubtitle}
              </p>
            </div>

            <PromptComposer onSubmit={onSubmitPrompt} isLoading={isLoading} />

            <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
              <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--text-secondary)' }}>
                Representative Finance Journeys
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                {STARTER_TASKS.map((promptText, idx) => (
                  <button
                    key={idx}
                    type="button"
                    data-testid={`starter-task-btn-${idx}`}
                    disabled={isLoading}
                    onClick={() => onSubmitPrompt(promptText)}
                    style={{
                      textAlign: 'left',
                      padding: '7px 12px',
                      borderRadius: 8,
                      border: '1px solid var(--border-strong)',
                      background: 'var(--surface)',
                      color: 'var(--text-primary)',
                      fontSize: 12,
                      fontWeight: 550,
                    }}
                  >
                    {promptText}
                  </button>
                ))}
              </div>
            </div>
          </section>
        ) : (
          <>
            {/* Active Run Header & Honest Status */}
            <section
              data-testid="current-task-header"
              data-run-id={run.runId}
              aria-label="Current task header"
              style={{
                background: 'var(--surface)',
                border: '1px solid var(--border)',
                borderRadius: 12,
                padding: '14px 16px',
                boxShadow: 'var(--shadow-xs)',
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                <div>
                  <h1 style={{ margin: 0, fontSize: 18, fontWeight: 750, color: 'var(--text-primary)' }}>
                    {getRunDisplayTitle(run)}
                  </h1>
                  {honestBanner?.freshnessText && (
                    <div className="font-mono" style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 3 }}>
                      {honestBanner.freshnessText}
                    </div>
                  )}
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <button
                    type="button"
                    data-testid="canvas-evidence-btn"
                    onClick={onOpenEvidence}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 5,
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

            {/* Interpretation */}
            {run.goal && (
              <InterpretationCard
                goal={run.goal}
                state={run.state}
                onSubmitClarification={(ans) => onSubmitClarification(run.runId, ans)}
              />
            )}

            {/* Plan Preview & Bound Approvals */}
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

            {/* Verified Grounded Prose Answer */}
            {run.finalAnswer && (
              <section
                data-testid="agent-final-answer"
                aria-label="Verified Summary"
                style={{
                  padding: '13px 16px',
                  borderRadius: 11,
                  background: 'var(--surface)',
                  border: '1px solid var(--border-strong)',
                  boxShadow: 'var(--shadow-xs)',
                }}
              >
                <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-secondary)', marginBottom: 5 }}>
                  Verified Financial Summary
                </div>
                <p style={{ margin: 0, fontSize: 13.5, lineHeight: 1.55, color: 'var(--text-primary)' }}>
                  {run.finalAnswer}
                </p>
              </section>
            )}

            {/* Allowlisted Result Widgets */}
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

            {/* Follow-up & Non-Sensitive Run Feedback */}
            <FollowUpComposer onFollowUp={onFollowUp} isLoading={isLoading} />
            <FeedbackBar
              runId={run.runId}
              feedbacks={feedbacks}
              onSubmitFeedback={onSubmitFeedback}
            />
          </>
        )}
      </div>
    </main>
  );
};
