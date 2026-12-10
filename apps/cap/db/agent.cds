namespace sria.finance;

using { cuid, managed } from '@sap/cds/common';

/**
 * Persisted Agent Run (G2-05, ADR-009).
 * Stores metadata, state machine status, budgets, and redacted digests ONLY.
 * Raw financial ledger rows and chain-of-thought are NEVER stored here.
 */
entity AgentRuns : cuid, managed {
  tenantId          : String(100) not null;
  userId            : String(100) not null;
  conversationId    : String(64);
  state             : String(30) not null;
  idempotencyKey    : String(64);
  taskTitle         : String(160);
  promptDigest      : String(300);
  goalJson          : LargeString;
  activePlanJson    : LargeString;
  budgetJson        : LargeString not null;
  usageJson         : LargeString not null;
  completionQuality : String(20);
  failureCode       : String(40);
  failureReason     : String(500);
  finalAnswer       : LargeString;
  dashboardSpecJson : LargeString;
  contextUsedJson   : LargeString;
  planPreviewJson   : LargeString;
  policyDecisionsJson : LargeString;
  modelInfoJson     : LargeString;
  pausedReason      : String(400);
  traceId           : String(64);
  startedAt         : Timestamp;
  finishedAt        : Timestamp;
  steps             : Composition of many AgentSteps on steps.run = $self;
  events            : Composition of many AgentEvents on events.run = $self;
  revisions         : Composition of many PlanRevisions on revisions.run = $self;
}

/**
 * Individual step execution record inside an AgentRun (metadata & digests only).
 */
entity AgentSteps : cuid, managed {
  run              : Association to AgentRuns not null;
  tenantId         : String(100) not null;
  stepId           : String(64) not null;
  stepNumber       : Integer not null;
  revision         : Integer not null default 0;
  tool             : String(80) not null;
  purpose          : String(400) not null;
  argsJson         : LargeString not null;
  idempotencyKey   : String(64) not null;
  status           : String(30) not null;
  attempt          : Integer not null default 0;
  durationMs       : Integer;
  errorCode        : String(40);
  errorMessage     : String(500);
  outputDigestJson : LargeString;
  verdict          : String(20);
  verdictReason    : String(400);
}

/**
 * Append-only, ordered event log for SSE streaming, Last-Event-ID resume, and Run Inspector.
 */
entity AgentEvents : cuid {
  run         : Association to AgentRuns not null;
  tenantId    : String(100) not null;
  seq         : Integer not null;
  ts          : Timestamp not null;
  type        : String(40) not null;
  stepId      : String(64);
  status      : String(30) not null;
  summary     : String(500) not null;
  purpose     : String(400);
  payloadJson : LargeString;
  visibility  : String(16) not null default 'user';
}

/**
 * Bounded plan revisions (<= 2 per run), each with reason, diff, and validated plan snapshot.
 */
entity PlanRevisions : cuid {
  run      : Association to AgentRuns not null;
  tenantId : String(100) not null;
  revision : Integer not null;
  ts       : Timestamp not null;
  reason   : String(400) not null;
  diffJson : LargeString not null;
  planJson : LargeString not null;
}

/**
 * G2-09 Feedback Events: Rating + reason attached to a run.
 * Never persists monetary amounts, ledger rows, or private credentials.
 */
entity FeedbackEvents : cuid, managed {
  run      : Association to AgentRuns not null;
  tenantId : String(100) not null;
  userId   : String(100) not null;
  rating   : String(10) not null;
  category : String(32) not null;
  comment  : String(400);
}

