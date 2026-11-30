/**
 * AgentService — CDS Definition (G2-05).
 *
 * Exposes bounded Plan–Act–Observe agent execution to the Run Inspector UI
 * and API clients. All operations enforce server-side authentication plus
 * strict tenantId and userId ownership checks.
 */
using { sria.finance as my } from '../../db/schema';

service AgentService @(path: '/api/agent', requires: ['FinanceAnalyst','FinanceManager','TenantAdmin']) {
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
    runId : String not null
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
}

