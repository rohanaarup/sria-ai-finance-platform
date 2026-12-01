import React, { useState } from 'react';
import { Activity, ListTodo, PanelRightOpen } from 'lucide-react';
import type {
  AgentEvent,
  AgentRunView,
  FeedbackCategory,
  FeedbackEventView,
  FeedbackRating,
  PlanEditPatch,
  VisibilityLevel,
} from '@sria/contracts';
import type {
  BusinessUnitSlice,
  CompanyComparisonPoint,
  PeriodSeriesPoint,
  SystemHealthStatus,
} from '../services/api-client';
import { TaskRail } from '../components/agent/TaskRail';
import { ConversationCanvas } from '../components/agent/ConversationCanvas';
import { ActivityPanel } from '../components/agent/ActivityPanel';
import { EvidenceDrawer } from '../components/agent/EvidenceDrawer';
import { WORKSPACE_STRINGS } from '../i18n/en';

export interface AgentWorkspacePageProps {
  runs: AgentRunView[];
  activeRun: AgentRunView | null;
  events: AgentEvent[];
  streamMode: 'sse' | 'polling' | 'idle';
  visibility: VisibilityLevel;
  maxVisibility: VisibilityLevel;
  pendingApprovalCount: number;
  systemStatus: SystemHealthStatus | null;
  isLoading: boolean;
  isReopened: boolean;
  errorMessage: string | null;
  periodSeries: PeriodSeriesPoint[];
  buSlices: BusinessUnitSlice[];
  comparisonData?: CompanyComparisonPoint[];
  comparisonMode: boolean;
  feedbacks: FeedbackEventView[];
  onChangeVisibility: (next: VisibilityLevel) => void;
  onNewTask: () => void;
  onSelectRun: (runId: string) => void;
  onRenameTask: (runId: string, title: string) => Promise<void>;
  onSearchServer: (query: string) => void;
  onSubmitPrompt: (prompt: string, opts?: { compareEntities?: boolean }) => void;
  onFollowUp: (prompt: string) => void;
  onSubmitClarification: (runId: string, answer: string) => void;
  onApproveStep: (approvalId: string, comment?: string) => Promise<void>;
  onRejectStep: (approvalId: string, comment?: string) => Promise<void>;
  onEditPlan: (runId: string, patch: PlanEditPatch) => Promise<void>;
  onCancelRun: (runId: string) => void;
  onPauseRun: (runId: string) => void;
  onResumeRun: (runId: string) => void;
  onRetryRun: (runId: string) => void;
  onRetryStep: (runId: string, stepId: string) => void;
  onSubmitFeedback: (input: {
    runId: string;
    rating: FeedbackRating;
    category: FeedbackCategory;
    comment?: string;
  }) => Promise<unknown>;
  onDismissError: () => void;
  onOpenMemory: () => void;
  onOpenApprovals: () => void;
}

/**
 * G2-09 Consolidated AGENT SRIA Three-Pane Workspace:
 *  - Left Rail: Tasks & History (`TaskRail`)
 *  - Center: Conversation & Governed Results (`ConversationCanvas`)
 *  - Right Panel: Collapsible Agent Activity (`ActivityPanel`, drawer on small viewports)
 *  - Modal Drawer: Evidence, Lineage & Verification (`EvidenceDrawer`)
 */
export const AgentWorkspacePage: React.FC<AgentWorkspacePageProps> = ({
  runs,
  activeRun,
  events,
  streamMode,
  visibility,
  maxVisibility,
  pendingApprovalCount,
  systemStatus,
  isLoading,
  isReopened,
  errorMessage,
  periodSeries,
  buSlices,
  comparisonData,
  comparisonMode,
  feedbacks,
  onChangeVisibility,
  onNewTask,
  onSelectRun,
  onRenameTask,
  onSearchServer,
  onSubmitPrompt,
  onFollowUp,
  onSubmitClarification,
  onApproveStep,
  onRejectStep,
  onEditPlan,
  onCancelRun,
  onPauseRun,
  onResumeRun,
  onRetryRun,
  onRetryStep,
  onSubmitFeedback,
  onDismissError,
  onOpenMemory,
  onOpenApprovals,
}) => {
  const [activityCollapsed, setActivityCollapsed] = useState(false);
  const [mobileRailOpen, setMobileRailOpen] = useState(false);
  const [mobileActivityOpen, setMobileActivityOpen] = useState(false);
  const [evidenceOpen, setEvidenceOpen] = useState(false);

  const shellClass = activityCollapsed
    ? 'sria-agent-shell sria-agent-shell--activity-collapsed'
    : 'sria-agent-shell';

  return (
    <div data-testid="agent-sria-workspace">
      {/* Compact drawer toggle strip on tablet/mobile widths */}
      <div className="sria-mobile-strip">
        <button
          type="button"
          data-testid="mobile-tasks-drawer-btn"
          onClick={() => setMobileRailOpen(true)}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
            padding: '5px 10px',
            borderRadius: 7,
            border: '1px solid var(--border-strong)',
            background: 'var(--surface-subtle)',
            color: 'var(--text-primary)',
            fontSize: 12,
            fontWeight: 650,
          }}
        >
          <ListTodo size={14} />
          <span>{WORKSPACE_STRINGS.nav.tasksDrawer} ({runs.length})</span>
        </button>

        <button
          type="button"
          data-testid="mobile-activity-drawer-btn"
          onClick={() => setMobileActivityOpen(true)}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
            padding: '5px 10px',
            borderRadius: 7,
            border: '1px solid var(--border-strong)',
            background: 'var(--surface-subtle)',
            color: 'var(--text-primary)',
            fontSize: 12,
            fontWeight: 650,
          }}
        >
          <Activity size={14} />
          <span>{WORKSPACE_STRINGS.nav.activityDrawer}</span>
        </button>
      </div>

      {(mobileRailOpen || mobileActivityOpen) && (
        <div
          className="sria-drawer-backdrop"
          onClick={() => {
            setMobileRailOpen(false);
            setMobileActivityOpen(false);
          }}
          aria-hidden="true"
        />
      )}

      <div className={shellClass}>
        <TaskRail
          runs={runs}
          activeRunId={activeRun?.runId ?? null}
          pendingApprovalCount={pendingApprovalCount}
          isDrawer={mobileRailOpen}
          onCloseDrawer={mobileRailOpen ? () => setMobileRailOpen(false) : undefined}
          onNewTask={onNewTask}
          onSelectRun={onSelectRun}
          onRenameTask={onRenameTask}
          onSearchServer={onSearchServer}
          onOpenMemory={onOpenMemory}
          onOpenApprovals={onOpenApprovals}
        />

        <div style={{ position: 'relative', minWidth: 0 }}>
          {activityCollapsed && (
            <button
              type="button"
              data-testid="activity-expand-btn"
              onClick={() => setActivityCollapsed(false)}
              aria-label="Expand Agent Activity Panel"
              style={{
                position: 'absolute',
                top: 14,
                right: 16,
                zIndex: 20,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                padding: '5px 10px',
                borderRadius: 7,
                border: '1px solid var(--border-strong)',
                background: 'var(--surface)',
                color: 'var(--text-primary)',
                fontSize: 12,
                fontWeight: 650,
                boxShadow: 'var(--shadow-xs)',
              }}
            >
              <PanelRightOpen size={14} />
              <span>Activity</span>
            </button>
          )}

          <ConversationCanvas
            run={activeRun}
            systemStatus={systemStatus}
            isLoading={isLoading}
            isReopened={isReopened}
            errorMessage={errorMessage}
            periodSeries={periodSeries}
            buSlices={buSlices}
            comparisonData={comparisonData}
            comparisonMode={comparisonMode}
            feedbacks={feedbacks}
            onSubmitPrompt={onSubmitPrompt}
            onFollowUp={onFollowUp}
            onSubmitClarification={onSubmitClarification}
            onApproveStep={onApproveStep}
            onRejectStep={onRejectStep}
            onEditPlan={onEditPlan}
            onCancelRun={onCancelRun}
            onOpenEvidence={() => setEvidenceOpen(true)}
            onSubmitFeedback={onSubmitFeedback}
            onDismissError={onDismissError}
          />
        </div>

        {(!activityCollapsed || mobileActivityOpen) && (
          <ActivityPanel
            run={activeRun}
            events={events}
            streamMode={streamMode}
            visibility={visibility}
            maxVisibility={maxVisibility}
            isDrawer={mobileActivityOpen}
            onChangeVisibility={onChangeVisibility}
            onCloseOrCollapse={() => {
              if (mobileActivityOpen) setMobileActivityOpen(false);
              else setActivityCollapsed(true);
            }}
            onOpenEvidence={() => setEvidenceOpen(true)}
            onPause={onPauseRun}
            onResume={onResumeRun}
            onCancel={onCancelRun}
            onRetry={onRetryRun}
            onRetryStep={onRetryStep}
          />
        )}
      </div>

      <EvidenceDrawer
        open={evidenceOpen}
        onClose={() => setEvidenceOpen(false)}
        run={activeRun}
      />
    </div>
  );
};

