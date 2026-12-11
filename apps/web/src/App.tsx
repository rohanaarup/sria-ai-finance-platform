import { useState, useEffect } from 'react';
import { AppShell } from './components/layout/AppShell';
import { SystemSettingsDialog } from './components/layout/SystemSettingsDialog';
import { CommandPalette } from './components/ui/CommandPalette';
import { MetricCatalog } from './components/semantic/MetricCatalog';
import { MemoryPanel } from './components/memory/MemoryPanel';
import { ApprovalInbox } from './components/agent/ApprovalInbox';
import { HomeOverviewPage } from './pages/HomeOverviewPage';
import { AgentWorkspacePage } from './pages/AgentWorkspacePage';
import { WorkspacePage } from './pages/WorkspacePage';
import { MyDashboardsPage } from './pages/MyDashboardsPage';
import { QualityPage } from './pages/admin/QualityPage';
import { CapabilitiesPage } from './pages/admin/CapabilitiesPage';
import { TraceViewerPage } from './pages/TraceViewerPage';
import { useFinanceWorkspace } from './hooks/useFinanceWorkspace';
import { useTheme } from './hooks/useTheme';

export default function App() {
  const ws = useFinanceWorkspace();
  const { theme, toggleTheme } = useTheme();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [commandOpen, setCommandOpen] = useState(false);
  const [catalogOpen, setCatalogOpen] = useState(false);
  const [memoryOpen, setMemoryOpen] = useState(false);
  const [approvalsOpen, setApprovalsOpen] = useState(false);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCommandOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  return (
    <AppShell
      currentView={ws.currentView}
      onNavigate={ws.setCurrentView}
      activeTitle={ws.currentSpec.title}
      savedDashboards={ws.savedDashboards}
      recentDashboards={ws.recentDashboards}
      activeDashboardId={ws.activeDashboardDbId || ws.currentSpec.dashboardId}
      onOpenSavedDashboard={ws.handleOpenSaved}
      onSelectRecentDashboard={ws.handleOpenRecent}
      onOpenSystemSettings={() => setSettingsOpen(true)}
      onOpenCommandPalette={() => setCommandOpen(true)}
      onOpenMetricCatalog={() => setCatalogOpen(true)}
      onOpenMemoryPanel={() => {
        void ws.refreshMemorySnapshot();
        setMemoryOpen(true);
      }}
      onOpenApprovals={() => {
        void ws.refreshApprovals();
        setApprovalsOpen(true);
      }}
      pendingApprovalCount={ws.pendingApprovalCount}
      isAdmin={ws.viewerContext.maxVisibility === 'admin'}
      viewerUserId={ws.viewerContext.userId}
      viewerOrg={ws.viewerContext.organizationId}
      theme={theme}
      onToggleTheme={toggleTheme}
      systemStatus={ws.systemStatus}
      dataSourceSummary={{
        sourceType: ws.currentSpec.dataProvenance.sourceType,
        sourceSystem: ws.currentSpec.dataProvenance.sourceSystem,
        isSynthetic: ws.currentSpec.dataProvenance.isSynthetic,
      }}
    >
      {ws.currentView === 'overview' ? (
        <HomeOverviewPage
          systemStatus={ws.systemStatus}
          recentRunCount={ws.agentRuns.length}
          savedDashboardCount={ws.savedDashboards.length}
          pendingApprovalCount={ws.pendingApprovalCount}
          onOpenAgentBot={() => ws.setCurrentView('agent')}
          onOpenTemplateStudio={() => ws.setCurrentView('studio')}
          onOpenActiveCanvas={() => ws.setCurrentView('canvas')}
          onOpenDashboards={() => ws.setCurrentView('dashboards')}
          onOpenApprovals={() => {
            void ws.refreshApprovals();
            setApprovalsOpen(true);
          }}
          onOpenMemory={() => {
            void ws.refreshMemorySnapshot();
            setMemoryOpen(true);
          }}
          onLaunchStarterPrompt={(prompt) => {
            ws.setCurrentView('agent');
            void ws.handlePromptSubmit(prompt);
          }}
        />
      ) : ws.currentView === 'agent' ? (
        <AgentWorkspacePage
          runs={ws.agentRuns}
          activeRun={ws.agentRun}
          events={ws.agentEvents}
          streamMode={ws.agentStreamMode}
          visibility={ws.visibility}
          maxVisibility={ws.viewerContext.maxVisibility}
          pendingApprovalCount={ws.pendingApprovalCount}
          systemStatus={ws.systemStatus}
          isLoading={ws.isLoading}
          isReopened={ws.isReopenedRun}
          errorMessage={ws.errorMessage}
          periodSeries={ws.periodSeries}
          buSlices={ws.buSlices}
          comparisonData={ws.comparisonData}
          comparisonMode={ws.comparisonMode}
          feedbacks={ws.agentFeedbacks}
          onChangeVisibility={(lvl) => void ws.setVisibility(lvl)}
          onNewTask={ws.handleNewAgentTask}
          onSelectRun={(runId) => void ws.handleReopenRun(runId)}
          onRenameTask={ws.handleRenameTask}
          onSearchServer={ws.handleSearchRuns}
          onSubmitPrompt={ws.handlePromptSubmit}
          onFollowUp={ws.handleFollowUp}
          onSubmitClarification={ws.handleSubmitAgentClarification}
          onApproveStep={ws.handleApproveStep}
          onRejectStep={ws.handleRejectStep}
          onEditPlan={ws.handleEditPlan}
          onCancelRun={ws.handleCancelRun}
          onPauseRun={ws.handlePauseRun}
          onResumeRun={ws.handleResumeRun}
          onRetryRun={ws.handleRetryRun}
          onRetryStep={ws.handleRetryStep}
          onSubmitFeedback={ws.handleSubmitFeedback}
          onDismissError={() => ws.setErrorMessage(null)}
          onOpenMemory={() => {
            void ws.refreshMemorySnapshot();
            setMemoryOpen(true);
          }}
          onOpenApprovals={() => {
            void ws.refreshApprovals();
            setApprovalsOpen(true);
          }}
        />
      ) : ws.currentView === 'dashboards' ? (
        <MyDashboardsPage
          dashboards={ws.savedDashboards}
          recentDashboards={ws.recentDashboards}
          onOpenSaved={ws.handleOpenSaved}
          onOpenRecent={ws.handleOpenRecent}
          onRename={ws.handleRenameDashboard}
          onDuplicate={ws.handleDuplicateSaved}
          onShare={ws.handleShareDashboard}
          onDelete={ws.handleDeleteDashboard}
          onCreateNew={() => ws.setCurrentView('studio')}
        />
      ) : ws.currentView === 'trace' ? (
        <TraceViewerPage />
      ) : ws.currentView === 'capabilities' ? (
        <CapabilitiesPage maxVisibility={ws.viewerContext.maxVisibility} />
      ) : ws.currentView === 'quality' ? (
        <QualityPage
          maxVisibility={ws.viewerContext.maxVisibility}
          organizationId={ws.viewerContext.organizationId}
        />
      ) : (
        <WorkspacePage
          mode={ws.currentView === 'canvas' ? 'canvas' : 'studio'}
          onSwitchMode={(m) => ws.setCurrentView(m)}
          onOpenAgentBot={() => ws.setCurrentView('agent')}
          currentSpec={ws.currentSpec}
          periodSeries={ws.periodSeries}
          buSlices={ws.buSlices}
          comparisonData={ws.comparisonData}
          comparisonMode={ws.comparisonMode}
          isLoading={ws.isLoading}
          currentStep={ws.currentStep}
          agentRun={ws.agentRun}
          agentEvents={ws.agentEvents}
          agentStreamMode={ws.agentStreamMode}
          onCancelRun={ws.handleCancelRun}
          onRetryRun={ws.handleRetryRun}
          onPauseRun={ws.handlePauseRun}
          onResumeRun={ws.handleResumeRun}
          onRetryStep={ws.handleRetryStep}
          onApproveStep={ws.handleApproveStep}
          onRejectStep={ws.handleRejectStep}
          onEditPlan={ws.handleEditPlan}
          onSubmitAgentClarification={ws.handleSubmitAgentClarification}
          clarifications={ws.clarifications}
          understood={ws.understood}
          errorMessage={ws.errorMessage}
          isStale={ws.isStale}
          hasUnsavedChanges={ws.hasUnsavedChanges}
          activeDashboardDbId={ws.activeDashboardDbId}
          visibleSections={ws.visibleSections}
          preferredChartMode={ws.preferredChartMode}
          explanationNote={ws.explanationNote}
          renameDialogOpen={ws.renameDialogOpen}
          shareDialogOpen={ws.shareDialogOpen}
          onPromptSubmit={ws.handlePromptSubmit}
          onSelectTemplate={ws.handleSelectTemplate}
          onClarificationOption={ws.handleClarificationOption}
          onCancelClarification={() => ws.setClarifications(null)}
          onDismissError={() => ws.setErrorMessage(null)}
          onApplyFilter={ws.applyFilterChange}
          onToggleSection={ws.toggleSection}
          onRefresh={ws.handleRefresh}
          onSave={ws.handleSave}
          onOpenRename={() => ws.setRenameDialogOpen(true)}
          onCloseRename={() => ws.setRenameDialogOpen(false)}
          onConfirmRename={ws.handleRenameCurrent}
          onDuplicate={ws.handleDuplicateCurrent}
          onOpenShare={() => ws.setShareDialogOpen(true)}
          onCloseShare={() => ws.setShareDialogOpen(false)}
          onConfirmShare={ws.handleShareDashboard}
          onExportCsv={ws.exportCsv}
          onExportJson={ws.exportJson}
          onFollowUp={ws.handleFollowUp}
        />
      )}

      <SystemSettingsDialog
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        systemStatus={ws.systemStatus}
        metrics={ws.approvedMetrics}
      />

      <CommandPalette
        open={commandOpen}
        onClose={() => setCommandOpen(false)}
        theme={theme}
        onToggleTheme={toggleTheme}
        onGoStudio={() => ws.setCurrentView('studio')}
        onGoCanvas={() => ws.setCurrentView('canvas')}
        onGoSaved={() => ws.setCurrentView('dashboards')}
        onRunPrompt={(prompt, cmp) => ws.handlePromptSubmit(prompt, { compareEntities: cmp })}
        onOpenMetricCatalog={() => setCatalogOpen(true)}
      />

      <MetricCatalog open={catalogOpen} onClose={() => setCatalogOpen(false)} />

      <MemoryPanel
        open={memoryOpen}
        onClose={() => setMemoryOpen(false)}
        snapshot={ws.memorySnapshot}
        activeConversationId={ws.activeConversationId}
        onRefresh={() => void ws.refreshMemorySnapshot()}
        onToggleMemory={ws.handleToggleMemory}
        onSavePreference={ws.handleSavePreference}
        onDeletePreference={ws.handleDeletePreference}
        onSelectConversation={ws.handleSelectConversation}
        onStartNewConversation={ws.handleNewConversation}
        onDeleteConversation={ws.handleDeleteConversation}
        onForgetAll={ws.handleForgetAllMemory}
      />

      <ApprovalInbox
        open={approvalsOpen}
        onClose={() => setApprovalsOpen(false)}
        approvals={ws.approvals}
        onRefresh={() => void ws.refreshApprovals()}
        onApprove={ws.handleApproveStep}
        onReject={ws.handleRejectStep}
      />
    </AppShell>
  );
}
