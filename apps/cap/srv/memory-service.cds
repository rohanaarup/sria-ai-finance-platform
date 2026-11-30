/**
 * MemoryService — CDS Definition (G2-07).
 *
 * Exposes governed conversation continuity, explicit whitelisted user preferences,
 * verified deletion/forgetting, reference re-fetch (with authorization re-check),
 * and retention cleanup.
 *
 * Every endpoint enforces AuthGuard authentication plus strict (tenantId, userId)
 * ownership scoping.
 */
using { sria.finance as my } from '../db/schema';

service MemoryService @(path: '/api/memory', requires: ['FinanceAnalyst', 'FinanceManager', 'TenantAdmin']) {
  function GetMemory() returns {
    memoryJson : LargeString;
  };

  function ListConversations(
    limit : Integer
  ) returns {
    conversationsJson : LargeString;
  };

  function GetConversation(
    conversationId : String not null
  ) returns {
    conversationJson : LargeString;
  };

  action DeleteConversation(
    conversationId : String not null
  ) returns {
    resultJson : LargeString;
  };

  action SetPreference(
    key       : String not null,
    value     : String not null,
    confirmed : Boolean not null,
    enabled   : Boolean
  ) returns {
    preferenceJson : LargeString;
  };

  action DeletePreference(
    key : String not null
  ) returns {
    resultJson : LargeString;
  };

  action ToggleMemory(
    enabled : Boolean not null
  ) returns {
    memoryEnabled : Boolean;
  };

  action ForgetMemory(
    scope    : String not null,
    targetId : String
  ) returns {
    resultJson : LargeString;
  };

  /**
   * Retrieve earlier run or dashboard results by reference ID:
   * re-checks (tenantId, userId) + EntityAccess permissions and re-fetches
   * live numbers via the FinancialPerformance data product (never cached numbers).
   */
  action ResolveReference(
    kind     : String not null,
    targetId : String not null
  ) returns {
    referenceJson : LargeString;
  };

  @(requires: 'TenantAdmin')
  action RunRetentionCleanup(
    asOfIso : String
  ) returns {
    reportJson : LargeString;
  };
}

