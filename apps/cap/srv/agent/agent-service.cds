/**
 * AgentService — CDS Definition (G2-05).
 *
 * Exposes bounded Plan–Act–Observe agent execution to the Run Inspector UI
 * and API clients. All operations enforce server-side authentication plus
 * strict tenantId and userId ownership checks.
 */
using { sria.finance as my } from '../../db/schema';

service AgentService @(path: '/api/agent', requires: ['FinanceAnalyst','FinanceManager','RunApprover','TenantAdmin']) {
  action StartRun(
    prompt          : String,
    conversationId  : String,
    requestJson     : LargeString,
    currentSpecJson : LargeString,
    idempotencyKey  : String,
    budgetJson      : LargeString,
    useLlmPlanner   : Boolean,
    sync            : Boolean
  ) returns {
    runJson : LargeString;
  };

  function GetRun(
    runId      : String not null,
    visibility : String
  ) returns {
    runJson : LargeString;
  };

  function ListRuns(
    limit : Integer
  ) returns {
    runsJson : LargeString;
  };

  action CancelRun(
    runId  : String not null,
    reason : String
  ) returns {
    runJson : LargeString;
  };

  action ProvideClarification(
    runId         : String not null,
    clarification : String not null
  ) returns {
    runJson : LargeString;
  };

  action RetryRun(
    runId : String not null
  ) returns {
    runJson : LargeString;
  };

  // G2-08: Policy & Human-in-the-Loop Controls
  function ListApprovals(
    runId  : String,
    status : String,
    limit  : Integer
  ) returns {
    approvalsJson : LargeString;
  };

  action ApproveStep(
    approvalId : String not null,
    comment    : String,
    sync       : Boolean
  ) returns {
    approvalJson : LargeString;
    runJson      : LargeString;
  };

  action RejectStep(
    approvalId : String not null,
    comment    : String
  ) returns {
    approvalJson : LargeString;
    runJson      : LargeString;
  };

  action PauseRun(
    runId  : String not null,
    reason : String
  ) returns {
    runJson : LargeString;
  };

  action ResumeRun(
    runId : String not null,
    sync  : Boolean
  ) returns {
    runJson : LargeString;
  };

  action RetryStep(
    runId  : String not null,
    stepId : String not null,
    sync   : Boolean
  ) returns {
    runJson : LargeString;
  };

  action EditPlan(
    runId     : String not null,
    patchJson : LargeString not null,
    sync      : Boolean
  ) returns {
    runJson : LargeString;
  };

  // G2-09: AGENT SRIA Workspace, Search, Visibility & Non-Sensitive Feedback
  function GetViewerContext() returns {
    viewerJson : LargeString;
  };

  function SearchRuns(
    query : String,
    state : String,
    limit : Integer
  ) returns {
    runsJson : LargeString;
  };

  function GetRunEvents(
    runId      : String not null,
    afterSeq   : Integer,
    visibility : String
  ) returns {
    eventsJson : LargeString;
  };

  action RenameTask(
    runId : String not null,
    title : String not null
  ) returns {
    runJson : LargeString;
  };

  action SubmitFeedback(
    runId    : String not null,
    rating   : String not null,
    category : String not null,
    comment  : String
  ) returns {
    feedbackJson : LargeString;
  };

  function ListFeedback(
    runId : String not null
  ) returns {
    feedbacksJson : LargeString;
  };

  // G2-10: TenantAdmin Read-Only Quality, §16 Telemetry, Alerts & Audit Completeness
  function GetQualityMetrics() returns {
    qualityJson : LargeString;
  };

  function CheckAuditCompleteness(
    limit : Integer
  ) returns {
    auditReportJson : LargeString;
  };

  // G2-17: capability switches (TenantAdmin) and schedules (owner or TenantAdmin). Every capability is OFF by default.
  function GetCapabilities() returns {
    capabilitiesJson : LargeString;
  };

  action SetCapability(
    capability : String not null,
    enabled    : Boolean not null
  ) returns {
    capabilitiesJson : LargeString;
  };

  // G2-17 slice 3 (TenantAdmin): approved-document catalogue and the research domain allowlist
  action AddDocument(
    documentId    : String not null,
    title         : String not null,
    text          : LargeString not null,
    owner         : String not null,
    sensitivity   : String not null,
    retentionDays : Integer not null
  ) returns {
    documentsJson : LargeString;
  };

  function ListDocuments() returns {
    documentsJson : LargeString;
  };

  action RemoveDocument(
    documentId : String not null
  ) returns {
    documentsJson : LargeString;
  };

  action SetResearchDomains(
    domains : many String
  ) returns {
    capabilitiesJson : LargeString;
  };

  function ListSchedules() returns {
    schedulesJson : LargeString;
  };

  action PauseSchedule(
    scheduleId : String not null
  ) returns {
    schedulesJson : LargeString;
  };

  action DeleteSchedule(
    scheduleId : String not null
  ) returns {
    schedulesJson : LargeString;
  };
}

