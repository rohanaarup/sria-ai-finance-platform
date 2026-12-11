/**
 * Run engine types and small pure helpers (G2-19 split of run-engine.ts).
 * Responsibility: the shapes the engine passes around (options, input, in-memory run record) and a few pure functions. No behaviour lives here.
 * Size ceiling: 250 lines.
 */
import {
  createHash
} from 'node:crypto';
import type {
  AgentGoal,
  AgentPlan,
  AnalyzeTrendResult,
  ApprovalRequestView,
  ComparisonResult,
  CompletionQuality,
  ContextUsedDisclosure,
  DashboardRequest,
  DashboardSpec,
  ExplainVarianceResult,
  ModelInfo,
  PlanPreviewView,
  PlanRevisionView,
  PolicyDecisionRecord,
  PreferenceKey,
  ProvenanceV2,
  ReportDocument,
  RunBudget,
  RunFailureCode,
  RunState,
  StepStatus,
  TaskState
} from '@sria/contracts';
import {
  ToolRegistry,
  type ExecutionContext
} from '../../ai/tool-registry.ts';
import type {
  GetFinanceMetricsResult
} from '../../ai/tools/get-finance-metrics.ts';
import {
  GoalService
} from '../../ai/goal/goal-service.ts';
import type {
  ConversationReply
} from '../../ai/goal/goal-service.ts';
import type {
  LLMGateway
} from '../../ai/gateway/llm-gateway.ts';
import {
  redact
} from '../../ai/gateway/redaction.ts';
import {
  TemplatePlanner
} from '../planner/template-planner.ts';
import {
  LLMPlanner
} from '../planner/llm-planner.ts';
import {
  RunEventBus
} from '../events/event-bus.ts';
import {
  type AssembledContextPack
} from '../context/context-manager.ts';
import {
  PolicyDecisionPoint
} from '../policy/decision-point.ts';
import {
  ApprovalService
} from '../approvals/approval-service.ts';
import {
  RunStateMachine
} from './state-machine.ts';
import {
  BudgetTracker
} from './budgets.ts';
import {
  IdempotencyStore
} from './idempotency.ts';
import {
  PlanValidator,
  type PolicyHook
} from './plan-validator.ts';
import {
  StepExecutor,
  type StepAttemptResult
} from './executor.ts';
import {
  Observer
} from './observer.ts';
import {
  Replanner,
  type ReplanStrategy
} from './replanner.ts';
import {
  Responder
} from './responder.ts';
import {
  AgentTracer
} from './telemetry.ts';

export interface RunEngineOptions {
  registry?: ToolRegistry;
  goalService?: GoalService;
  templatePlanner?: TemplatePlanner;
  llmPlanner?: LLMPlanner;
  /** G2-16: the gateway used to label each run (mock / replay / live, provider, models, cost). Default: the planner's, goal service's or shared gateway. */
  gateway?: LLMGateway;
  planValidator?: PlanValidator;
  policyHook?: PolicyHook;
  executor?: StepExecutor;
  observer?: Observer;
  replanner?: Replanner;
  replanStrategy?: ReplanStrategy;
  responder?: Responder;
  eventBus?: RunEventBus;
  tracer?: AgentTracer;
  idempotencyStore?: IdempotencyStore;
  policyDecisionPoint?: PolicyDecisionPoint;
  approvalService?: ApprovalService;
  maxToolRetries?: number;
  retryBaseDelayMs?: number;
  retryJitterMs?: number;
  maxConcurrentPerUser?: number;
  rateLimitPerMin?: number;
  useLlmPlanner?: boolean;
  useModelResponder?: boolean;
}

export interface StartRunInput {
  prompt?: string;
  conversationId?: string;
  request?: DashboardRequest;
  goal?: AgentGoal;
  prePlanned?: AgentPlan;
  currentSpec?: DashboardSpec;
  ctx: ExecutionContext;
  budget?: Partial<RunBudget>;
  idempotencyKey?: string;
  useLlmPlanner?: boolean;
  useModelResponder?: boolean;
  sync?: boolean;
}

export class RunConcurrencyError extends Error {
  readonly statusCode = 429;
  constructor(message: string) {
    super(message);
    this.name = 'RunConcurrencyError';
  }
}

export class RunRateLimitError extends Error {
  readonly statusCode = 429;
  constructor(message: string) {
    super(message);
    this.name = 'RunRateLimitError';
  }
}

export class RunNotFoundError extends Error {
  readonly statusCode = 404;
  constructor(runId: string) {
    super(`Run '${runId}' not found.`);
    this.name = 'RunNotFoundError';
  }
}

export interface StoredStepState {
  stepId: string;
  stepNumber: number;
  revision: number;
  tool: string;
  purpose: string;
  args: Record<string, unknown>;
  idempotencyKey: string;
  status: StepStatus;
  attempt: number;
  durationMs: number | null;
  errorCode: string | null;
  errorMessage: string | null;
  verdict: string | null;
  verdictReason: string | null;
  outputDigest: Record<string, unknown> | null;
}

export interface InternalRunRecord {
  /** G2-17: first-attempt outcomes of independent pure read steps that were run concurrently (in memory, consumed once, in plan order) */
  prefetched?: Map<string, StepAttemptResult>;
  /** G2-16b: the conversation reply for a general_chat goal (in memory only; the run finishes in the same pass) */
  conversationReply?: ConversationReply;
  runId: string;
  conversationId: string | null;
  tenantId: string;
  userId: string;
  userRoles: string[];
  idempotencyKey: string | null;
  taskTitle: string | null;
  rawPrompt: string | null;
  promptDigest: string | null;
  request?: DashboardRequest;
  currentSpec?: DashboardSpec;
  fsm: RunStateMachine;
  goal: AgentGoal | null;
  activePlan: AgentPlan | null;
  budgets: BudgetTracker;
  completionQuality: CompletionQuality | null;
  failureCode: RunFailureCode | null;
  failureReason: string | null;
  finalAnswer: string | null;
  dashboardSpec: DashboardSpec | null;
  contextUsed: ContextUsedDisclosure | null;
  contextPack: AssembledContextPack | null;
  activeTaskState: TaskState | null;
  activePreferences: Partial<Record<PreferenceKey, string>>;
  planPreview: PlanPreviewView | null;
  policyDecisions: PolicyDecisionRecord[];
  approvals: ApprovalRequestView[];
  pausedReason: string | null;
  pauseRequested: boolean;
  traceId: string;
  startedAt: string;
  finishedAt: string | null;
  steps: StoredStepState[];
  revisions: PlanRevisionView[];
  toolResults: GetFinanceMetricsResult[];
  comparisons: ComparisonResult[];
  variances: ExplainVarianceResult[];
  trends: AnalyzeTrendResult[];
  reports: ReportDocument[];
  provenances: ProvenanceV2[];
  directNotes: string[];
  artifacts: Record<string, unknown>;
  qualityWarnings: string[];
  clarificationQuestions: Array<{ parameter: string; question: string; options?: string[] }>;
  /** G2-16: why this run is in safe mode (model unavailable, deterministic path used). In memory only; empty = not in safe mode. */
  safeModeReasons?: string[];
  /** G2-16: the model label recorded when the run was created/updated (persisted, so a reopened run never takes the CURRENT gateway's label). */
  recordedModelInfo?: ModelInfo | null;
}

/** Parse a stored model label; null when absent or invalid (older runs: "model not recorded"). */
export function parseRecordedModelInfo(raw: unknown): ModelInfo | null {
  if (typeof raw !== 'string' || !raw) return null;
  try {
    const v = JSON.parse(raw);
    return v && (v.mode === 'mock' || v.mode === 'replay' || v.mode === 'live') ? (v as ModelInfo) : null;
  } catch {
    return null;
  }
}

export const ACTIVE_NON_WAITING_STATES: ReadonlySet<RunState> = new Set([
  'CREATED',
  'UNDERSTANDING',
  'PLANNING',
  'ACTING',
  'OBSERVING',
  'REPLANNING',
  'RESPONDING',
  'PAUSED'
]);

export function sha256Hex(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

export function deterministicUuid(seed: string): string {
  const h = sha256Hex(seed);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

export function makePromptDigest(prompt: string | undefined): string | null {
  if (!prompt) return null;
  const cleaned = redact(prompt.replace(/\s+/g, ' ').trim()).text;
  const preview = cleaned.length > 180 ? `${cleaned.slice(0, 177)}...` : cleaned;
  return `${preview} (sha256:${sha256Hex(prompt).slice(0, 12)})`;
}
