import React, { useState, useEffect } from 'react';
import { AlertCircle, X, ArrowRight, BarChart2, Bot, Layers } from 'lucide-react';
import type { AgentEvent, AgentGoal, AgentRunView, DashboardSpec, ClarificationQuestion, PlanEditPatch } from '@sria/contracts';
import { TemplateGallery, type DashboardTemplate } from '../components/ai/TemplateGallery';
import { SriaBotAvatar } from '../components/brand/SriaBotAvatar';
import { WorkflowProgressIndicator, type ProgressStep } from '../components/ai/WorkflowProgressIndicator';
import { ClarificationModal } from '../components/ai/ClarificationModal';
import { UnderstoodCard } from '../components/ai/UnderstoodCard';
import { DashboardToolbar, type VisibleSections } from '../components/dashboard/DashboardToolbar';
import { DashboardRenderer } from '../components/dashboard/DashboardRenderer';
import { DataAndBiPanel } from '../components/bi/DataAndBiPanel';
import { FollowUpComposer } from '../components/dashboard/FollowUpComposer';
import { DashboardSkeleton } from '../components/ui/Skeleton';
import { Dialog } from '../components/ui/Dialog';
import { Button } from '../components/ui/Button';
import type {
  BusinessUnitSlice,
  CompanyComparisonPoint,
  PeriodSeriesPoint,
} from '../services/api-client';

interface WorkspacePageProps {
  mode: 'studio' | 'canvas';
  onSwitchMode: (mode: 'studio' | 'canvas') => void;
  onOpenAgentBot?: () => void;
  currentSpec: DashboardSpec;
  periodSeries: PeriodSeriesPoint[];
  buSlices: BusinessUnitSlice[];
  comparisonData?: CompanyComparisonPoint[];
  comparisonMode: boolean;
  isLoading: boolean;
  currentStep: ProgressStep | null;
  agentRun?: AgentRunView | null;
  agentEvents?: AgentEvent[];
  agentStreamMode?: 'sse' | 'polling' | 'idle';
  onCancelRun?: (runId: string) => void;
  onRetryRun?: (runId: string) => void;
  onPauseRun?: (runId: string) => void;
  onResumeRun?: (runId: string) => void;
  onRetryStep?: (runId: string, stepId: string) => void;
  onApproveStep?: (approvalId: string, comment?: string) => Promise<void> | void;
  onRejectStep?: (approvalId: string, comment?: string) => Promise<void> | void;
  onEditPlan?: (runId: string, patch: PlanEditPatch) => Promise<void> | void;
  onSubmitAgentClarification?: (runId: string, answer: string) => void;
  clarifications: ClarificationQuestion[] | null;
  understood?: { goal: AgentGoal; aiMode?: 'mock' | 'replay' | 'live'; modelId?: string } | null;
  errorMessage: string | null;
  isStale: boolean;
  hasUnsavedChanges: boolean;
  activeDashboardDbId: string | null;
  visibleSections: VisibleSections;
  preferredChartMode?: 'bar' | 'line' | 'area' | 'donut';
  explanationNote?: string | null;
  renameDialogOpen: boolean;
  shareDialogOpen: boolean;
  onPromptSubmit: (prompt: string, options?: { compareEntities?: boolean }) => void;
  onSelectTemplate: (tpl: DashboardTemplate) => void;
  onClarificationOption: (paramName: string, selectedValue: string) => void;
  onCancelClarification: () => void;
  onDismissError: () => void;
  onApplyFilter: (next: {
    companyCode?: string;
    fiscalYear?: number;
    fiscalPeriod?: string;
    compare?: boolean;
  }) => void;
  onToggleSection: (key: keyof VisibleSections) => void;
  onRefresh: () => void;
  onSave: () => void;
  onOpenRename: () => void;
  onCloseRename: () => void;
  onConfirmRename: (newTitle: string) => Promise<void>;
  onDuplicate: () => void;
  onOpenShare: () => void;
  onCloseShare: () => void;
  onConfirmShare: (id: string, userId: string, permission: 'READ' | 'EDIT') => Promise<void>;
  onExportCsv: () => void;
  onExportJson: () => void;
  onFollowUp: (prompt: string) => void;
}

export const WorkspacePage: React.FC<WorkspacePageProps> = ({
  mode,
  onSwitchMode,
  onOpenAgentBot,
  currentSpec,
  periodSeries,
  buSlices,
  comparisonData,
  comparisonMode,
  isLoading,
  currentStep,
  agentRun,
  agentEvents = [],
  agentStreamMode = 'idle',
  onCancelRun,
  onRetryRun,
  onPauseRun,
  onResumeRun,
  onRetryStep,
  onApproveStep,
  onRejectStep,
  onEditPlan,
  onSubmitAgentClarification,
  clarifications,
  understood,
  errorMessage,
  isStale,
  hasUnsavedChanges,
  activeDashboardDbId,
  visibleSections,
  preferredChartMode,
  explanationNote,
  renameDialogOpen,
  shareDialogOpen,
  onPromptSubmit,
  onSelectTemplate,
  onClarificationOption,
  onCancelClarification,
  onDismissError,
  onApplyFilter,
  onToggleSection,
  onRefresh,
  onSave,
  onOpenRename,
  onCloseRename,
  onConfirmRename,
  onDuplicate,
  onOpenShare,
  onCloseShare,
  onConfirmShare,
  onExportCsv,
  onExportJson,
  onFollowUp,
}) => {
  const [titleInput, setTitleInput] = useState(currentSpec.title);
  const [shareUser, setShareUser] = useState('finance_manager');
  const [sharePerm, setSharePerm] = useState<'READ' | 'EDIT'>('READ');

  const [studioEntity, setStudioEntity] = useState<'1000' | '2000' | 'compare'>('1000');
  const [studioYear, setStudioYear] = useState<number>(2026);
  const [studioPeriod, setStudioPeriod] = useState<'all' | '01' | '02'>('all');
  const [studioMetrics, setStudioMetrics] = useState<string[]>([
    'total revenue',
    'total expenses',
    'net profit',
    'profit margin',
  ]);

  const toggleStudioMetric = (label: string) => {
    setStudioMetrics((prev) => {
      if (prev.includes(label)) {
        return prev.length > 1 ? prev.filter((m) => m !== label) : prev;
      }
      return [...prev, label];
    });
  };

  const handleBuildGuidedReport = () => {
    const metricClause = studioMetrics.join(', ');
    const entityClause =
      studioEntity === 'compare'
        ? 'comparing company 1000 vs company 2000'
        : `for company ${studioEntity}`;
    const periodClause = studioPeriod === 'all' ? '' : ` period ${studioPeriod}`;
    const prompt = `Show ${metricClause} ${entityClause} in FY ${studioYear}${periodClause}`;
    onPromptSubmit(prompt, { compareEntities: studioEntity === 'compare' });
  };

  useEffect(() => {
    setTitleInput(currentSpec.title);
  }, [currentSpec.title, renameDialogOpen]);

  const filters = currentSpec.dataProvenance?.appliedFilters || {};
  const companyCode = String(filters['companyCode'] || '1000');
  const fiscalYear = Number(filters['fiscalYear'] || 2026);
  const fiscalPeriod = filters['periodFrom'] ? String(filters['periodFrom']) : 'all';

  return (
    <>
      {mode === 'studio' ? (
        <div className="studio-container animate-fade-in" data-testid="template-studio-page">
          {/* Animated SRIA Bot Attribution Banner — Clear Distinction from Conversational Agent Mode */}
          <div className="sria-studio-attribution">
              <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <SriaBotAvatar mood={isLoading ? 'acting' : 'verified'} size="md" showBadge speaking={isLoading} />
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 13.5, fontWeight: 750, color: 'var(--text-primary)' }}>
                    Template Studio
                  </span>
                  <span
                    className={`sria-voice-meter ${isLoading ? 'sria-voice-meter--active' : ''}`}
                    aria-hidden="true"
                  >
                    <span className="sria-voice-meter__bar" />
                    <span className="sria-voice-meter__bar" />
                    <span className="sria-voice-meter__bar" />
                    <span className="sria-voice-meter__bar" />
                    <span className="sria-voice-meter__bar" />
                  </span>
                  <span
                    style={{
                      fontSize: 10.5,
                      fontWeight: 750,
                      padding: '2px 8px',
                      borderRadius: 999,
                      background: 'var(--accent)',
                      color: 'var(--accent-contrast)',
                    }}
                  >
                    Compiled by AGENT SRIA Bot
                  </span>
                </div>
                <p style={{ margin: '3px 0 0 0', fontSize: 12.5, color: 'var(--text-secondary)' }}>
                  Structured KPI &amp; template builder — zero prompting required. Want open-ended Q&amp;A, variance
                  investigations, or multi-step approvals?
                </p>
              </div>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              {onOpenAgentBot && (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={onOpenAgentBot}
                  icon={<Bot size={14} />}
                >
                  <span>Open AGENT SRIA Bot Chat</span>
                </Button>
              )}
              <Button
                variant="secondary"
                size="sm"
                onClick={() => onSwitchMode('canvas')}
                icon={<BarChart2 size={14} />}
              >
                <span>View Active Dashboard</span>
                <ArrowRight size={13} />
              </Button>
            </div>
          </div>

          {/* Guided Parameter & Metric Configurator (No Duplicate Freeform Chat Box) */}
          <section className="sria-studio-builder" aria-label="Guided Dashboard Configuration">
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Layers size={16} style={{ color: 'var(--accent)' }} />
                <h1 style={{ margin: 0, fontSize: 18, fontWeight: 750, color: 'var(--text-primary)' }}>
                  Guided SAP Report Scope &amp; Metric Picker
                </h1>
              </div>
              <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                Select company, year &amp; metrics — AGENT SRIA Bot builds the verified canvas.
              </span>
            </div>

            <div className="sria-studio-builder__controls">
              <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, fontWeight: 650, color: 'var(--text-primary)' }}>
                Company Scope
                <select
                  aria-label="Template Studio Company Scope"
                  value={studioEntity}
                  onChange={(e) => setStudioEntity(e.target.value as '1000' | '2000' | 'compare')}
                  style={{
                    minHeight: 36,
                    padding: '6px 10px',
                    borderRadius: 8,
                    border: '1px solid var(--border-strong)',
                    background: 'var(--surface-subtle)',
                    color: 'var(--text-primary)',
                    fontSize: 13,
                  }}
                >
                  <option value="1000">Company 1000 (North America)</option>
                  <option value="2000">Company 2000 (EMEA)</option>
                  <option value="compare">Compare 1000 vs 2000</option>
                </select>
              </label>

              <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, fontWeight: 650, color: 'var(--text-primary)' }}>
                Fiscal Year
                <select
                  aria-label="Template Studio Fiscal Year"
                  value={studioYear}
                  onChange={(e) => setStudioYear(Number(e.target.value))}
                  style={{
                    minHeight: 36,
                    padding: '6px 10px',
                    borderRadius: 8,
                    border: '1px solid var(--border-strong)',
                    background: 'var(--surface-subtle)',
                    color: 'var(--text-primary)',
                    fontSize: 13,
                  }}
                >
                  <option value={2026}>FY 2026 (Current)</option>
                  <option value={2025}>FY 2025</option>
                </select>
              </label>

              <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, fontWeight: 650, color: 'var(--text-primary)' }}>
                Period Window
                <select
                  aria-label="Template Studio Period Window"
                  value={studioPeriod}
                  onChange={(e) => setStudioPeriod(e.target.value as 'all' | '01' | '02')}
                  style={{
                    minHeight: 36,
                    padding: '6px 10px',
                    borderRadius: 8,
                    border: '1px solid var(--border-strong)',
                    background: 'var(--surface-subtle)',
                    color: 'var(--text-primary)',
                    fontSize: 13,
                  }}
                >
                  <option value="all">Full Fiscal Year</option>
                  <option value="01">Period 01</option>
                  <option value="02">Period 02</option>
                </select>
              </label>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12, paddingTop: 4 }}>
              <div className="sria-studio-metric-pills" role="group" aria-label="Select governed metrics">
                {[
                  { key: 'total revenue', label: 'Total Revenue' },
                  { key: 'total expenses', label: 'Total Expenses' },
                  { key: 'net profit', label: 'Net Profit' },
                  { key: 'profit margin', label: 'Profit Margin' },
                ].map((m) => {
                  const selected = studioMetrics.includes(m.key);
                  return (
                    <button
                      key={m.key}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => toggleStudioMetric(m.key)}
                      className={`sria-studio-metric-pill ${selected ? 'sria-studio-metric-pill--active' : ''}`}
                    >
                      {m.label}
                    </button>
                  );
                })}
              </div>

              <button
                type="button"
                data-testid="studio-build-report-btn"
                disabled={isLoading}
                onClick={handleBuildGuidedReport}
                className="sria-btn-hero-primary"
              >
                <SriaBotAvatar mood={isLoading ? 'acting' : 'idle'} size="sm" />
                <span>{isLoading ? 'SRIA Bot Building...' : 'Build Report with SRIA Bot'}</span>
                <ArrowRight size={14} />
              </button>
            </div>
          </section>

          {(currentStep || agentRun || agentEvents.length > 0) && (
            <WorkflowProgressIndicator
              currentStep={currentStep}
              run={agentRun}
              events={agentEvents}
              streamMode={agentStreamMode}
              onCancel={onCancelRun}
              onRetry={onRetryRun}
              onPause={onPauseRun}
              onResume={onResumeRun}
              onRetryStep={onRetryStep}
              onApproveStep={onApproveStep}
              onRejectStep={onRejectStep}
              onEditPlan={onEditPlan}
              onSubmitClarification={onSubmitAgentClarification}
            />
          )}

          {understood && !agentRun?.goal && <UnderstoodCard goal={understood.goal} aiMode={understood.aiMode} modelId={understood.modelId} />}

          {errorMessage && (
            <div
              role="alert"
              style={{
                display: 'flex',
                alignItems: 'flex-start',
                justifyContent: 'space-between',
                gap: 12,
                padding: '12px 16px',
                borderRadius: 10,
                background: 'var(--negative-subtle)',
                border: '1px solid var(--negative-border)',
                color: 'var(--negative)',
                fontSize: 13,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'flex-start', gap: 9 }}>
                <AlertCircle size={16} style={{ flexShrink: 0, marginTop: 2 }} />
                <span>{errorMessage}</span>
              </div>
              <button
                type="button"
                onClick={onDismissError}
                aria-label="Dismiss error"
                style={{ background: 'none', border: 'none', color: 'inherit', padding: 2 }}
              >
                <X size={14} />
              </button>
            </div>
          )}

          <TemplateGallery onSelectTemplate={onSelectTemplate} isLoading={isLoading} />
        </div>
      ) : (
        <div className="workspace-container animate-fade-in">
          {(currentStep || agentRun || agentEvents.length > 0) && (
            <WorkflowProgressIndicator
              currentStep={currentStep}
              run={agentRun}
              events={agentEvents}
              streamMode={agentStreamMode}
              onCancel={onCancelRun}
              onRetry={onRetryRun}
              onPause={onPauseRun}
              onResume={onResumeRun}
              onRetryStep={onRetryStep}
              onApproveStep={onApproveStep}
              onRejectStep={onRejectStep}
              onEditPlan={onEditPlan}
              onSubmitClarification={onSubmitAgentClarification}
            />
          )}

          {understood && !agentRun?.goal && (
            <div style={{ marginBottom: 18 }}>
              <UnderstoodCard goal={understood.goal} aiMode={understood.aiMode} modelId={understood.modelId} />
            </div>
          )}

          {errorMessage && (
            <div
              role="alert"
              style={{
                display: 'flex',
                alignItems: 'flex-start',
                justifyContent: 'space-between',
                gap: 12,
                padding: '12px 16px',
                borderRadius: 10,
                background: 'var(--negative-subtle)',
                border: '1px solid var(--negative-border)',
                color: 'var(--negative)',
                fontSize: 13,
                marginBottom: 18,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'flex-start', gap: 9 }}>
                <AlertCircle size={16} style={{ flexShrink: 0, marginTop: 2 }} />
                <span>{errorMessage}</span>
              </div>
              <button
                type="button"
                onClick={onDismissError}
                aria-label="Dismiss error"
                style={{ background: 'none', border: 'none', color: 'inherit', padding: 2 }}
              >
                <X size={14} />
              </button>
            </div>
          )}

          <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
            <DashboardToolbar
              companyCode={companyCode}
              fiscalYear={fiscalYear}
              fiscalPeriod={fiscalPeriod}
              comparisonMode={comparisonMode}
              isLoading={isLoading}
              isStale={isStale}
              hasUnsavedChanges={hasUnsavedChanges}
              canShare={Boolean(activeDashboardDbId)}
              visibleSections={visibleSections}
              onNewQuery={() => onSwitchMode('studio')}
              onChangeCompany={(cc) => onApplyFilter({ companyCode: cc })}
              onChangeYear={(yr) => onApplyFilter({ fiscalYear: yr })}
              onChangePeriod={(p) => onApplyFilter({ fiscalPeriod: p })}
              onToggleComparison={() => onApplyFilter({ compare: !comparisonMode })}
              onToggleSection={onToggleSection}
              onRefresh={onRefresh}
              onSave={onSave}
              onRename={onOpenRename}
              onDuplicate={onDuplicate}
              onShare={onOpenShare}
              onExportCsv={onExportCsv}
              onExportJson={onExportJson}
            />

            <DataAndBiPanel />

            {isLoading && currentStep ? (
              <DashboardSkeleton />
            ) : (
              <DashboardRenderer
                spec={currentSpec}
                periodSeries={periodSeries}
                buSlices={buSlices}
                comparisonData={comparisonData}
                comparisonMode={comparisonMode}
                isStale={isStale}
                visibleSections={visibleSections}
                preferredChartMode={preferredChartMode}
                explanationNote={explanationNote}
              />
            )}

            <FollowUpComposer onFollowUp={onFollowUp} isLoading={isLoading} />
          </div>
        </div>
      )}

      {clarifications && (
        <ClarificationModal
          questions={clarifications}
          onSelectOption={onClarificationOption}
          onCancel={onCancelClarification}
        />
      )}

      <Dialog
        open={renameDialogOpen}
        onClose={onCloseRename}
        title="Rename Dashboard"
        subtitle="Update the dashboard title without modifying validated calculation data."
        footer={
          <>
            <Button variant="ghost" onClick={onCloseRename}>
              Cancel
            </Button>
            <Button
              variant="primary"
              disabled={!titleInput.trim()}
              onClick={async () => {
                await onConfirmRename(titleInput.trim());
                onCloseRename();
              }}
            >
              Update Title
            </Button>
          </>
        }
      >
        <input
          type="text"
          value={titleInput}
          onChange={(e) => setTitleInput(e.target.value)}
          autoFocus
          style={{
            width: '100%',
            height: 38,
            padding: '0 12px',
            borderRadius: 8,
            border: '1px solid var(--border-strong)',
            background: 'var(--surface-subtle)',
            color: 'var(--text-primary)',
            fontSize: 13.5,
          }}
        />
      </Dialog>

      <Dialog
        open={shareDialogOpen}
        onClose={onCloseShare}
        title="Share Saved Dashboard"
        subtitle="Grant read or edit access within your tenant."
        footer={
          <>
            <Button variant="ghost" onClick={onCloseShare}>
              Cancel
            </Button>
            <Button
              variant="primary"
              disabled={!shareUser.trim() || !activeDashboardDbId}
              onClick={async () => {
                if (activeDashboardDbId) {
                  await onConfirmShare(activeDashboardDbId, shareUser.trim(), sharePerm);
                  onCloseShare();
                }
              }}
            >
              Share Dashboard
            </Button>
          </>
        }
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div>
            <label style={{ display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 5 }}>
              Recipient User ID
            </label>
            <input
              type="text"
              value={shareUser}
              onChange={(e) => setShareUser(e.target.value)}
              style={{
                width: '100%',
                height: 38,
                padding: '0 12px',
                borderRadius: 8,
                border: '1px solid var(--border-strong)',
                background: 'var(--surface-subtle)',
                color: 'var(--text-primary)',
                fontSize: 13.5,
              }}
            />
          </div>
          <div>
            <label style={{ display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 5 }}>
              Permission
            </label>
            <select
              value={sharePerm}
              onChange={(e) => setSharePerm(e.target.value as 'READ' | 'EDIT')}
              className="scope-select"
              style={{ width: '100%', height: 38 }}
            >
              <option value="READ">READ — View only</option>
              <option value="EDIT">EDIT — View &amp; update</option>
            </select>
          </div>
        </div>
      </Dialog>
    </>
  );
};
