namespace sria.finance;

using { cuid, managed } from '@sap/cds/common';

/**
 * G2-07 Conversations, Turns, ConversationSummaries, and UserPreferences.
 *
 * Strictly governed under §10 and Decisions D-13 (retention) & D-18 (whitelist):
 *  - Every row is owned by (tenantId, userId).
 *  - All persisted text passes the sensitive-data filter (pattern + allowlist).
 *  - Raw SAP financial rows, GL accounts, journal entry documents, and full tool
 *    outputs are NEVER stored in any table here.
 */
entity Conversations : cuid, managed {
  tenantId          : String(100) not null;
  userId            : String(100) not null;
  title             : String(200) not null;
  status            : String(20) not null default 'ACTIVE';
  taskStateJson     : LargeString not null;
  pinnedFactsJson   : LargeString not null;
  lastTurnNumber    : Integer not null default 0;
  lastCompactedTurn : Integer not null default 0;
  lastActiveAt      : Timestamp not null;
  expiresAt         : Timestamp;
  turns             : Composition of many Turns on turns.conversation = $self;
  summaries         : Composition of many ConversationSummaries on summaries.conversation = $self;
}

/**
 * Filtered turn history & tool-result digests (never raw rows or full outputs).
 */
entity Turns : cuid, managed {
  conversation          : Association to Conversations not null;
  tenantId              : String(100) not null;
  userId                : String(100) not null;
  turnNumber            : Integer not null;
  runId                 : String(64);
  userTextFiltered      : String(1000) not null;
  assistantTextFiltered : LargeString;
  goalSummaryJson       : LargeString;
  toolDigestsJson       : LargeString;
  pinnedFactsJson       : LargeString;
  compacted             : Boolean not null default false;
  tokenCount            : Integer not null default 0;
  expiresAt             : Timestamp;
}

/**
 * Schema-validated structured summaries of compacted turn ranges.
 */
entity ConversationSummaries : cuid, managed {
  conversation    : Association to Conversations not null;
  tenantId        : String(100) not null;
  userId          : String(100) not null;
  version         : Integer not null;
  fromTurn        : Integer not null;
  toTurn          : Integer not null;
  summaryJson     : LargeString not null;
  pinnedFactsJson : LargeString not null;
  tokenCount      : Integer not null default 0;
  sourceModel     : String(80) not null;
  expiresAt       : Timestamp;
}

/**
 * Explicit, confirmed user preferences restricted to the D-18 whitelist.
 */
entity UserPreferences : cuid, managed {
  tenantId        : String(100) not null;
  userId          : String(100) not null;
  prefKey         : String(60) not null;
  prefValue       : String(120) not null;
  enabled         : Boolean not null default true;
  confirmedByUser : Boolean not null default false;
  source          : String(30) not null default 'ui_panel';
  expiresAt       : Timestamp;
}

/**
 * Per-user memory enablement toggle ('What SRIA remembers' panel disable/enable).
 */
entity UserMemorySettings : cuid, managed {
  tenantId      : String(100) not null;
  userId        : String(100) not null;
  memoryEnabled : Boolean not null default true;
}

