/**
 * Agent Runtime Engine: Plan–Act–Observe Loop (G2-05, ADR-008/009/017).
 *
 * Orchestrates bounded, persisted, idempotent, observable agent runs:
 *  - Per-user concurrency and rate limits (fail closed)
 *  - Run-level & step-level idempotency
 *  - GoalService understanding -> Clarification pause (`AWAITING_USER`) or Decline
 *  - TemplatePlanner or LLMPlanner -> Backend PlanValidator
 *  - Single-step Executor (AbortController, tool timeout, wall clock, retries w/ jitter)
 *  - Deterministic Observer issuing CONTINUE | RETRY | REPLAN | ASK_USER | FINISH | FAIL
 *  - Bounded Replanner (<= maxReplans, reason + diff persisted, re-validated)
 *  - Grounded Responder (numeric verification + 1 regen + deterministic fallback)
 *  - `create_dashboard` skill compilation
 *  - Crash/restart recovery at step boundaries (`AGENT_INTERRUPTED_POLICY`: resume | fail)
 *  - Structured RunEventBus emissions & OpenTelemetry spans (run -> step -> tool/model)
 *  - AuditEvents metadata trail (zero raw ledger rows or chain-of-thought)
 */
import { createHash, randomUUID } from 'node:crypto';
import type {
  AgentGoal,
  AgentPlan,
  AgentRunView,
  AgentStepView,
  AnalyzeTrendResult,
  ApprovalRequestView,
  ComparisonResult,
  CompletionQuality,
  ContextUsedDisclosure,
  DashboardRequest,
  DashboardSpec,
  ExplainVarianceResult,
  FeedbackEventView,
  ModelInfo,
  ObservationOutcome,
  PlanEditPatch,
  PlanPreviewView,
  PlanRevisionView,
  PlanStep,
  PolicyDecisionRecord,
  PreferenceKey,
  ProvenanceV2,
  ReportDocument,
  RunApprovalStatus,
  RunBudget,
  RunFailureCode,
  RunSearchQuery,
  RunState,
  StepStatus,
  SubmitFeedbackInput,
  TaskState,
  VisibilityLevel
} from '@sria/contracts';
import {
  AgentRunViewSchema,
  FeedbackEventViewSchema,
  PlanEditPatchSchema,
  RenameTaskInputSchema,
  RunSearchQuerySchema,
  SubmitFeedbackInputSchema,
  TERMINAL_RUN_STATES
} from '@sria/contracts';
import { loadConfig } from '../../lib/config/app-config.ts';
import { ensureSemanticLoaded, getSemanticCatalog } from '../../semantic/runtime.ts';
import { ensureAccessLoaded, permittedEntities } from '../../dataproduct/access.ts';
import { ToolRegistry, type ExecutionContext } from '../../ai/tool-registry.ts';
import type { GetFinanceMetricsResult } from '../../ai/tools/get-finance-metrics.ts';
import { createGovernedToolRegistry } from '../tools/index.ts';
import { resolveSkillForGoal } from '../skills/skill-registry.ts';
import { GoalService } from '../../ai/goal/goal-service.ts';
import type { ConversationReply } from '../../ai/goal/goal-service.ts';
import { TASK_DESCRIPTIONS } from '../../ai/goal/task-taxonomy.ts';
import { LLMError } from '../../ai/gateway/types.ts';
import type { LLMGateway } from '../../ai/gateway/llm-gateway.ts';
import { getGateway } from '../../ai/gateway/index.ts';
import { BudgetCapError } from '../../ai/gateway/usage-meter.ts';
import { redact } from '../../ai/gateway/redaction.ts';
import { TemplatePlanner } from '../planner/template-planner.ts';
import { LLMPlanner } from '../planner/llm-planner.ts';
import { getRunEventBus, RunEventBus, redactUnknown } from '../events/event-bus.ts';
import { ContextManager, type AssembledContextPack } from '../context/context-manager.ts';
import { getConversationStore, ConversationStore } from '../context/conversation-store.ts';
import { findSensitiveViolationsInText, sanitizeTextForMemory } from '../context/sensitive-filter.ts';
import { clampVisibility, projectEventForVisibility, resolveMaxVisibility } from '../visibility.ts';
import { PolicyDecisionPoint, getPolicyDecisionPoint } from '../policy/decision-point.ts';
import { ApprovalService, getApprovalService } from '../approvals/approval-service.ts';
import { PLAN_PREVIEW_STEP_ID, PLAN_PREVIEW_TOOL } from '../approvals/binding.ts';
import {
  collectQualityWarnings,
  compileDashboardFromToolResults,
  extractObservedMetricRows
} from '../skills/create-dashboard.ts';
import { RunStateMachine, type RunTransition } from './state-machine.ts';
import { BudgetTracker, BudgetExceededError, DEFAULT_RUN_BUDGET } from './budgets.ts';
import { IdempotencyStore, canonicalJson } from './idempotency.ts';
import { PlanValidator, PlanValidationError, type PolicyHook } from './plan-validator.ts';
import { StepExecutor, backoffDelayMs, sleepWithAbort, type StepAttemptResult } from './executor.ts';
import { runPlanSteps } from './parallel-steps.ts';
import { getCapabilityRuntime } from '../capabilities/runtime.ts';
import { Observer } from './observer.ts';
import { Replanner, type ReplanStrategy } from './replanner.ts';
import { Responder } from './responder.ts';
import { AgentTracer, getAgentTracer, type AgentSpan } from './telemetry.ts';
import { getTelemetryRuntime, CostCapExceededError } from '../../lib/telemetry/index.ts';
import { runDb } from './db-helper.ts';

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

interface StoredStepState {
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

interface InternalRunRecord {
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
function parseRecordedModelInfo(raw: unknown): ModelInfo | null {
  if (typeof raw !== 'string' || !raw) return null;
  try {
    const v = JSON.parse(raw);
    return v && (v.mode === 'mock' || v.mode === 'replay' || v.mode === 'live') ? (v as ModelInfo) : null;
  } catch {
    return null;
  }
}

const ACTIVE_NON_WAITING_STATES: ReadonlySet<RunState> = new Set([
  'CREATED',
  'UNDERSTANDING',
  'PLANNING',
  'ACTING',
  'OBSERVING',
  'REPLANNING',
  'RESPONDING',
  'PAUSED'
]);

function sha256Hex(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function deterministicUuid(seed: string): string {
  const h = sha256Hex(seed);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

function makePromptDigest(prompt: string | undefined): string | null {
  if (!prompt) return null;
  const cleaned = redact(prompt.replace(/\s+/g, ' ').trim()).text;
  const preview = cleaned.length > 180 ? `${cleaned.slice(0, 177)}...` : cleaned;
  return `${preview} (sha256:${sha256Hex(prompt).slice(0, 12)})`;
}

export class RunEngine {
  readonly registry: ToolRegistry;
  private readonly _goalService: GoalService;
  private readonly _templatePlanner: TemplatePlanner;
  private readonly _llmPlanner: LLMPlanner;
  private readonly _gatewayOpt?: LLMGateway;
  private readonly _planValidator: PlanValidator;
  private readonly _executor: StepExecutor;
  private readonly _observer: Observer;
  private readonly _replanner: Replanner;
  private readonly _responder: Responder;
  private readonly _eventBus: RunEventBus;
  private readonly _tracer: AgentTracer;
  private readonly _idempotency: IdempotencyStore;
  private readonly _contextManager: ContextManager;
  private readonly _conversationStore: ConversationStore;
  private readonly _pdp: PolicyDecisionPoint;
  private readonly _approvals: ApprovalService;
  private readonly _maxToolRetries: number;
  private readonly _retryBaseDelayMs: number;
  private readonly _retryJitterMs: number;
  private readonly _maxConcurrentPerUser: number;
  private readonly _rateLimitPerMin: number;
  private readonly _useLlmPlanner: boolean;
  private readonly _useModelResponder: boolean;

  private readonly _runs = new Map<string, InternalRunRecord>();
  private readonly _activeTasks = new Map<string, Promise<AgentRunView>>();
  private readonly _abortControllers = new Map<string, AbortController>();
  private readonly _rateBuckets = new Map<string, number[]>();

  constructor(opts: RunEngineOptions = {}) {
    if (opts.registry) {
      this.registry = opts.registry;
    } else {
      this.registry = createGovernedToolRegistry({ capabilities: getCapabilityRuntime() });
    }

    const cfg = loadConfig();
    this._eventBus = opts.eventBus ?? getRunEventBus();
    this._tracer = opts.tracer ?? getAgentTracer();
    this._idempotency = opts.idempotencyStore ?? new IdempotencyStore();
    this._pdp = opts.policyDecisionPoint ?? getPolicyDecisionPoint();
    this._approvals = opts.approvalService ?? getApprovalService();
    this._contextManager = new ContextManager();
    this._conversationStore = getConversationStore();
    this._gatewayOpt = opts.gateway;
    this._goalService = opts.goalService ?? new GoalService();
    this._templatePlanner = opts.templatePlanner ?? new TemplatePlanner();
    this._llmPlanner =
      opts.llmPlanner ?? new LLMPlanner({ registry: this.registry, templatePlanner: this._templatePlanner });
    this._planValidator =
      opts.planValidator ??
      new PlanValidator({
        registry: this.registry,
        policyHook: opts.policyHook,
        policyDecisionPoint: this._pdp
      });
    this._executor =
      opts.executor ?? new StepExecutor(this.registry, this._idempotency, this._pdp, this._approvals);
    this._observer = opts.observer ?? new Observer();
    this._replanner = opts.replanner ?? new Replanner(this._planValidator, opts.replanStrategy);
    this._responder = opts.responder ?? new Responder();

    this._maxToolRetries = opts.maxToolRetries ?? 2;
    this._retryBaseDelayMs = opts.retryBaseDelayMs ?? 25;
    this._retryJitterMs = opts.retryJitterMs ?? 25;
    this._maxConcurrentPerUser = opts.maxConcurrentPerUser ?? cfg.agentMaxConcurrentPerUser;
    this._rateLimitPerMin = opts.rateLimitPerMin ?? cfg.agentRateLimitPerMin;
    this._useLlmPlanner = opts.useLlmPlanner ?? false;
    this._useModelResponder = opts.useModelResponder ?? false;
  }

  // ─── Public API ─────────────────────────────────────────────────────────────

  async startRun(input: StartRunInput): Promise<AgentRunView> {
    await ensureSemanticLoaded();
    await ensureAccessLoaded();
    const { ctx } = input;
    this._assertContext(ctx);

    // 1. Run-level idempotency check
    if (input.idempotencyKey) {
      const existing = await this._findByIdempotencyKey(ctx.organizationId, ctx.userId, input.idempotencyKey);
      if (existing) {
        return this._toView(existing);
      }
    }

    // 2. Per-user rate limit & concurrency guard (enforced strictly server-side)
    this._enforceRateLimit(ctx.organizationId, ctx.userId);
    this._enforceConcurrencyLimit(ctx.organizationId, ctx.userId);

    // 2b. G2-07 Context, Memory & Compaction assembly (behind CONTEXT_MEMORY=on rollback flag)
    const cfg = loadConfig();
    const ownerScope = { tenantId: ctx.organizationId, userId: ctx.userId };
    let conversationId: string | null = null;
    let contextPack: AssembledContextPack | null = null;
    let activeTaskState: TaskState | null = null;
    let activePreferences: Partial<Record<PreferenceKey, string>> = {};

    const allowedEntities = [
      ...permittedEntities(
        { tenant: ctx.organizationId, userId: ctx.userId, roles: ctx.userRoles },
        cfg.tier
      )
    ];

    if (cfg.contextMemory) {
      // If caller passed a conversationId, verify ownership (never allow hijacking another tenant/user's thread)
      if (input.conversationId) {
        const anyOwner = await runDb(async (db) => {
          const rows = await db.run(
            SELECT.from('sria.finance.Conversations')
              .columns('ID', 'tenantId', 'userId')
              .where({ ID: input.conversationId })
              .limit(1)
          );
          return rows?.[0] ?? null;
        });
        if (anyOwner && (anyOwner.tenantId !== ctx.organizationId || anyOwner.userId !== ctx.userId)) {
          throw new Error(`Conversation '${input.conversationId}' not found.`);
        }
      }

      const memoryEnabled = await this._conversationStore.isMemoryEnabled(ownerScope);
      if (memoryEnabled && (input.prompt || input.conversationId)) {
        const conv = await this._conversationStore.ensureConversation(
          { ...ownerScope, allowedEntities },
          input.conversationId,
          input.prompt ?? input.request?.rawPrompt
        );
        conversationId = conv.conversationId;
        const fullConv = await this._conversationStore.getConversation(ownerScope, conv.conversationId, true);
        const latestSummaryRow = await this._conversationStore.getLatestSummaryRow(ownerScope, conv.conversationId);
        activeTaskState = fullConv?.taskState ?? conv.taskState;
        activePreferences = await this._conversationStore.getEnabledPreferencesMap(ownerScope);

        const catalog = getSemanticCatalog();
        const defs = catalog.listExecutable(cfg.tier, ctx.organizationId).map((id) => {
          const d = catalog.definition(id, ctx.organizationId);
          return {
            metricId: id,
            label: d?.label ?? id,
            description: d?.description ?? ''
          };
        });

        const recentTurns = (fullConv?.turns ?? [])
          .filter((t) => !t.compacted)
          .slice(-cfg.context.recentTurns)
          .map((t) => ({
            turnId: t.turnId,
            turnNumber: t.turnNumber,
            userText: t.userText,
            assistantText: t.assistantText,
            runId: t.runId
          }));

        const recentDigests = (fullConv?.turns ?? [])
          .slice(-3)
          .flatMap((t) =>
            (t.toolDigests ?? []).map((dig, idx) => ({
              refId: t.runId ? `${t.runId}:${idx}` : `${t.turnId}:${idx}`,
              tool: String((dig as any).tool ?? 'tool'),
              digest: dig
            }))
          );

        contextPack = this._contextManager.assemble({
          conversationId,
          memoryEnabled: true,
          systemPolicyText:
            'Deterministic finance analytics assistant. Authorized entities only; no raw ledger storage.',
          userId: ctx.userId,
          userRoles: ctx.userRoles,
          workspace: {
            organizationId: ctx.organizationId,
            tier: cfg.tier,
            financeProvider: cfg.financeProvider,
            permittedEntities: allowedEntities
          },
          taskState: activeTaskState,
          pinnedFacts: fullConv?.pinnedFacts ?? [],
          preferences: activePreferences,
          compactedSummary: latestSummaryRow?.summary ?? null,
          compactedSummaryId: latestSummaryRow?.id ?? null,
          recentTurns,
          definitions: defs,
          toolDigests: recentDigests,
          totalBudgetTokens: cfg.context.maxTokens,
          filterOpts: { allowedIdentifiers: allowedEntities }
        });
      } else {
        contextPack = this._contextManager.assemble({
          conversationId: null,
          memoryEnabled: false,
          systemPolicyText:
            'Deterministic finance analytics assistant. Authorized entities only; memory disabled by user or request.',
          userId: ctx.userId,
          userRoles: ctx.userRoles,
          workspace: {
            organizationId: ctx.organizationId,
            tier: cfg.tier,
            financeProvider: cfg.financeProvider,
            permittedEntities: allowedEntities
          },
          taskState: null,
          compactedSummary: null,
          recentTurns: [],
          totalBudgetTokens: cfg.context.maxTokens
        });
      }
    }

    const runId = randomUUID();
    const startedAt = new Date().toISOString();
    const budgetLimits: RunBudget = {
      ...DEFAULT_RUN_BUDGET,
      ...(input.budget ?? {})
    };
    const budgets = new BudgetTracker(budgetLimits);
    const runSpan = this._tracer.startSpan({
      runId,
      kind: 'run',
      name: 'agent.run',
      attributes: {
        'tenant.id': ctx.organizationId,
        'user.id': ctx.userId
      }
    });
    const telemetry = getTelemetryRuntime();
    telemetry.metrics.recordRunStarted();
    telemetry.logger.info('RunEngine', 'run.started', {
      runId,
      traceId: runSpan.traceId,
      tenantId: ctx.organizationId,
      userId: ctx.userId
    });

    const record: InternalRunRecord = {
      runId,
      conversationId,
      tenantId: ctx.organizationId,
      userId: ctx.userId,
      userRoles: [...ctx.userRoles],
      idempotencyKey: input.idempotencyKey ?? null,
      taskTitle: null,
      rawPrompt: input.prompt ?? input.request?.rawPrompt ?? null,
      promptDigest: makePromptDigest(input.prompt ?? input.request?.rawPrompt),
      request: input.request,
      currentSpec: input.currentSpec,
      fsm: new RunStateMachine('CREATED'),
      goal: input.goal ?? null,
      activePlan: input.prePlanned ?? null,
      budgets,
      completionQuality: null,
      failureCode: null,
      failureReason: null,
      finalAnswer: null,
      dashboardSpec: null,
      contextUsed: contextPack?.disclosure ?? null,
      contextPack,
      activeTaskState,
      activePreferences,
      planPreview: null,
      policyDecisions: [],
      approvals: [],
      pausedReason: null,
      pauseRequested: false,
      traceId: runSpan.traceId,
      startedAt,
      finishedAt: null,
      steps: [],
      revisions: [],
      toolResults: [],
      comparisons: [],
      variances: [],
      trends: [],
      reports: [],
      provenances: [],
      directNotes: [],
      artifacts: {},
      qualityWarnings: [],
      clarificationQuestions: []
    };

    this._runs.set(runId, record);
    const abortCtl = new AbortController();
    this._abortControllers.set(runId, abortCtl);

    await this._persistRun(record);
    await this._writeAudit(ctx.organizationId, ctx.userId, 'AGENT_RUN_STARTED', runId, {
      promptDigest: record.promptDigest,
      traceId: record.traceId
    });
    await this._eventBus.emit({
      runId,
      tenantId: record.tenantId,
      type: 'run.started',
      status: record.fsm.state,
      summary: 'Agent run started.',
      budget: record.budgets.snapshot(),
      visibility: 'user'
    });

    const drivePromise = this._driveRun(record, runSpan, abortCtl, {
      useLlmPlanner: input.useLlmPlanner ?? this._useLlmPlanner,
      useModelResponder: input.useModelResponder ?? this._useModelResponder
    });
    this._activeTasks.set(runId, drivePromise);
    drivePromise.finally(() => {
      if (this._activeTasks.get(runId) === drivePromise) {
        this._activeTasks.delete(runId);
      }
      if (record.fsm.isTerminal) {
        this._abortControllers.delete(runId);
      }
    });

    if (input.sync) {
      return await drivePromise;
    }

    return this._toView(record);
  }

  /**
   * Synchronous bridge for Orchestrator parity under AGENT_RUNTIME=on.
   */
  async executeDashboardRequestSync(
    request: DashboardRequest,
    ctx: ExecutionContext,
    budget?: Partial<RunBudget>
  ): Promise<{
    view: AgentRunView;
    toolResults: GetFinanceMetricsResult[];
    transitions: readonly RunTransition[];
  }> {
    const view = await this.startRun({
      request,
      ctx,
      budget,
      sync: true
    });
    const record = this._runs.get(view.runId);
    return {
      view,
      toolResults: record ? [...record.toolResults] : [],
      transitions: record ? [...record.fsm.transitions] : []
    };
  }

  async getRun(runId: string, ctx: ExecutionContext): Promise<AgentRunView> {
    this._assertContext(ctx);
    const record = await this._loadOwnedRun(runId, ctx);
    record.approvals = await this._approvals.getRunApprovalViews(record.runId, record.tenantId);
    return this._toView(record);
  }

  async listApprovals(
    ctx: ExecutionContext,
    filter: { runId?: string; status?: RunApprovalStatus; limit?: number } = {}
  ): Promise<ApprovalRequestView[]> {
    this._assertContext(ctx);
    return this._approvals.listApprovals(
      { organizationId: ctx.organizationId, userId: ctx.userId, userRoles: ctx.userRoles },
      filter
    );
  }

  async approveStep(
    approvalId: string,
    ctx: ExecutionContext,
    comment?: string,
    opts: { sync?: boolean; nowMs?: number } = {}
  ): Promise<{ approval: ApprovalRequestView; run: AgentRunView }> {
    this._assertContext(ctx);
    const decided = await this._approvals.decideApproval({
      approvalId,
      decision: 'APPROVED',
      ctx: { organizationId: ctx.organizationId, userId: ctx.userId, userRoles: ctx.userRoles },
      comment,
      nowMs: opts.nowMs
    });

    const record = await this._loadTenantRun(decided.runId, ctx.organizationId);
    record.approvals = await this._approvals.getRunApprovalViews(record.runId, record.tenantId, opts.nowMs);

    await this._eventBus.emit({
      runId: record.runId,
      tenantId: record.tenantId,
      type: 'approval.resolved',
      stepId: decided.stepId,
      status: 'APPROVED',
      summary: `Approval granted by ${ctx.userId} for ${decided.tool}.`,
      outputDigest: { approvalId: decided.approvalId, decision: 'APPROVED', decidedBy: ctx.userId },
      budget: record.budgets.snapshot(),
      visibility: 'user'
    });

    const stillPending = record.approvals.some((a) => a.status === 'PENDING');
    if (!stillPending && record.fsm.state === 'AWAITING_APPROVAL') {
      // Check if plan_preview approval still valid and non-expired before resuming
      const previewApproval = record.approvals.find((a) => a.stepId === PLAN_PREVIEW_STEP_ID);
      if (previewApproval && previewApproval.status === 'APPROVED' && record.activePlan) {
        const planSig = {
          steps: record.activePlan.steps.map((s) => ({ stepId: s.stepId, tool: s.tool, args: s.args }))
        };
        const ver = await this._approvals.verifyPlanPreviewApproval({
          tenantId: record.tenantId,
          runId: record.runId,
          planSignaturePayload: planSig,
          requesterId: record.userId,
          nowMs: opts.nowMs
        });
        if (!ver.valid) {
          await this._finalizeCancelled(record, `Plan approval invalid: ${ver.check.reason}`);
          return { approval: this._approvals.toView(decided), run: this._toView(record) };
        }
      }

      const runSpan = this._tracer.startSpan({
        runId: record.runId,
        traceId: record.traceId,
        kind: 'run',
        name: 'agent.run.resumed_approval',
        attributes: { 'tenant.id': record.tenantId, 'user.id': record.userId }
      });
      const ctl = new AbortController();
      this._abortControllers.set(record.runId, ctl);

      const p = this._driveRecoveredPlan(record, runSpan, ctl, {
        ...(record.userRoles ? {} : {}),
        nowMs: opts.nowMs
      });
      this._activeTasks.set(record.runId, p);
      p.finally(() => {
        if (this._activeTasks.get(record.runId) === p) this._activeTasks.delete(record.runId);
        if (record.fsm.isTerminal) this._abortControllers.delete(record.runId);
      });
      if (opts.sync !== false) {
        await p;
      }
    }

    record.approvals = await this._approvals.getRunApprovalViews(record.runId, record.tenantId, opts.nowMs);
    return { approval: this._approvals.toView(decided), run: this._toView(record) };
  }

  async rejectStep(
    approvalId: string,
    ctx: ExecutionContext,
    comment?: string,
    opts: { nowMs?: number } = {}
  ): Promise<{ approval: ApprovalRequestView; run: AgentRunView }> {
    this._assertContext(ctx);
    const decided = await this._approvals.decideApproval({
      approvalId,
      decision: 'REJECTED',
      ctx: { organizationId: ctx.organizationId, userId: ctx.userId, userRoles: ctx.userRoles },
      comment,
      nowMs: opts.nowMs
    });

    const record = await this._loadTenantRun(decided.runId, ctx.organizationId);
    await this._approvals.cancelPendingForRun(record.runId, record.tenantId, 'CANCELLED');
    record.approvals = await this._approvals.getRunApprovalViews(record.runId, record.tenantId, opts.nowMs);

    await this._eventBus.emit({
      runId: record.runId,
      tenantId: record.tenantId,
      type: 'approval.resolved',
      stepId: decided.stepId,
      status: 'REJECTED',
      summary: `Approval rejected by ${ctx.userId}${comment ? `: ${comment}` : ''}.`,
      outputDigest: { approvalId: decided.approvalId, decision: 'REJECTED', decidedBy: ctx.userId },
      budget: record.budgets.snapshot(),
      visibility: 'user'
    });

    if (!record.fsm.isTerminal) {
      await this._finalizeCancelled(
        record,
        `Rejected by ${ctx.userId}${comment ? `: ${comment}` : ' (no side effects)'}`
      );
    }

    return { approval: this._approvals.toView(decided), run: this._toView(record) };
  }

  async pauseRun(runId: string, ctx: ExecutionContext, reason = 'Paused by user at step boundary.'): Promise<AgentRunView> {
    this._assertContext(ctx);
    const record = await this._loadOwnedRun(runId, ctx);
    if (record.fsm.isTerminal) {
      return this._toView(record);
    }
    if (record.fsm.state === 'PAUSED') {
      return this._toView(record);
    }
    if (record.fsm.state === 'AWAITING_APPROVAL' || record.fsm.state === 'AWAITING_USER') {
      record.pausedReason = reason;
      await this._persistRun(record);
      return this._toView(record);
    }

    record.pauseRequested = true;
    record.pausedReason = reason;

    const active = this._activeTasks.get(runId);
    if (active) {
      await Promise.race([
        active.catch(() => undefined),
        new Promise((resolve) => setTimeout(resolve, 1500))
      ]);
    }

    if (!record.fsm.isTerminal && record.fsm.canTransitionTo('PAUSED')) {
      await this._transition(record, 'PAUSED', reason);
      await this._eventBus.emit({
        runId: record.runId,
        tenantId: record.tenantId,
        type: 'run.paused',
        status: 'PAUSED',
        summary: reason,
        budget: record.budgets.snapshot(),
        visibility: 'user'
      });
    }

    record.approvals = await this._approvals.getRunApprovalViews(record.runId, record.tenantId);
    return this._toView(record);
  }

  async resumeRun(runId: string, ctx: ExecutionContext, opts: { sync?: boolean } = {}): Promise<AgentRunView> {
    this._assertContext(ctx);
    const record = await this._loadOwnedRun(runId, ctx);
    record.userRoles = [...ctx.userRoles];

    if (record.fsm.state !== 'PAUSED') {
      throw new Error(`Run '${runId}' is in state '${record.fsm.state}', not PAUSED.`);
    }

    record.pauseRequested = false;
    record.pausedReason = null;

    const runSpan = this._tracer.startSpan({
      runId: record.runId,
      traceId: record.traceId,
      kind: 'run',
      name: 'agent.run.resumed',
      attributes: { 'tenant.id': record.tenantId, 'user.id': record.userId }
    });
    const ctl = new AbortController();
    this._abortControllers.set(runId, ctl);

    const p = this._driveRecoveredPlan(record, runSpan, ctl);
    this._activeTasks.set(runId, p);
    p.finally(() => {
      if (this._activeTasks.get(runId) === p) this._activeTasks.delete(runId);
      if (record.fsm.isTerminal) this._abortControllers.delete(runId);
    });

    if (opts.sync !== false) {
      await p;
    }
    record.approvals = await this._approvals.getRunApprovalViews(record.runId, record.tenantId);
    return this._toView(record);
  }

  async retryStep(
    runId: string,
    stepId: string,
    ctx: ExecutionContext,
    opts: { sync?: boolean } = {}
  ): Promise<AgentRunView> {
    this._assertContext(ctx);
    const record = await this._loadOwnedRun(runId, ctx);
    record.userRoles = [...ctx.userRoles];

    if (!record.activePlan) {
      throw new Error(`Run '${runId}' has no plan to retry a step from.`);
    }

    const targetStep = record.steps.find((s) => s.stepId === stepId);
    if (!targetStep) {
      throw new Error(`Step '${stepId}' not found on run '${runId}'.`);
    }

    if (record.fsm.state === 'FAILED') {
      // FAILED is terminal on RunStateMachine: spawn a step-boundary continuation run skipping completed steps
      const resumedPlan: AgentPlan = {
        ...record.activePlan,
        planId: randomUUID(),
        revision: record.activePlan.revision
      };
      const continuation = await this.startRun({
        prePlanned: resumedPlan,
        goal: record.goal ?? undefined,
        currentSpec: record.currentSpec,
        ctx,
        budget: record.budgets.limits,
        sync: opts.sync !== false
      });
      return continuation;
    }

    if (record.fsm.state !== 'PAUSED' && record.fsm.state !== 'AWAITING_APPROVAL') {
      throw new Error(`Run '${runId}' in state '${record.fsm.state}' cannot retry step '${stepId}'.`);
    }

    targetStep.status = 'PENDING';
    targetStep.errorCode = null;
    targetStep.errorMessage = null;
    targetStep.verdict = null;
    targetStep.verdictReason = null;
    await this._persistStep(record.runId, record.tenantId, targetStep);

    if (record.fsm.state === 'PAUSED') {
      return this.resumeRun(runId, ctx, opts);
    }
    record.approvals = await this._approvals.getRunApprovalViews(record.runId, record.tenantId);
    return this._toView(record);
  }

  async editPlan(
    runId: string,
    rawPatch: PlanEditPatch,
    ctx: ExecutionContext,
    opts: { sync?: boolean } = {}
  ): Promise<AgentRunView> {
    this._assertContext(ctx);
    const record = await this._loadOwnedRun(runId, ctx);
    record.userRoles = [...ctx.userRoles];

    if (record.fsm.state !== 'AWAITING_APPROVAL' && record.fsm.state !== 'PAUSED') {
      throw new Error(`Run '${runId}' in state '${record.fsm.state}' cannot edit plan (must be AWAITING_APPROVAL or PAUSED).`);
    }
    if (!record.activePlan) {
      throw new Error(`Run '${runId}' has no active plan.`);
    }

    const patch = PlanEditPatchSchema.parse(rawPatch);
    const prevPlan = record.activePlan;
    const nextRevision = prevPlan.revision + 1;
    const editMap = new Map(patch.stepEdits.map((e) => [e.stepId, e.args]));

    for (const sId of editMap.keys()) {
      if (!prevPlan.steps.some((s) => s.stepId === sId)) {
        throw new Error(`Step '${sId}' does not exist in run '${runId}' plan.`);
      }
    }

    const nextSteps: PlanStep[] = prevPlan.steps.map((s) => {
      const editedArgs = editMap.get(s.stepId);
      if (!editedArgs) return s;
      return { ...structuredClone(s), args: { ...s.args, ...editedArgs } };
    });

    const editedPlan: AgentPlan = {
      ...prevPlan,
      planId: randomUUID(),
      revision: nextRevision,
      steps: nextSteps
    };

    await this._transition(record, 'PLANNING', patch.reason || 'Re-validating edited plan parameters.');

    // Invalidate any prior approvals for edited steps & plan_preview (cryptographic binding!)
    await this._approvals.invalidateApprovalsForSteps(
      record.runId,
      record.tenantId,
      [...editMap.keys()],
      'Plan parameters edited by user; prior approval invalidated.'
    );

    const validation = this._planValidator.validate(editedPlan, ctx, { runId: record.runId });
    await this._pdp.auditDecisions(validation.policyDecisionRecords, ctx);

    const diff = {
      added: [] as string[],
      removed: [] as string[],
      modified: [...editMap.keys()]
    };
    const revView: PlanRevisionView = {
      revision: nextRevision,
      ts: new Date().toISOString(),
      reason: patch.reason || 'User edited plan parameters via Plan Preview.',
      diff
    };

    record.activePlan = validation.plan;
    record.planPreview = validation.planPreview;
    record.policyDecisions.push(...validation.policyDecisionRecords);
    record.revisions.push(revView);
    record.steps = this._initializeStepStates(validation.plan, record.tenantId, record.runId);
    await this._persistReplan(record, revView);

    await this._eventBus.emit({
      runId: record.runId,
      tenantId: record.tenantId,
      type: 'plan.revised',
      status: 'PLANNING',
      summary: `Plan edited (revision #${nextRevision}): ${diff.modified.join(', ')}`,
      outputDigest: { revision: nextRevision, diff },
      budget: record.budgets.snapshot(),
      visibility: 'user'
    });

    if (validation.requiresApproval) {
      await this._createApprovalsForValidation(record, validation, 'plan_preview');
      await this._transition(record, 'AWAITING_APPROVAL', validation.approvalReasons.join('; '));
      await this._eventBus.emit({
        runId: record.runId,
        tenantId: record.tenantId,
        type: 'approval.requested',
        status: 'AWAITING_APPROVAL',
        summary: `Edited plan requires fresh approval: ${validation.approvalReasons.join('; ')}`,
        budget: record.budgets.snapshot(),
        visibility: 'user'
      });
      return this._toView(record);
    }

    record.approvals = await this._approvals.getRunApprovalViews(record.runId, record.tenantId);

    const runSpan = this._tracer.startSpan({
      runId: record.runId,
      traceId: record.traceId,
      kind: 'run',
      name: 'agent.run.edited_resumed',
      attributes: { 'tenant.id': record.tenantId, 'user.id': record.userId }
    });
    const ctl = new AbortController();
    this._abortControllers.set(runId, ctl);

    const p = this._driveRecoveredPlan(record, runSpan, ctl);
    this._activeTasks.set(runId, p);
    p.finally(() => {
      if (this._activeTasks.get(runId) === p) this._activeTasks.delete(runId);
      if (record.fsm.isTerminal) this._abortControllers.delete(runId);
    });
    if (opts.sync !== false) {
      await p;
    }
    return this._toView(record);
  }

  async listRuns(ctx: ExecutionContext, limit = 20): Promise<AgentRunView[]> {
    this._assertContext(ctx);
    const cap = Math.max(1, Math.min(100, limit));

    const dbRows = await runDb(async (db) => {
      return db.run(
        SELECT.from('sria.finance.AgentRuns')
          .where({ tenantId: ctx.organizationId, userId: ctx.userId })
          .orderBy('startedAt desc')
          .limit(cap)
      );
    });

    if (dbRows && Array.isArray(dbRows) && dbRows.length > 0) {
      const views: AgentRunView[] = [];
      for (const row of dbRows) {
        const mem = this._runs.get(row.ID);
        if (mem) {
          views.push(this._toView(mem));
        } else {
          views.push(await this._hydrateViewFromDbRow(row));
        }
      }
      return views;
    }

    return [...this._runs.values()]
      .filter((r) => r.tenantId === ctx.organizationId && r.userId === ctx.userId)
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
      .slice(0, cap)
      .map((r) => this._toView(r));
  }

  async searchRuns(ctx: ExecutionContext, rawQuery: Partial<RunSearchQuery> = {}): Promise<AgentRunView[]> {
    this._assertContext(ctx);
    const parsed = RunSearchQuerySchema.parse(rawQuery);
    const all = await this.listRuns(ctx, Math.max(parsed.limit, 100));
    const q = parsed.query?.trim().toLowerCase() ?? '';
    return all
      .filter((r) => {
        if (parsed.state && r.state !== parsed.state) return false;
        if (!q) return true;
        const haystack = [
          r.taskTitle ?? '',
          r.promptDigest ?? '',
          r.runId,
          r.state,
          (r.goal as any)?.taskType ?? ''
        ]
          .join(' ')
          .toLowerCase();
        return haystack.includes(q);
      })
      .slice(0, parsed.limit);
  }

  async renameTask(runId: string, rawTitle: string, ctx: ExecutionContext): Promise<AgentRunView> {
    this._assertContext(ctx);
    const parsed = RenameTaskInputSchema.parse({ runId, title: rawTitle });
    const sanitized = sanitizeTextForMemory(parsed.title, {
      tenantId: ctx.organizationId,
      userId: ctx.userId,
      scrubDecimals: false
    });
    const nextTitle = sanitized.text.trim().slice(0, 160);
    if (!nextTitle) {
      throw new Error('Invalid task title.');
    }
    const record = await this._loadOwnedRun(parsed.runId, ctx);
    record.taskTitle = nextTitle;
    await this._persistRun(record);
    await this._writeAudit(record.tenantId, record.userId, 'AGENT_TASK_RENAMED', record.runId, {
      taskTitleLength: nextTitle.length
    });
    return this._toView(record);
  }

  async getRunEvents(
    runId: string,
    ctx: ExecutionContext,
    opts: { afterSeq?: number; requestedVisibility?: VisibilityLevel } = {}
  ) {
    this._assertContext(ctx);
    const record = await this._loadOwnedRun(runId, ctx);
    const roleCeiling = resolveMaxVisibility(ctx.userRoles);
    const effective = clampVisibility(opts.requestedVisibility, roleCeiling);
    const rawEvents = await this._eventBus.getEvents(record.runId, {
      tenantId: record.tenantId,
      afterSeq: opts.afterSeq ?? 0,
      maxVisibility: effective
    });
    return rawEvents
      .map((ev) => projectEventForVisibility(ev, effective))
      .filter((ev): ev is NonNullable<typeof ev> => ev !== null);
  }

  async submitFeedback(
    rawInput: SubmitFeedbackInput,
    ctx: ExecutionContext
  ): Promise<FeedbackEventView> {
    this._assertContext(ctx);
    const parsed = SubmitFeedbackInputSchema.parse(rawInput);
    const record = await this._loadOwnedRun(parsed.runId, ctx);

    let cleanComment: string | null = null;
    if (parsed.comment && parsed.comment.trim().length > 0) {
      const trimmed = parsed.comment.trim();
      const violations = findSensitiveViolationsInText(trimmed, {
        tenantId: ctx.organizationId,
        userId: ctx.userId,
        scrubDecimals: true
      });
      if (violations.length > 0) {
        throw new Error(
          `Feedback comments must not contain financial amounts, ledger fields, or secrets (${violations.join(', ')}).`
        );
      }
      cleanComment = sanitizeTextForMemory(trimmed, {
        tenantId: ctx.organizationId,
        userId: ctx.userId,
        scrubDecimals: true
      }).text.slice(0, 400);
    }

    const feedbackId = randomUUID();
    const createdAt = new Date().toISOString();
    await runDb(async (db) => {
      await db.run(
        INSERT.into('sria.finance.FeedbackEvents').entries({
          ID: feedbackId,
          run_ID: record.runId,
          tenantId: ctx.organizationId,
          userId: ctx.userId,
          rating: parsed.rating,
          category: parsed.category,
          comment: cleanComment
        })
      );
    });

    await this._writeAudit(ctx.organizationId, ctx.userId, 'AGENT_FEEDBACK_SUBMITTED', record.runId, {
      feedbackId,
      rating: parsed.rating,
      category: parsed.category,
      hasComment: Boolean(cleanComment)
    });

    return FeedbackEventViewSchema.parse({
      feedbackId,
      runId: record.runId,
      rating: parsed.rating,
      category: parsed.category,
      comment: cleanComment,
      createdAt
    });
  }

  async listFeedback(runId: string, ctx: ExecutionContext): Promise<FeedbackEventView[]> {
    this._assertContext(ctx);
    const record = await this._loadOwnedRun(runId, ctx);
    const rows = await runDb(async (db) => {
      return db.run(
        SELECT.from('sria.finance.FeedbackEvents')
          .where({ run_ID: record.runId, tenantId: ctx.organizationId, userId: ctx.userId })
          .orderBy('createdAt desc')
      );
    });
    return (rows ?? []).map((row: any) =>
      FeedbackEventViewSchema.parse({
        feedbackId: row.ID,
        runId: row.run_ID,
        rating: row.rating,
        category: row.category,
        comment: row.comment ?? null,
        createdAt: row.createdAt ? new Date(row.createdAt).toISOString() : new Date().toISOString()
      })
    );
  }

  async cancelRun(runId: string, ctx: ExecutionContext, reason = 'Cancelled by user.'): Promise<AgentRunView> {
    this._assertContext(ctx);
    const record = await this._loadOwnedRun(runId, ctx);

    if (record.fsm.isTerminal) {
      return this._toView(record);
    }

    // Signal active in-flight AbortController immediately.
    const ctl = this._abortControllers.get(runId);
    if (ctl && !ctl.signal.aborted) {
      ctl.abort(new Error(reason));
    }

    const active = this._activeTasks.get(runId);
    if (active) {
      // Wait briefly for in-flight loop to unwind cleanly to CANCELLED (well within 2s SLA).
      await Promise.race([
        active.catch(() => undefined),
        new Promise((resolve) => setTimeout(resolve, 1500))
      ]);
    }

    if (!record.fsm.isTerminal) {
      await this._approvals.cancelPendingForRun(record.runId, record.tenantId, 'CANCELLED');
      record.approvals = await this._approvals.getRunApprovalViews(record.runId, record.tenantId);
      await this._finalizeCancelled(record, reason);
    }
    return this._toView(record);
  }

  async provideClarification(
    runId: string,
    clarification: string,
    ctx: ExecutionContext
  ): Promise<AgentRunView> {
    this._assertContext(ctx);
    const record = await this._loadOwnedRun(runId, ctx);
    if (record.fsm.state !== 'AWAITING_USER') {
      throw new Error(`Run '${runId}' is in state '${record.fsm.state}', not awaiting user clarification.`);
    }

    const answer = (clarification ?? '').trim();
    if (!answer) {
      throw new Error('Clarification text must not be empty.');
    }

    const combinedPrompt = record.rawPrompt ? `${record.rawPrompt} (${answer})` : answer;
    record.rawPrompt = combinedPrompt;
    record.promptDigest = makePromptDigest(combinedPrompt);
    record.goal = null;
    record.clarificationQuestions = [];

    const runSpan = this._tracer.startSpan({
      runId,
      traceId: record.traceId,
      kind: 'run',
      name: 'agent.run.resumed_clarification',
      attributes: { 'tenant.id': record.tenantId, 'user.id': record.userId }
    });
    const abortCtl = new AbortController();
    this._abortControllers.set(runId, abortCtl);

    const drivePromise = this._driveRun(record, runSpan, abortCtl, {
      useLlmPlanner: this._useLlmPlanner,
      useModelResponder: this._useModelResponder
    });
    this._activeTasks.set(runId, drivePromise);
    drivePromise.finally(() => {
      if (this._activeTasks.get(runId) === drivePromise) this._activeTasks.delete(runId);
      if (record.fsm.isTerminal) this._abortControllers.delete(runId);
    });

    return this._toView(record);
  }

  async retryRun(runId: string, ctx: ExecutionContext): Promise<AgentRunView> {
    this._assertContext(ctx);
    const prev = await this._loadOwnedRun(runId, ctx);
    if (!prev.rawPrompt && !prev.request) {
      throw new Error(`Run '${runId}' cannot be retried without an original prompt or request.`);
    }
    return this.startRun({
      ...(prev.rawPrompt ? { prompt: prev.rawPrompt } : {}),
      ...(prev.request ? { request: prev.request } : {}),
      ctx,
      budget: prev.budgets.limits
    });
  }

  /**
   * Crash / Restart Recovery (G2-05.13, Decision D-10).
   *
   * Inspects DB for non-terminal active runs left over from a process crash/restart.
   *  - Under `AGENT_INTERRUPTED_POLICY=fail`: marks them FAILED(INTERRUPTED).
   *  - Under `AGENT_INTERRUPTED_POLICY=resume` (D-10 default): resumes at the next
   *    uncompleted step boundary if the run has a validated plan whose remaining
   *    tools are retry-safe (`pure` | `idempotent`); otherwise marks FAILED(INTERRUPTED).
   */
  async recoverInterruptedRuns(policyOverride?: 'resume' | 'fail'): Promise<{
    inspected: number;
    resumed: string[];
    markedFailed: string[];
  }> {
    await ensureSemanticLoaded();
    const policy = policyOverride ?? loadConfig().agentInterruptedPolicy;
    const resumed: string[] = [];
    const markedFailed: string[] = [];

    const nonTerminalRows = await runDb(async (db) => {
      return db.run(
        SELECT.from('sria.finance.AgentRuns').where({
          state: [...ACTIVE_NON_WAITING_STATES]
        })
      );
    });

    if (!nonTerminalRows || nonTerminalRows.length === 0) {
      return { inspected: 0, resumed, markedFailed };
    }

    for (const row of nonTerminalRows) {
      const runId: string = row.ID;
      // Do not interfere if this process already owns an active task for the run.
      if (this._activeTasks.has(runId)) continue;

      const record = await this._hydrateRecordFromDbRow(row);
      this._runs.set(runId, record);

      const canResume =
        policy === 'resume' &&
        record.activePlan !== null &&
        record.activePlan.steps.every((st) => {
          const def = this.registry.get(st.tool);
          return def && (def.idempotency ?? 'pure') !== 'unsafe';
        });

      if (!canResume) {
        const msg =
          policy === 'fail'
            ? 'Run interrupted by server restart (marked FAILED per AGENT_INTERRUPTED_POLICY=fail).'
            : 'Run interrupted before reaching a safe resumable step boundary.';
        if (!record.fsm.isTerminal) {
          record.fsm.transitionTo('FAILED', msg);
        }
        record.failureCode = 'INTERRUPTED';
        record.failureReason = msg;
        record.finishedAt = new Date().toISOString();
        await this._persistRun(record);
        await this._eventBus.emit({
          runId,
          tenantId: record.tenantId,
          type: 'run.failed',
          status: 'FAILED',
          summary: `Run interrupted: ${msg}`,
          budget: record.budgets.snapshot(),
          visibility: 'user'
        });
        await this._writeAudit(record.tenantId, record.userId, 'AGENT_RUN_INTERRUPTED', runId, {
          policy,
          stateBefore: row.state
        });
        markedFailed.push(runId);
        continue;
      }

      // Resume safely from step boundary!
      const runSpan = this._tracer.startSpan({
        runId,
        traceId: record.traceId,
        kind: 'run',
        name: 'agent.run.recovered',
        attributes: { 'tenant.id': record.tenantId, 'user.id': record.userId }
      });
      const ctl = new AbortController();
      this._abortControllers.set(runId, ctl);
      await this._writeAudit(record.tenantId, record.userId, 'AGENT_RUN_RESUMED', runId, {
        stateBefore: row.state,
        completedSteps: record.steps.filter((s) => s.status === 'COMPLETED').length
      });

      const p = this._driveRecoveredPlan(record, runSpan, ctl);
      this._activeTasks.set(runId, p);
      p.finally(() => {
        if (this._activeTasks.get(runId) === p) this._activeTasks.delete(runId);
        if (record.fsm.isTerminal) this._abortControllers.delete(runId);
      });
      await p;
      resumed.push(runId);
    }

    return { inspected: nonTerminalRows.length, resumed, markedFailed };
  }

  getActiveRunCount(tenantId?: string, userId?: string): number {
    let count = 0;
    for (const r of this._runs.values()) {
      if (ACTIVE_NON_WAITING_STATES.has(r.fsm.state)) {
        if (tenantId && r.tenantId !== tenantId) continue;
        if (userId && r.userId !== userId) continue;
        count += 1;
      }
    }
    return count;
  }

  getTransitions(runId: string): readonly RunTransition[] {
    return this._runs.get(runId)?.fsm.transitions ?? [];
  }

  // ─── Core Closed-Loop Driver ────────────────────────────────────────────────

  private async _driveRun(
    record: InternalRunRecord,
    runSpan: AgentSpan,
    abortCtl: AbortController,
    opts: { useLlmPlanner: boolean; useModelResponder: boolean }
  ): Promise<AgentRunView> {
    const ctx: ExecutionContext = {
      organizationId: record.tenantId,
      userId: record.userId,
      userRoles: record.userRoles,
      signal: abortCtl.signal,
      runCache: new Map(),
      runId: record.runId,
      ...(record.currentSpec ? { currentSpec: record.currentSpec } : {})
    };

    try {
      this._checkAbortedOrWallClock(record, abortCtl.signal);

      // Stage 1: Goal understanding (unless request or goal or prePlanned already given)
      if (!record.request && !record.goal && !record.activePlan) {
        await this._transition(record, 'UNDERSTANDING', 'Understanding user request.');
        const modelSpan = this._tracer.startSpan({
          runId: record.runId,
          traceId: record.traceId,
          parentSpanId: runSpan.spanId,
          kind: 'model',
          name: 'goal.understand'
        });
        let goalModelDigest: Record<string, unknown> = {};
        try {
          record.budgets.checkTokensBeforeModelCall(600);
          const extraData: Array<{ label: string; text: string }> = [];
          if (record.contextPack?.disclosure.memoryEnabled) {
            const sec = record.contextPack.sections;
            if (sec.active_task_state) extraData.push({ label: 'task_state', text: sec.active_task_state });
            if (sec.compacted_summary) extraData.push({ label: 'compacted_summary', text: sec.compacted_summary });
            if (sec.recent_turns) extraData.push({ label: 'recent_turns', text: sec.recent_turns });
            if (sec.tool_result_digests) extraData.push({ label: 'tool_digests', text: sec.tool_result_digests });
          }

          const outcome = await this._goalService.understand(
            record.rawPrompt ?? '',
            {
              tenant: record.tenantId,
              userId: record.userId,
              runId: record.runId,
              hasDashboard: Boolean(record.currentSpec || record.activeTaskState?.activeDashboardId),
              taskState: record.activeTaskState,
              preferences: record.activePreferences,
              ...(extraData.length ? { extraData } : {})
            },
            { signal: abortCtl.signal }
          );
          const tok = outcome.usage
            ? outcome.usage.inputTokens + outcome.usage.outputTokens
            : 0;
          if (outcome.source === 'model') {
            record.budgets.checkAndRecordModelCall(tok);
          }
          if (outcome.source === 'general_chat') {
            record.budgets.checkAndRecordModelCall(tok + (outcome.conversation?.tokens ?? 0));
          }
          record.conversationReply = outcome.conversation;
          if (outcome.source === 'model_failure' && outcome.error) {
            // A token or USD cap stops the run part-way with a reason naming the cap (not a polite decline).
            if (outcome.error === 'BUDGET_EXCEEDED') {
              throw new BudgetCapError(
                outcome.budgetCap ?? 'run_tokens',
                outcome.errorMessage ?? 'The AI usage budget for this run has been reached.'
              );
            }
            // Any other model failure: there is no deterministic way to read free text, so the run declines
            // honestly, and the failure class stays visible as safe mode (never silent).
            this._noteSafeMode(record, `goal understanding: ${outcome.error}`);
            goalModelDigest = { safeMode: true, fallbackReason: outcome.error };
          }
          if (outcome.usage && outcome.usage.repairs > 0) goalModelDigest = { ...goalModelDigest, modelRepairs: outcome.usage.repairs };
          record.goal = outcome.goal;
          if (record.contextUsed && outcome.appliedPreferenceKeys?.length) {
            record.contextUsed = {
              ...record.contextUsed,
              preferenceKeysApplied: [
                ...new Set([...record.contextUsed.preferenceKeysApplied, ...outcome.appliedPreferenceKeys])
              ]
            };
          }
          this._tracer.endSpan(modelSpan, 'OK', undefined, {
            'goal.task_type': outcome.goal.taskType,
            'goal.source': outcome.source
          });
        } catch (err) {
          this._tracer.endSpan(modelSpan, 'ERROR', (err as Error).message);
          throw err;
        }

        await this._persistRun(record);
        await this._eventBus.emit({
          runId: record.runId,
          tenantId: record.tenantId,
          type: 'goal.understood',
          status: record.fsm.state,
          summary: record.goal.rationale || `Understood request (${record.goal.taskType}).`,
          outputDigest: {
            taskType: record.goal.taskType,
            entities: record.goal.entities,
            metrics: record.goal.metrics,
            fiscalYear: record.goal.period.fiscalYear,
            ...goalModelDigest
          },
          budget: record.budgets.snapshot(),
          visibility: 'user',
          allowedIdentifiers: record.goal.entities
        });

        // Clarification pause
        if (record.goal.missingInformation.length > 0 && record.goal.taskType !== 'unsupported') {
          record.clarificationQuestions = record.goal.missingInformation.map((m) => ({
            parameter: m.parameter,
            question: m.question,
            ...(m.options ? { options: m.options } : {})
          }));
          await this._transition(record, 'AWAITING_USER', 'Waiting for user clarification.');
          await this._eventBus.emit({
            runId: record.runId,
            tenantId: record.tenantId,
            type: 'clarification.requested',
            status: 'AWAITING_USER',
            summary: record.clarificationQuestions[0]?.question ?? 'Additional clarification required.',
            outputDigest: { questions: record.clarificationQuestions },
            budget: record.budgets.snapshot(),
            visibility: 'user'
          });
          await this._writeAudit(record.tenantId, record.userId, 'AGENT_RUN_AWAITING_USER', record.runId, {
            missing: record.clarificationQuestions.map((q) => q.parameter)
          });
          this._tracer.endSpan(runSpan, 'OK', undefined, { 'run.paused': 'AWAITING_USER' });
          return this._toView(record);
        }

        // G2-16b: conversation (greeting, thanks, general question). Answered without a plan, tools or SAP data, and labelled
        // as such (completionQuality CONVERSATION). A reply that was not produced by the conversation path is never trusted here.
        if (record.goal.taskType === 'general_chat' && record.conversationReply?.text) {
          const reply = record.conversationReply;
          await this._transition(record, 'RESPONDING', 'Replying to a conversational message.');
          record.completionQuality = 'CONVERSATION';
          record.finalAnswer = reply.text;
          await this._eventBus.emit({
            runId: record.runId,
            tenantId: record.tenantId,
            type: 'response.composed',
            status: 'RESPONDING',
            summary: reply.text,
            outputDigest: { completionQuality: 'CONVERSATION', conversationKind: reply.kind, modelUsed: reply.tokens > 0 },
            budget: record.budgets.snapshot(),
            visibility: 'user'
          });
          await this._finalizeCompleted(record, runSpan, 'Answered a conversational message.');
          return this._toView(record);
        }

        // Honest decline for unsupported or unmapped task types
        const taskInfo = TASK_DESCRIPTIONS[record.goal.taskType];
        const skill = resolveSkillForGoal(record.goal);
        if (record.goal.taskType === 'unsupported' || (!skill && !taskInfo.executableToday)) {
          const reason =
            record.goal.unsupportedReason || `${taskInfo.label}: ${taskInfo.note}`;
          await this._transition(record, 'RESPONDING', 'Declining unsupported task cleanly.');
          record.completionQuality = 'DECLINED';
          record.finalAnswer = reason;
          await this._eventBus.emit({
            runId: record.runId,
            tenantId: record.tenantId,
            type: 'response.composed',
            status: 'RESPONDING',
            summary: reason,
            outputDigest: { completionQuality: 'DECLINED' },
            budget: record.budgets.snapshot(),
            visibility: 'user'
          });
          await this._finalizeCompleted(record, runSpan, 'Declined unsupported request.');
          return this._toView(record);
        }
      }

      this._checkAbortedOrWallClock(record, abortCtl.signal);

      // Stage 2: Planning
      if (!record.activePlan) {
        await this._transition(record, 'PLANNING', 'Creating execution plan.');
        let candidatePlan: AgentPlan;
        let planModelDigest: Record<string, unknown> = {};

        if (record.request) {
          candidatePlan = this._templatePlanner.fromDashboardRequest(record.request, 0);
        } else if (opts.useLlmPlanner && record.goal) {
          const planModelSpan = this._tracer.startSpan({
            runId: record.runId,
            traceId: record.traceId,
            parentSpanId: runSpan.spanId,
            kind: 'model',
            name: 'plan.llm_propose'
          });
          try {
            record.budgets.checkTokensBeforeModelCall(700);
            const proposed = await this._llmPlanner.proposePlan(
              record.goal,
              {
                tenant: record.tenantId,
                userId: record.userId,
                runId: record.runId,
                currentSpec: record.currentSpec,
                prompt: record.rawPrompt ?? undefined
              },
              { signal: abortCtl.signal }
            );
            const tok = proposed.usage
              ? proposed.usage.inputTokens + proposed.usage.outputTokens
              : 0;
            // A spent model call counts against the run budget even when the answer was rejected (fallback with usage).
            if (proposed.source === 'llm' || proposed.usage || proposed.modelCallSpent) {
              record.budgets.checkAndRecordModelCall(tok);
            }
            candidatePlan = proposed.plan;
            planModelDigest = {
              planSource: proposed.source,
              safeMode: proposed.safeMode,
              ...(proposed.fallbackReason ? { fallbackReason: proposed.fallbackReason } : {}),
              ...(Object.keys(proposed.stepRationales).length ? { stepRationales: proposed.stepRationales } : {}),
              ...(proposed.repairs ? { modelRepairs: proposed.repairs } : {})
            };
            if (proposed.safeMode) {
              this._noteSafeMode(record, `planner: ${proposed.fallbackReason ?? 'MODEL_UNAVAILABLE'}`);
            }
            this._tracer.endSpan(planModelSpan, 'OK', undefined, { 'plan.source': proposed.source });
          } catch (err) {
            this._tracer.endSpan(planModelSpan, 'ERROR', (err as Error).message);
            throw err;
          }
        } else if (record.goal) {
          candidatePlan = this._templatePlanner.fromGoal(record.goal, 0, {
            currentSpec: record.currentSpec,
            prompt: record.rawPrompt ?? undefined
          });
        } else {
          throw new Error('Cannot plan run: missing both request and goal.');
        }

        const validation = this._planValidator.validate(candidatePlan, ctx, { runId: record.runId });
        record.budgets.checkPlanSteps(validation.plan.steps.length);
        record.activePlan = validation.plan;
        record.planPreview = validation.planPreview;
        record.policyDecisions.push(...validation.policyDecisionRecords);
        await this._pdp.auditDecisions(validation.policyDecisionRecords, ctx);
        record.steps = this._initializeStepStates(validation.plan, record.tenantId, record.runId);
        await this._persistPlanAndSteps(record);

        await this._eventBus.emit({
          runId: record.runId,
          tenantId: record.tenantId,
          type: 'plan.created',
          status: 'PLANNING',
          summary:
            `Validated ${validation.plan.steps.length}-step plan (${validation.plan.createdBy}).` +
            (planModelDigest['safeMode'] === true
              ? ` Safe mode: the AI planner could not be used (${String(planModelDigest['fallbackReason'])}); the deterministic template plan was used.`
              : ''),
          outputDigest: {
            planId: validation.plan.planId,
            stepCount: validation.plan.steps.length,
            createdBy: validation.plan.createdBy,
            requiresApproval: validation.requiresApproval,
            ...planModelDigest
          },
          budget: record.budgets.snapshot(),
          visibility: 'user',
          allowedIdentifiers: record.goal?.entities
        });

        if (validation.requiresApproval) {
          await this._createApprovalsForValidation(record, validation, 'plan_preview');
          await this._transition(record, 'AWAITING_APPROVAL', validation.approvalReasons.join('; '));
          await this._eventBus.emit({
            runId: record.runId,
            tenantId: record.tenantId,
            type: 'approval.requested',
            status: 'AWAITING_APPROVAL',
            summary: `Policy requires approval: ${validation.approvalReasons.join('; ')}`,
            budget: record.budgets.snapshot(),
            visibility: 'user'
          });
          this._tracer.endSpan(runSpan, 'OK', undefined, { 'run.paused': 'AWAITING_APPROVAL' });
          return this._toView(record);
        }
      } else {
        // Pre-planned input still MUST pass PlanValidator (never bypass validation!)
        await this._transition(record, 'PLANNING', 'Validating provided plan.');
        const validation = this._planValidator.validate(record.activePlan, ctx, { runId: record.runId });
        record.budgets.checkPlanSteps(validation.plan.steps.length);
        record.activePlan = validation.plan;
        record.planPreview = validation.planPreview;
        record.policyDecisions.push(...validation.policyDecisionRecords);
        await this._pdp.auditDecisions(validation.policyDecisionRecords, ctx);
        if (record.steps.length === 0) {
          record.steps = this._initializeStepStates(validation.plan, record.tenantId, record.runId);
        }
        await this._persistPlanAndSteps(record);
        await this._eventBus.emit({
          runId: record.runId,
          tenantId: record.tenantId,
          type: 'plan.created',
          status: 'PLANNING',
          summary: `Validated ${validation.plan.steps.length}-step plan.`,
          outputDigest: {
            planId: validation.plan.planId,
            stepCount: validation.plan.steps.length,
            requiresApproval: validation.requiresApproval
          },
          budget: record.budgets.snapshot(),
          visibility: 'user'
        });

        if (validation.requiresApproval) {
          await this._createApprovalsForValidation(record, validation, 'plan_preview');
          await this._transition(record, 'AWAITING_APPROVAL', validation.approvalReasons.join('; '));
          await this._eventBus.emit({
            runId: record.runId,
            tenantId: record.tenantId,
            type: 'approval.requested',
            status: 'AWAITING_APPROVAL',
            summary: `Policy requires approval: ${validation.approvalReasons.join('; ')}`,
            budget: record.budgets.snapshot(),
            visibility: 'user'
          });
          this._tracer.endSpan(runSpan, 'OK', undefined, { 'run.paused': 'AWAITING_APPROVAL' });
          return this._toView(record);
        }
      }

      // Stage 3: Execute Plan–Act–Observe–Replan loop
      await this._executePlanLoop(record, runSpan, abortCtl, ctx);

      // Check if paused/cancelled inside loop (e.g., ASK_USER, AWAITING_APPROVAL, PAUSED, CANCELLED)
      if (
        record.fsm.state === 'AWAITING_USER' ||
        record.fsm.state === 'AWAITING_APPROVAL' ||
        record.fsm.state === 'PAUSED' ||
        record.fsm.state === 'CANCELLED'
      ) {
        this._tracer.endSpan(runSpan, 'OK', undefined, { 'run.paused': record.fsm.state });
        return this._toView(record);
      }

      // Stage 4: Compose Grounded Response & `create_dashboard` skill
      await this._respondAndComplete(record, runSpan, abortCtl, opts.useModelResponder);
      return this._toView(record);
    } catch (err) {
      await this._handleRunError(record, runSpan, err, abortCtl.signal);
      return this._toView(record);
    }
  }

  private async _driveRecoveredPlan(
    record: InternalRunRecord,
    runSpan: AgentSpan,
    abortCtl: AbortController,
    opts: { nowMs?: number } = {}
  ): Promise<AgentRunView> {
    const ctx: ExecutionContext = {
      organizationId: record.tenantId,
      userId: record.userId,
      userRoles: record.userRoles,
      signal: abortCtl.signal,
      runCache: new Map()
    };

    try {
      // Transition cleanly from PAUSED/AWAITING_APPROVAL/ACTING/etc. if needed
      if (
        record.fsm.state === 'PAUSED' ||
        record.fsm.state === 'AWAITING_APPROVAL' ||
        record.fsm.state === 'OBSERVING' ||
        record.fsm.state === 'PLANNING' ||
        record.fsm.state === 'REPLANNING'
      ) {
        await this._transition(record, 'ACTING', 'Resuming run at step boundary.');
      }

      await this._executePlanLoop(record, runSpan, abortCtl, ctx, opts);
      if (
        record.fsm.state === 'AWAITING_USER' ||
        record.fsm.state === 'AWAITING_APPROVAL' ||
        record.fsm.state === 'PAUSED' ||
        record.fsm.state === 'CANCELLED'
      ) {
        this._tracer.endSpan(runSpan, 'OK');
        return this._toView(record);
      }
      await this._respondAndComplete(record, runSpan, abortCtl, this._useModelResponder);
      return this._toView(record);
    } catch (err) {
      await this._handleRunError(record, runSpan, err, abortCtl.signal);
      return this._toView(record);
    }
  }

  /**
   * G2-17 (T17-06): when AI_PARALLEL_STEPS is on, run independent, pure, no-approval read steps of the plan concurrently and
   * hold their first-attempt outcomes. The ordinary sequential loop still walks every step in plan order and consumes the held
   * outcome, so events, observation, budgets and the merged result are identical to a sequential run; only the waiting is shared.
   * Anything that is not clearly safe (dependencies, approvals, writes, high risk, policy not ALLOW) is left to the normal path.
   */
  private async _prefetchIndependentReads(record: InternalRunRecord, plan: AgentPlan, abortCtl: AbortController, ctx: ExecutionContext, opts: { nowMs?: number }): Promise<void> {
    const cfg = loadConfig();
    if (!cfg.ai.parallelSteps) return;
    const candidates = plan.steps.filter((s) => {
      const m = this.registry.get(s.tool);
      if (!m || s.dependsOn.length > 0 || m.idempotency !== 'pure' || m.approval !== 'never' || m.risk === 'high') return false;
      if (record.steps.some((x) => x.stepId === s.stepId && x.revision === plan.revision && (x.status === 'COMPLETED' || x.status === 'SKIPPED'))) return false;
      return this._pdp.evaluateStep(s, m, { runId: record.runId, userId: record.userId, organizationId: record.tenantId, userRoles: record.userRoles }).decision === 'ALLOW';
    });
    if (candidates.length < 2) return;
    record.prefetched = new Map();
    await runPlanSteps(
      candidates.map((s) => ({ id: s.stepId, dependsOn: [], readOnly: true })),
      async (ps) => {
        const step = candidates.find((c) => c.stepId === ps.id)!;
        try {
          const outcome = await this._executor.executeAttempt({ runId: record.runId, step, ctx, budgets: record.budgets, runSignal: abortCtl.signal, nowMs: opts.nowMs });
          if (outcome.status === 'SUCCESS') record.prefetched!.set(step.stepId, outcome);
        } catch { /* leave it to the normal path, which reports the failure in order */ }
        return null;
      },
      { maxConcurrency: cfg.ai.parallelMax }
    );
  }

  private async _executePlanLoop(
    record: InternalRunRecord,
    runSpan: AgentSpan,
    abortCtl: AbortController,
    ctx: ExecutionContext,
    opts: { nowMs?: number } = {}
  ): Promise<void> {
    let plan = record.activePlan!;
    let stepIndex = 0;
    let replansUsed = record.revisions.length;
    await this._prefetchIndependentReads(record, plan, abortCtl, ctx, opts);

    while (stepIndex < plan.steps.length) {
      this._checkAbortedOrWallClock(record, abortCtl.signal);

      if (record.pauseRequested) {
        await this._transition(record, 'PAUSED', record.pausedReason ?? 'Paused by user at step boundary.');
        await this._eventBus.emit({
          runId: record.runId,
          tenantId: record.tenantId,
          type: 'run.paused',
          status: 'PAUSED',
          summary: record.pausedReason ?? 'Paused by user at step boundary.',
          budget: record.budgets.snapshot(),
          visibility: 'user'
        });
        return;
      }

      const step = plan.steps[stepIndex]!;
      const existingStep = record.steps.find(
        (s) => s.stepId === step.stepId && s.revision === plan.revision
      );

      // Skip already-completed or skipped steps when recovering from crash or after partial replan!
      if (existingStep && (existingStep.status === 'COMPLETED' || existingStep.status === 'SKIPPED')) {
        stepIndex += 1;
        continue;
      }

      // Per-step Policy Enforcement & Bound Approval Check (G2-08)
      const manifest = this.registry.get(step.tool);
      const stepPolicy = this._pdp.evaluateStep(step, manifest, {
        runId: record.runId,
        userId: record.userId,
        organizationId: record.tenantId,
        userRoles: record.userRoles
      });
      await this._pdp.auditDecisions([stepPolicy.record], ctx);

      if (stepPolicy.decision === 'DENY') {
        const denyErr = new Error(stepPolicy.record.reason);
        (denyErr as any).failureCode = 'POLICY_DENIED';
        throw denyErr;
      }

      if (stepPolicy.decision === 'REQUIRE_APPROVAL') {
        const approvalCheck = await this._approvals.verifyForExecution({
          tenantId: record.tenantId,
          runId: record.runId,
          stepId: step.stepId,
          tool: step.tool,
          args: step.args,
          requesterId: record.userId,
          nowMs: opts.nowMs
        });
        if (!approvalCheck.valid) {
          if (approvalCheck.check.reasonCode === 'EXPIRED') {
            await this._approvals.cancelPendingForRun(record.runId, record.tenantId, 'EXPIRED');
            await this._finalizeCancelled(record, `Approval expired: ${approvalCheck.check.reason}`);
            return;
          }
          const created = await this._approvals.requestApproval({
            tenantId: record.tenantId,
            requesterId: record.userId,
            runId: record.runId,
            stepId: step.stepId,
            tool: step.tool,
            args: step.args,
            scope: 'step',
            orgWide: stepPolicy.orgWide,
            requiresSeparateApprover: stepPolicy.requiresSeparateApprover,
            reasonCode: stepPolicy.record.reasonCode,
            reason: stepPolicy.record.reason,
            nowMs: opts.nowMs
          });
          record.approvals = await this._approvals.getRunApprovalViews(record.runId, record.tenantId, opts.nowMs);
          await this._transition(record, 'AWAITING_APPROVAL', stepPolicy.record.reason);
          await this._eventBus.emit({
            runId: record.runId,
            tenantId: record.tenantId,
            type: 'approval.requested',
            stepId: step.stepId,
            status: 'AWAITING_APPROVAL',
            summary: `Step '${step.stepId}' (${step.tool}) requires approval: ${stepPolicy.record.reason}`,
            outputDigest: {
              approvalId: created.approvalId,
              tool: step.tool,
              reasonCode: stepPolicy.record.reasonCode
            },
            budget: record.budgets.snapshot(),
            visibility: 'user'
          });
          return;
        }
      }

      if (record.fsm.state !== 'ACTING') {
        await this._transition(record, 'ACTING', `Executing step ${step.stepId} (${step.tool}).`);
      }

      const stepSpan = this._tracer.startSpan({
        runId: record.runId,
        traceId: record.traceId,
        parentSpanId: runSpan.spanId,
        kind: 'step',
        name: `step.${step.stepId}`,
        attributes: { 'step.tool': step.tool, 'step.number': step.stepNumber }
      });

      record.budgets.consumeStep();
      const stepState = this._ensureStepState(record, step, plan.revision);
      stepState.status = 'RUNNING';
      await this._persistStep(record.runId, record.tenantId, stepState);

      await this._eventBus.emit({
        runId: record.runId,
        tenantId: record.tenantId,
        type: 'step.started',
        stepId: step.stepId,
        status: 'RUNNING',
        summary: step.purpose,
        purpose: step.purpose,
        ...(step.rationale ? { rationale: step.rationale } : {}),
        budget: record.budgets.snapshot(),
        visibility: 'user',
        allowedIdentifiers: record.goal?.entities
      });

      await this._eventBus.emit({
        runId: record.runId,
        tenantId: record.tenantId,
        type: 'tool.selected',
        stepId: step.stepId,
        status: 'RUNNING',
        summary: `Selected tool ${step.tool}`,
        purpose: step.purpose,
        ...(step.rationale ? { rationale: step.rationale } : {}),
        tool: {
          name: step.tool,
          version: this.registry.get(step.tool)?.version ?? '1.0',
          argsRedacted: redactUnknown(step.args, record.goal?.entities) as Record<string, unknown>,
          attempt: stepState.attempt + 1
        },
        budget: record.budgets.snapshot(),
        visibility: 'details',
        allowedIdentifiers: record.goal?.entities
      });

      let attempt = 1;
      let moveToNextStep = false;
      let finishPlanEarly = false;

      while (true) {
        this._checkAbortedOrWallClock(record, abortCtl.signal);
        if (record.fsm.state === 'OBSERVING') {
          await this._transition(record, 'ACTING', `Retrying step ${step.stepId} (attempt ${attempt}).`);
        }

        stepState.attempt = attempt;
        const toolSpan = this._tracer.startSpan({
          runId: record.runId,
          traceId: record.traceId,
          parentSpanId: stepSpan.spanId,
          kind: 'tool',
          name: step.tool,
          attributes: { 'tool.attempt': attempt, 'step.id': step.stepId }
        });

        const early = attempt === 1 ? record.prefetched?.get(step.stepId) : undefined;
        if (early) record.prefetched!.delete(step.stepId);
        const outcome = early ?? await this._executor.executeAttempt({
          runId: record.runId,
          step,
          ctx,
          budgets: record.budgets,
          runSignal: abortCtl.signal,
          nowMs: opts.nowMs
        });

        this._tracer.endSpan(
          toolSpan,
          outcome.status === 'SUCCESS' ? 'OK' : 'ERROR',
          outcome.errorMessage,
          {
            'tool.from_cache': outcome.fromIdempotencyCache,
            'tool.duration_ms': outcome.durationMs
          }
        );
        getTelemetryRuntime().metrics.recordToolAttempt(outcome.status === 'SUCCESS');

        await this._transition(record, 'OBSERVING', `Observing outcome of ${step.stepId} (attempt ${attempt}).`);

        await this._eventBus.emit({
          runId: record.runId,
          tenantId: record.tenantId,
          type: 'tool.result',
          stepId: step.stepId,
          status: outcome.status,
          summary:
            outcome.status === 'SUCCESS'
              ? `${step.tool} completed in ${outcome.durationMs}ms${outcome.fromIdempotencyCache ? ' (cached)' : ''}.`
              : `${step.tool} failed (${outcome.errorCode ?? 'ERROR'}): ${outcome.errorMessage ?? 'error'}`,
          tool: {
            name: step.tool,
            version: this.registry.get(step.tool)?.version ?? '1.0',
            argsRedacted: redactUnknown(step.args, record.goal?.entities) as Record<string, unknown>,
            durationMs: outcome.durationMs,
            attempt
          },
          ...(outcome.outputDigest ? { outputDigest: outcome.outputDigest } : {}),
          budget: record.budgets.snapshot(),
          visibility: 'details',
          allowedIdentifiers: record.goal?.entities
        });

        const toolMaxRetries = this.registry.get(step.tool)?.retry?.max;
        const observation: ObservationOutcome = this._observer.evaluate({
          step,
          stepIndex,
          plan,
          goal: record.goal,
          attempt,
          maxToolRetries:
            typeof toolMaxRetries === 'number'
              ? Math.min(this._maxToolRetries, toolMaxRetries)
              : this._maxToolRetries,
          outcome,
          replansUsed,
          maxReplans: record.budgets.limits.maxReplans,
          priorResults: record.toolResults
        });

        for (const w of observation.qualityWarnings) {
          if (!record.qualityWarnings.includes(w)) {
            record.qualityWarnings.push(w);
          }
        }

        stepState.durationMs = (stepState.durationMs ?? 0) + outcome.durationMs;
        stepState.outputDigest = outcome.outputDigest;
        stepState.errorCode = outcome.errorCode ?? null;
        stepState.errorMessage = outcome.errorMessage ?? null;
        stepState.verdict = observation.verdict;
        stepState.verdictReason = observation.reason;

        await this._eventBus.emit({
          runId: record.runId,
          tenantId: record.tenantId,
          type: 'observation.evaluated',
          stepId: step.stepId,
          status: observation.verdict,
          summary: observation.reason,
          outputDigest: {
            verdict: observation.verdict,
            reasonCode: observation.reasonCode,
            matchedEntities: observation.matchedEntities,
            matchedMetrics: observation.matchedMetrics,
            warningCount: observation.qualityWarnings.length
          },
          budget: record.budgets.snapshot(),
          visibility: 'user',
          allowedIdentifiers: record.goal?.entities
        });

        if (observation.verdict === 'RETRY') {
          await this._persistStep(record.runId, record.tenantId, stepState);
          const delayMs = backoffDelayMs(attempt, this._retryBaseDelayMs, this._retryJitterMs);
          await sleepWithAbort(delayMs, abortCtl.signal);
          attempt += 1;
          continue;
        }

        if (observation.verdict === 'CONTINUE' || observation.verdict === 'FINISH') {
          if (outcome.status === 'SUCCESS' && outcome.result) {
            this._captureToolOutcome(record, step.tool, outcome.result);
          }
          stepState.status = 'COMPLETED';
          stepState.errorCode = null;
          stepState.errorMessage = null;
          await this._persistStep(record.runId, record.tenantId, stepState);
          this._tracer.endSpan(stepSpan, 'OK', undefined, { 'step.verdict': observation.verdict });

          if (observation.verdict === 'FINISH') {
            finishPlanEarly = true;
          } else {
            moveToNextStep = true;
          }
          break;
        }

        if (observation.verdict === 'ASK_USER') {
          stepState.status = 'COMPLETED';
          await this._persistStep(record.runId, record.tenantId, stepState);
          this._tracer.endSpan(stepSpan, 'OK', undefined, { 'step.verdict': 'ASK_USER' });
          if (observation.clarificationQuestion) {
            record.clarificationQuestions = [observation.clarificationQuestion];
          }
          await this._transition(record, 'AWAITING_USER', observation.reason);
          await this._eventBus.emit({
            runId: record.runId,
            tenantId: record.tenantId,
            type: 'clarification.requested',
            stepId: step.stepId,
            status: 'AWAITING_USER',
            summary: observation.clarificationQuestion?.question ?? observation.reason,
            budget: record.budgets.snapshot(),
            visibility: 'user'
          });
          return;
        }

        if (observation.verdict === 'REPLAN') {
          await this._transition(record, 'REPLANNING', observation.reason);
          const replanResult = this._replanner.revise({
            currentPlan: plan,
            failedStepIndex: stepIndex,
            observation,
            budgets: record.budgets,
            ctx
          });

          replansUsed = replanResult.revisionRecord.revision;
          record.revisions.push(replanResult.revisionRecord);
          record.activePlan = replanResult.plan;
          record.planPreview = replanResult.planPreview;
          record.policyDecisions.push(...replanResult.policyDecisionRecords);
          await this._pdp.auditDecisions(replanResult.policyDecisionRecords, ctx);
          plan = replanResult.plan;

          stepState.status = outcome.status === 'SUCCESS' ? 'COMPLETED' : 'SKIPPED';
          await this._persistStep(record.runId, record.tenantId, stepState);
          this._tracer.endSpan(
            stepSpan,
            outcome.status === 'SUCCESS' ? 'OK' : 'ERROR',
            outcome.errorMessage,
            { 'step.verdict': 'REPLAN' }
          );

          // Add new step placeholders and preserve already-completed/skipped unchanged steps across revisions
          for (const ns of replanResult.plan.steps) {
            const newSt = this._ensureStepState(record, ns, replanResult.plan.revision);
            const priorDone = record.steps.find(
              (s) =>
                s.revision < replanResult.plan.revision &&
                s.stepId === ns.stepId &&
                s.tool === ns.tool &&
                canonicalJson(s.args) === canonicalJson(ns.args) &&
                (s.status === 'COMPLETED' || s.status === 'SKIPPED')
            );
            if (priorDone) {
              newSt.status = priorDone.status;
              newSt.attempt = priorDone.attempt;
              newSt.durationMs = priorDone.durationMs;
              newSt.outputDigest = priorDone.outputDigest;
              newSt.verdict = priorDone.verdict;
              newSt.verdictReason = priorDone.verdictReason;
            }
          }
          await this._persistReplan(record, replanResult.revisionRecord);

          await this._eventBus.emit({
            runId: record.runId,
            tenantId: record.tenantId,
            type: 'plan.revised',
            stepId: step.stepId,
            status: 'REPLANNING',
            summary: `Plan revision #${replanResult.revisionRecord.revision}: ${replanResult.revisionRecord.reason}`,
            outputDigest: {
              revision: replanResult.revisionRecord.revision,
              diff: replanResult.revisionRecord.diff,
              scopeExpanded: replanResult.scopeExpansion.expanded
            },
            budget: record.budgets.snapshot(),
            visibility: 'user'
          });

          if (replanResult.requiresApproval) {
            await this._createApprovalsForValidation(record, replanResult, 'replan');
            await this._transition(record, 'AWAITING_APPROVAL', replanResult.approvalReasons.join('; '));
            await this._eventBus.emit({
              runId: record.runId,
              tenantId: record.tenantId,
              type: 'approval.requested',
              status: 'AWAITING_APPROVAL',
              summary: `Replan requires policy approval: ${replanResult.approvalReasons.join('; ')}`,
              budget: record.budgets.snapshot(),
              visibility: 'user'
            });
            return;
          }

          // Advance to the next step in the revised plan (after completed prefix).
          stepIndex = 0;
          while (
            stepIndex < plan.steps.length &&
            record.steps.some(
              (s) => s.stepId === plan.steps[stepIndex]!.stepId && s.status === 'COMPLETED'
            )
          ) {
            stepIndex += 1;
          }
          break;
        }

        // observation.verdict === 'FAIL'
        stepState.status = 'FAILED';
        await this._persistStep(record.runId, record.tenantId, stepState);
        this._tracer.endSpan(stepSpan, 'ERROR', observation.reason, { 'step.verdict': 'FAIL' });

        if (observation.reasonCode === 'CANCELLED') {
          const cancelErr = new Error(observation.reason);
          (cancelErr as any).isCancelled = true;
          throw cancelErr;
        }
        const failErr = new Error(observation.reason);
        (failErr as any).failureCode = this._mapReasonCodeToFailureCode(observation.reasonCode);
        throw failErr;
      }

      if (finishPlanEarly) {
        break;
      }
      if (moveToNextStep) {
        stepIndex += 1;
      }
    }
  }

  private async _respondAndComplete(
    record: InternalRunRecord,
    runSpan: AgentSpan,
    abortCtl: AbortController,
    useModelResponder: boolean
  ): Promise<void> {
    this._checkAbortedOrWallClock(record, abortCtl.signal);
    if (record.fsm.state !== 'RESPONDING') {
      await this._transition(record, 'RESPONDING', 'Composing verified answer and dashboard specification.');
    }

    const rows = extractObservedMetricRows(record.toolResults);
    const allWarnings = [...new Set([...record.qualityWarnings, ...collectQualityWarnings(record.toolResults)])];
    record.qualityWarnings = allWarnings;

    // Compile dashboard when metric results exist and no dashboard tool already built/modified it
    if (
      !record.dashboardSpec &&
      record.toolResults.length > 0 &&
      (!record.goal || record.goal.taskType === 'create_dashboard' || record.goal.taskType === 'answer_question')
    ) {
      record.dashboardSpec = compileDashboardFromToolResults({
        organizationId: record.tenantId,
        userId: record.userId,
        request: record.request,
        goal: record.goal,
        prompt: record.rawPrompt ?? undefined,
        toolResults: record.toolResults
      });
    }

    const skill = record.goal ? resolveSkillForGoal(record.goal) : null;
    const composerAllowModel = skill ? skill.composerSettings.allowModelNarrative : true;
    const citeProvenance = skill ? skill.composerSettings.citeProvenance : true;
    const effectiveUseModel = useModelResponder && composerAllowModel;

    let modelSpan: AgentSpan | undefined;
    if (effectiveUseModel) {
      modelSpan = this._tracer.startSpan({
        runId: record.runId,
        traceId: record.traceId,
        parentSpanId: runSpan.spanId,
        kind: 'model',
        name: 'responder.compose'
      });
    }

    try {
      const composed = await this._responder.compose({
        goal: record.goal,
        rows,
        comparisons: record.comparisons,
        variances: record.variances,
        trends: record.trends,
        reports: record.reports,
        directNotes: record.directNotes,
        provenances: record.provenances,
        qualityWarnings: allWarnings,
        ctx: { tenant: record.tenantId, userId: record.userId, runId: record.runId },
        budgets: record.budgets,
        signal: abortCtl.signal,
        useModel: effectiveUseModel,
        citeProvenance
      });
      if (modelSpan) {
        this._tracer.endSpan(modelSpan, 'OK', undefined, {
          'responder.source': composed.source,
          'responder.grounded': composed.grounded
        });
      }

      record.finalAnswer = composed.text;
      record.completionQuality = allWarnings.some((w) => !/synthetic/i.test(w))
        ? 'WITH_CAVEATS'
        : 'FULL';

      await this._eventBus.emit({
        runId: record.runId,
        tenantId: record.tenantId,
        type: 'response.composed',
        status: 'RESPONDING',
        summary: composed.text.slice(0, 480),
        outputDigest: {
          source: composed.source,
          grounded: composed.grounded,
          regenerations: composed.regenerations,
          completionQuality: record.completionQuality
        },
        budget: record.budgets.snapshot(),
        visibility: 'user',
        allowedIdentifiers: record.goal?.entities
      });

      await this._finalizeCompleted(record, runSpan, 'Run completed successfully.');
    } catch (err) {
      if (modelSpan) this._tracer.endSpan(modelSpan, 'ERROR', (err as Error).message);
      throw err;
    }
  }

  private async _finalizeCompleted(
    record: InternalRunRecord,
    runSpan: AgentSpan,
    reason: string
  ): Promise<void> {
    // Honor saved preferredChartStyle preference when dashboard compiled cleanly
    if (record.dashboardSpec && record.activePreferences?.preferredChartStyle) {
      record.artifacts = {
        ...record.artifacts,
        preferredChartMode:
          (record.artifacts?.preferredChartMode as string | undefined) ??
          record.activePreferences.preferredChartStyle
      };
      if (record.contextUsed && !record.contextUsed.preferenceKeysApplied.includes('preferredChartStyle')) {
        record.contextUsed = {
          ...record.contextUsed,
          preferenceKeysApplied: [...record.contextUsed.preferenceKeysApplied, 'preferredChartStyle']
        };
      }
    }

    // Persist filtered turn & run compaction when context memory is active
    const cfg = loadConfig();
    if (cfg.contextMemory && record.conversationId && record.rawPrompt) {
      const memOn = await this._conversationStore.isMemoryEnabled({
        tenantId: record.tenantId,
        userId: record.userId
      });
      if (memOn) {
        const toolDigests = record.steps
          .filter((s) => s.status === 'COMPLETED' && s.outputDigest)
          .map((s) => ({ tool: s.tool, stepId: s.stepId, ...(s.outputDigest ?? {}) }));
        await this._conversationStore.recordTurnAndMaybeCompact({
          scope: {
            tenantId: record.tenantId,
            userId: record.userId,
            allowedEntities: record.goal?.entities ?? []
          },
          conversationId: record.conversationId,
          runId: record.runId,
          userPrompt: record.rawPrompt,
          assistantSummary: record.finalAnswer ?? reason,
          goal: record.goal,
          toolDigests,
          activeDashboardId: record.dashboardSpec?.dashboardId ?? null,
          currency:
            record.toolResults[0]?.dataQuality?.currency ??
            record.toolResults[0]?.metrics?.[0]?.currency ??
            null
        });
      }
    }

    await this._transition(record, 'COMPLETED', reason);
    record.finishedAt = new Date().toISOString();
    await this._persistRun(record);
    this._tracer.endSpan(runSpan, 'OK', undefined, {
      'run.completion_quality': record.completionQuality ?? 'FULL'
    });
    const finalUsage = record.budgets.snapshot();
    await this._eventBus.emit({
      runId: record.runId,
      tenantId: record.tenantId,
      type: 'observation.evaluated',
      status: 'ADMIN_TELEMETRY',
      summary: `Diagnostics telemetry: tier=${loadConfig().tier}, tokens=${finalUsage.tokens}, models=${finalUsage.modelCalls}.`,
      outputDigest: {
        traceId: record.traceId,
        promptVersion: 'v2',
        modelCalls: finalUsage.modelCalls,
        tokens: finalUsage.tokens,
        environmentTier: loadConfig().tier
      },
      budget: finalUsage,
      visibility: 'admin'
    });
    await this._eventBus.emit({
      runId: record.runId,
      tenantId: record.tenantId,
      type: 'run.completed',
      status: 'COMPLETED',
      summary: record.finalAnswer?.slice(0, 480) || reason,
      outputDigest: {
        completionQuality: record.completionQuality ?? 'FULL',
        hasDashboard: Boolean(record.dashboardSpec)
      },
      budget: finalUsage,
      visibility: 'user'
    });
    await this._writeAudit(record.tenantId, record.userId, 'AGENT_RUN_COMPLETED', record.runId, {
      completionQuality: record.completionQuality,
      steps: record.budgets.snapshot().steps,
      replans: record.budgets.snapshot().replans
    });
    const telemetry = getTelemetryRuntime();
    const traceStatus = this._tracer.isTraceComplete(record.runId);
    telemetry.metrics.recordRunFinished({
      runId: record.runId,
      tenantId: record.tenantId,
      status: 'COMPLETED',
      latencyMs: finalUsage.elapsedMs,
      tokens: finalUsage.tokens,
      costUsd: telemetry.metrics.getRunCostUsd(record.runId),
      hadHumanIntervention: record.approvals.length > 0 || Boolean(record.goal?.missingInformation?.length),
      traceComplete: traceStatus.complete
    });
    telemetry.logger.info('RunEngine', 'run.completed', {
      runId: record.runId,
      traceId: record.traceId,
      tenantId: record.tenantId,
      userId: record.userId,
      durationMs: finalUsage.elapsedMs
    });
  }

  private async _finalizeCancelled(record: InternalRunRecord, reason: string): Promise<void> {
    if (!record.fsm.isTerminal) {
      record.fsm.transitionTo('CANCELLED', reason);
    }
    record.failureReason = reason;
    record.finishedAt = new Date().toISOString();
    for (const st of record.steps) {
      if (st.status === 'PENDING' || st.status === 'RUNNING') {
        st.status = 'CANCELLED';
        await this._persistStep(record.runId, record.tenantId, st);
      }
    }
    await this._persistRun(record);
    await this._eventBus.emit({
      runId: record.runId,
      tenantId: record.tenantId,
      type: 'run.cancelled',
      status: 'CANCELLED',
      summary: reason,
      budget: record.budgets.snapshot(),
      visibility: 'user'
    });
    await this._writeAudit(record.tenantId, record.userId, 'AGENT_RUN_CANCELLED', record.runId, {
      reason
    });
    const cancelUsage = record.budgets.snapshot();
    const telemetry = getTelemetryRuntime();
    telemetry.metrics.recordRunFinished({
      runId: record.runId,
      tenantId: record.tenantId,
      status: 'CANCELLED',
      latencyMs: cancelUsage.elapsedMs,
      tokens: cancelUsage.tokens,
      costUsd: telemetry.metrics.getRunCostUsd(record.runId),
      hadHumanIntervention: record.approvals.length > 0 || Boolean(record.goal?.missingInformation?.length)
    });
  }

  private async _handleRunError(
    record: InternalRunRecord,
    runSpan: AgentSpan,
    err: unknown,
    signal: AbortSignal
  ): Promise<void> {
    const e = err as any;
    if (signal.aborted || e?.isCancelled || e?.name === 'AbortError') {
      const reason = typeof signal.reason === 'string'
        ? signal.reason
        : signal.reason instanceof Error
          ? signal.reason.message
          : 'Run cancelled by user.';
      this._tracer.endSpan(runSpan, 'ERROR', reason);
      await this._finalizeCancelled(record, reason);
      return;
    }

    let failureCode: RunFailureCode = 'UNRECOVERABLE';
    if (err instanceof BudgetExceededError) {
      failureCode = err.failureCode;
    } else if (err instanceof CostCapExceededError) {
      failureCode = 'BUDGET_COST';
    } else if (err instanceof PlanValidationError) {
      failureCode = err.failureCode;
    } else if (err instanceof LLMError) {
      // a USD cap (per run / per organisation per day) is BUDGET_COST; token caps stay BUDGET_TOKENS
      failureCode =
        e?.code === 'BUDGET_EXCEEDED'
          ? err instanceof BudgetCapError && (err.cap === 'run_cost' || err.cap === 'tenant_day_cost')
            ? 'BUDGET_COST'
            : 'BUDGET_TOKENS'
          : 'MODEL_ERROR';
    } else if (e?.failureCode) {
      failureCode = e.failureCode;
    }

    const telemetry = getTelemetryRuntime();
    const usageSnap = record.budgets.snapshot();
    telemetry.metrics.recordRunFinished({
      runId: record.runId,
      tenantId: record.tenantId,
      status: 'FAILED',
      latencyMs: usageSnap.elapsedMs,
      tokens: usageSnap.tokens,
      costUsd: telemetry.metrics.getRunCostUsd(record.runId),
      hadHumanIntervention: record.approvals.length > 0 || Boolean(record.goal?.missingInformation?.length)
    });
    telemetry.logger.error('RunEngine', 'run.failed', {
      runId: record.runId,
      traceId: record.traceId,
      tenantId: record.tenantId,
      userId: record.userId,
      durationMs: usageSnap.elapsedMs,
      attrs: { failureCode }
    });

    const message = (err as Error)?.message || 'Run failed unexpectedly.';
    if (!record.fsm.isTerminal) {
      record.fsm.transitionTo('FAILED', `${failureCode}: ${message}`);
    }
    record.failureCode = failureCode;
    record.failureReason = message.slice(0, 480);
    record.finishedAt = new Date().toISOString();

    for (const st of record.steps) {
      if (st.status === 'RUNNING') {
        st.status = 'FAILED';
        st.errorCode = failureCode;
        st.errorMessage = record.failureReason;
        await this._persistStep(record.runId, record.tenantId, st);
      }
    }

    await this._persistRun(record);
    this._tracer.endSpan(runSpan, 'ERROR', record.failureReason, { 'run.failure_code': failureCode });
    await this._eventBus.emit({
      runId: record.runId,
      tenantId: record.tenantId,
      type: 'run.failed',
      status: 'FAILED',
      summary: `${failureCode}: ${record.failureReason}`,
      outputDigest: { failureCode, ...(err instanceof BudgetCapError ? { budgetCap: err.cap } : {}) },
      budget: record.budgets.snapshot(),
      visibility: 'user'
    });
    await this._writeAudit(record.tenantId, record.userId, 'AGENT_RUN_FAILED', record.runId, {
      failureCode,
      ...(err instanceof BudgetCapError ? { budgetCap: err.cap } : {}),
      steps: record.budgets.snapshot().steps
    });
  }

  // ─── Guards & Helpers ───────────────────────────────────────────────────────

  private _checkAbortedOrWallClock(record: InternalRunRecord, signal: AbortSignal): void {
    if (signal.aborted) {
      const cancelErr = new Error(
        signal.reason instanceof Error ? signal.reason.message : 'Run cancelled by user.'
      );
      (cancelErr as any).isCancelled = true;
      throw cancelErr;
    }
    record.budgets.checkWallClock();
  }

  private _mapReasonCodeToFailureCode(reasonCode: string): RunFailureCode {
    if (reasonCode.startsWith('BUDGET_')) return reasonCode as RunFailureCode;
    if (reasonCode === 'TOOL_TIMEOUT') return 'TOOL_TIMEOUT';
    if (reasonCode === 'AUTHZ_DENIED' || reasonCode === 'ACCESS_DENIED' || reasonCode === 'AUTH') return 'AUTHZ_DENIED';
    if (reasonCode === 'VALIDATION_ERROR') return 'VALIDATION_ERROR';
    if (reasonCode.includes('TOOL') || reasonCode.includes('EMPTY')) return 'TOOL_ERROR';
    return 'UNRECOVERABLE';
  }

  private async _transition(record: InternalRunRecord, next: RunState, reason: string): Promise<void> {
    record.fsm.transitionTo(next, reason);
    await this._persistRun(record);
  }

  private _assertContext(ctx: ExecutionContext): void {
    if (!ctx.organizationId?.trim()) {
      throw new Error('Missing verified organizationId in ExecutionContext.');
    }
    if (!ctx.userId?.trim()) {
      throw new Error('Missing verified userId in ExecutionContext.');
    }
  }

  private _enforceRateLimit(tenantId: string, userId: string): void {
    const key = `${tenantId}:${userId}`;
    const now = Date.now();
    const cutoff = now - 60_000;
    const recent = (this._rateBuckets.get(key) ?? []).filter((ts) => ts > cutoff);
    if (recent.length >= this._rateLimitPerMin) {
      throw new RunRateLimitError(
        `Rate limit exceeded: at most ${this._rateLimitPerMin} agent runs per minute per user.`
      );
    }
    recent.push(now);
    this._rateBuckets.set(key, recent);
  }

  private _enforceConcurrencyLimit(tenantId: string, userId: string): void {
    const active = this.getActiveRunCount(tenantId, userId);
    if (active >= this._maxConcurrentPerUser) {
      throw new RunConcurrencyError(
        `Concurrency limit exceeded: at most ${this._maxConcurrentPerUser} active runs per user.`
      );
    }
  }

  private _initializeStepStates(
    plan: AgentPlan,
    _tenantId: string,
    _runId: string
  ): StoredStepState[] {
    return plan.steps.map((s) => ({
      stepId: s.stepId,
      stepNumber: s.stepNumber,
      revision: plan.revision,
      tool: s.tool,
      purpose: s.purpose,
      args: s.args,
      idempotencyKey: '',
      status: 'PENDING',
      attempt: 0,
      durationMs: null,
      errorCode: null,
      errorMessage: null,
      verdict: null,
      verdictReason: null,
      outputDigest: null
    }));
  }

  private _ensureStepState(
    record: InternalRunRecord,
    step: PlanStep,
    revision: number
  ): StoredStepState {
    let existing = record.steps.find(
      (s) => s.stepId === step.stepId && s.revision === revision
    );
    if (!existing) {
      existing = {
        stepId: step.stepId,
        stepNumber: step.stepNumber,
        revision,
        tool: step.tool,
        purpose: step.purpose,
        args: step.args,
        idempotencyKey: '',
        status: 'PENDING',
        attempt: 0,
        durationMs: null,
        errorCode: null,
        errorMessage: null,
        verdict: null,
        verdictReason: null,
        outputDigest: null
      };
      record.steps.push(existing);
    }
    return existing;
  }

  // ─── Persistence ────────────────────────────────────────────────────────────

  private async _persistRun(record: InternalRunRecord): Promise<void> {
    await runDb(async (db) => {
      const existing = await db.run(
        SELECT.from('sria.finance.AgentRuns').columns('ID').where({ ID: record.runId }).limit(1)
      );
      const payload = {
        tenantId: record.tenantId,
        userId: record.userId,
        conversationId: record.conversationId,
        state: record.fsm.state,
        idempotencyKey: record.idempotencyKey,
        taskTitle: record.taskTitle,
        promptDigest: record.promptDigest,
        goalJson: record.goal ? JSON.stringify(record.goal) : null,
        activePlanJson: record.activePlan ? JSON.stringify(record.activePlan) : null,
        budgetJson: JSON.stringify(record.budgets.limits),
        usageJson: JSON.stringify(record.budgets.snapshot()),
        completionQuality: record.completionQuality,
        failureCode: record.failureCode,
        failureReason: record.failureReason,
        finalAnswer: record.finalAnswer,
        dashboardSpecJson: record.dashboardSpec ? JSON.stringify(record.dashboardSpec) : null,
        contextUsedJson: record.contextUsed ? JSON.stringify(record.contextUsed) : null,
        planPreviewJson: record.planPreview ? JSON.stringify(record.planPreview) : null,
        policyDecisionsJson: record.policyDecisions.length > 0 ? JSON.stringify(record.policyDecisions) : null,
        modelInfoJson: (() => {
          const mi = record.recordedModelInfo !== undefined ? record.recordedModelInfo : this._snapshotModelInfo(record);
          return mi ? JSON.stringify(mi) : null;
        })(),
        pausedReason: record.pausedReason ?? null,
        traceId: record.traceId,
        startedAt: record.startedAt,
        finishedAt: record.finishedAt
      };
      if (existing && existing.length > 0) {
        await db.run(UPDATE('sria.finance.AgentRuns').set(payload).where({ ID: record.runId }));
      } else {
        await db.run(INSERT.into('sria.finance.AgentRuns').entries({ ID: record.runId, ...payload }));
      }
    });
  }

  private async _persistPlanAndSteps(record: InternalRunRecord): Promise<void> {
    await this._persistRun(record);
    for (const st of record.steps) {
      await this._persistStep(record.runId, record.tenantId, st);
    }
  }

  private async _persistStep(
    runId: string,
    tenantId: string,
    st: StoredStepState
  ): Promise<void> {
    const rowId = deterministicUuid(`${runId}:${st.revision}:${st.stepId}`);
    const idempKey =
      st.idempotencyKey || sha256Hex(`${runId}:${st.stepId}:${st.tool}:${canonicalJson(st.args)}`);
    st.idempotencyKey = idempKey;

    await runDb(async (db) => {
      const existing = await db.run(
        SELECT.from('sria.finance.AgentSteps').columns('ID').where({ ID: rowId }).limit(1)
      );
      const rowData = {
        run_ID: runId,
        tenantId,
        stepId: st.stepId,
        stepNumber: st.stepNumber,
        revision: st.revision,
        tool: st.tool,
        purpose: st.purpose.slice(0, 400),
        argsJson: JSON.stringify(redactUnknown(st.args)),
        idempotencyKey: idempKey,
        status: st.status,
        attempt: st.attempt,
        durationMs: st.durationMs,
        errorCode: st.errorCode,
        errorMessage: st.errorMessage ? st.errorMessage.slice(0, 500) : null,
        outputDigestJson: st.outputDigest ? JSON.stringify(st.outputDigest) : null,
        verdict: st.verdict,
        verdictReason: st.verdictReason ? st.verdictReason.slice(0, 400) : null
      };
      if (existing && existing.length > 0) {
        await db.run(UPDATE('sria.finance.AgentSteps').set(rowData).where({ ID: rowId }));
      } else {
        await db.run(INSERT.into('sria.finance.AgentSteps').entries({ ID: rowId, ...rowData }));
      }
    });
  }

  private async _persistReplan(record: InternalRunRecord, rev: PlanRevisionView): Promise<void> {
    await this._persistPlanAndSteps(record);
    await runDb(async (db) => {
      await db.run(
        INSERT.into('sria.finance.PlanRevisions').entries({
          ID: randomUUID(),
          run_ID: record.runId,
          tenantId: record.tenantId,
          revision: rev.revision,
          ts: rev.ts,
          reason: rev.reason.slice(0, 400),
          diffJson: JSON.stringify(rev.diff),
          planJson: JSON.stringify(record.activePlan)
        })
      );
    });
  }

  private async _writeAudit(
    organizationId: string,
    userId: string,
    action: string,
    targetId: string,
    details: Record<string, unknown>
  ): Promise<void> {
    await runDb(async (db) => {
      await db.run(
        INSERT.into('sria.finance.AuditEvents').entries({
          ID: randomUUID(),
          organizationId,
          workspaceId: 'agent-runtime',
          userId,
          action,
          targetId,
          sourceSystem: 'AgentRuntime',
          metricVersion: 'g2-05',
          details: JSON.stringify(redactUnknown(details)).slice(0, 1000)
        })
      );
    });
  }

  private async _findByIdempotencyKey(
    tenantId: string,
    userId: string,
    idempotencyKey: string
  ): Promise<InternalRunRecord | null> {
    for (const r of this._runs.values()) {
      if (r.tenantId === tenantId && r.userId === userId && r.idempotencyKey === idempotencyKey) {
        return r;
      }
    }
    const row = await runDb(async (db) => {
      const rows = await db.run(
        SELECT.from('sria.finance.AgentRuns')
          .where({ tenantId, userId, idempotencyKey })
          .orderBy('startedAt desc')
          .limit(1)
      );
      return rows?.[0] ?? null;
    });
    if (!row) return null;
    const rec = await this._hydrateRecordFromDbRow(row);
    this._runs.set(rec.runId, rec);
    return rec;
  }

  private async _createApprovalsForValidation(
    record: InternalRunRecord,
    validation: {
      plan: AgentPlan;
      planPreview: PlanPreviewView;
      policyDecisionRecords: PolicyDecisionRecord[];
      requiresApproval: boolean;
      approvalReasons: string[];
    },
    scope: 'step' | 'plan_preview' | 'replan'
  ): Promise<void> {
    if (!validation.requiresApproval) return;

    const requireRecords = validation.policyDecisionRecords.filter((d) => d.decision === 'REQUIRE_APPROVAL');
    const planSigPayload = {
      steps: validation.plan.steps.map((s) => ({
        stepId: s.stepId,
        tool: s.tool,
        args: s.args
      }))
    };

    for (const dec of requireRecords) {
      if (dec.stepId === PLAN_PREVIEW_STEP_ID || dec.tool === PLAN_PREVIEW_TOOL) {
        const previewScope = dec.reasonCode === 'APPROVAL_SCOPE_EXPANSION' ? 'replan' : scope;
        await this._approvals.requestApproval({
          tenantId: record.tenantId,
          requesterId: record.userId,
          runId: record.runId,
          stepId: PLAN_PREVIEW_STEP_ID,
          tool: PLAN_PREVIEW_TOOL,
          args: planSigPayload,
          scope: previewScope,
          orgWide: false,
          requiresSeparateApprover: false,
          reasonCode: dec.reasonCode,
          reason: dec.reason
        });
        continue;
      }

      const step = validation.plan.steps.find((s) => s.stepId === dec.stepId);
      if (!step) continue;
      const manifest = this.registry.get(step.tool);
      const stepEval = this._pdp.evaluateStep(step, manifest, {
        runId: record.runId,
        userId: record.userId,
        organizationId: record.tenantId,
        userRoles: record.userRoles
      });
      await this._approvals.requestApproval({
        tenantId: record.tenantId,
        requesterId: record.userId,
        runId: record.runId,
        stepId: step.stepId,
        tool: step.tool,
        args: step.args,
        scope: scope === 'replan' ? 'replan' : 'step',
        orgWide: stepEval.orgWide,
        requiresSeparateApprover: stepEval.requiresSeparateApprover,
        reasonCode: dec.reasonCode,
        reason: dec.reason
      });
    }

    // Fallback when a custom policyHook triggered approval without emitting a REQUIRE_APPROVAL PolicyDecisionRecord
    if (requireRecords.length === 0) {
      await this._approvals.requestApproval({
        tenantId: record.tenantId,
        requesterId: record.userId,
        runId: record.runId,
        stepId: PLAN_PREVIEW_STEP_ID,
        tool: PLAN_PREVIEW_TOOL,
        args: planSigPayload,
        scope,
        orgWide: false,
        requiresSeparateApprover: false,
        reasonCode: 'APPROVAL_PLAN_PREVIEW_THRESHOLD',
        reason: validation.approvalReasons.join('; ') || 'Approval required by policy.'
      });
    }

    record.approvals = await this._approvals.getRunApprovalViews(record.runId, record.tenantId);
    await this._persistRun(record);
  }

  private async _loadTenantRun(runId: string, tenantId: string): Promise<InternalRunRecord> {
    const inMem = this._runs.get(runId);
    if (inMem) {
      if (inMem.tenantId !== tenantId) {
        throw new RunNotFoundError(runId);
      }
      return inMem;
    }

    const row = await runDb(async (db) => {
      const rows = await db.run(
        SELECT.from('sria.finance.AgentRuns')
          .where({ ID: runId, tenantId })
          .limit(1)
      );
      return rows?.[0] ?? null;
    });
    if (!row) {
      throw new RunNotFoundError(runId);
    }
    const rec = await this._hydrateRecordFromDbRow(row);
    this._runs.set(runId, rec);
    return rec;
  }

  private async _loadOwnedRun(runId: string, ctx: ExecutionContext): Promise<InternalRunRecord> {
    const inMem = this._runs.get(runId);
    if (inMem) {
      if (inMem.tenantId !== ctx.organizationId || inMem.userId !== ctx.userId) {
        throw new RunNotFoundError(runId);
      }
      return inMem;
    }

    const row = await runDb(async (db) => {
      const rows = await db.run(
        SELECT.from('sria.finance.AgentRuns')
          .where({ ID: runId, tenantId: ctx.organizationId, userId: ctx.userId })
          .limit(1)
      );
      return rows?.[0] ?? null;
    });
    if (!row) {
      throw new RunNotFoundError(runId);
    }
    const rec = await this._hydrateRecordFromDbRow(row);
    this._runs.set(runId, rec);
    return rec;
  }

  private async _hydrateRecordFromDbRow(row: any): Promise<InternalRunRecord> {
    const budgetLimits = row.budgetJson ? JSON.parse(row.budgetJson) : DEFAULT_RUN_BUDGET;
    const usage = row.usageJson ? JSON.parse(row.usageJson) : {};
    const stepRows = await runDb(async (db) => {
      return db.run(
        SELECT.from('sria.finance.AgentSteps')
          .where({ run_ID: row.ID, tenantId: row.tenantId })
          .orderBy('revision asc, stepNumber asc')
      );
    });
    const revRows = await runDb(async (db) => {
      return db.run(
        SELECT.from('sria.finance.PlanRevisions')
          .where({ run_ID: row.ID, tenantId: row.tenantId })
          .orderBy('revision asc')
      );
    });

    const steps: StoredStepState[] = (stepRows ?? []).map((s: any) => ({
      stepId: s.stepId,
      stepNumber: Number(s.stepNumber),
      revision: Number(s.revision),
      tool: s.tool,
      purpose: s.purpose,
      args: s.argsJson ? JSON.parse(s.argsJson) : {},
      idempotencyKey: s.idempotencyKey,
      status: s.status as StepStatus,
      attempt: Number(s.attempt ?? 0),
      durationMs: s.durationMs !== null && s.durationMs !== undefined ? Number(s.durationMs) : null,
      errorCode: s.errorCode ?? null,
      errorMessage: s.errorMessage ?? null,
      verdict: s.verdict ?? null,
      verdictReason: s.verdictReason ?? null,
      outputDigest: s.outputDigestJson ? JSON.parse(s.outputDigestJson) : null
    }));

    const revisions: PlanRevisionView[] = (revRows ?? []).map((rv: any) => ({
      revision: Number(rv.revision),
      ts: typeof rv.ts === 'string' ? rv.ts : new Date(rv.ts).toISOString(),
      reason: rv.reason,
      diff: rv.diffJson ? JSON.parse(rv.diffJson) : { added: [], removed: [], modified: [] }
    }));

    const approvals = await this._approvals.getRunApprovalViews(row.ID, row.tenantId);

    return {
      runId: row.ID,
      conversationId: row.conversationId ?? null,
      tenantId: row.tenantId,
      userId: row.userId,
      userRoles: ['FinanceAnalyst'],
      idempotencyKey: row.idempotencyKey ?? null,
      taskTitle: row.taskTitle ?? null,
      rawPrompt: null,
      promptDigest: row.promptDigest ?? null,
      fsm: RunStateMachine.restore(row.state as RunState, []),
      goal: row.goalJson ? JSON.parse(row.goalJson) : null,
      activePlan: row.activePlanJson ? JSON.parse(row.activePlanJson) : null,
      planPreview: row.planPreviewJson ? JSON.parse(row.planPreviewJson) : null,
      approvals,
      policyDecisions: row.policyDecisionsJson ? JSON.parse(row.policyDecisionsJson) : [],
      pauseRequested: false,
      pausedReason: row.pausedReason ?? null,
      recordedModelInfo: parseRecordedModelInfo(row.modelInfoJson),
      budgets: BudgetTracker.fromUsage(budgetLimits, usage),
      completionQuality: (row.completionQuality as CompletionQuality) ?? null,
      failureCode: (row.failureCode as RunFailureCode) ?? null,
      failureReason: row.failureReason ?? null,
      finalAnswer: row.finalAnswer ?? null,
      dashboardSpec: row.dashboardSpecJson ? JSON.parse(row.dashboardSpecJson) : null,
      contextUsed: row.contextUsedJson ? JSON.parse(row.contextUsedJson) : null,
      contextPack: null,
      activeTaskState: null,
      activePreferences: {},
      traceId: row.traceId ?? randomUUID(),
      startedAt: row.startedAt ? new Date(row.startedAt).toISOString() : new Date().toISOString(),
      finishedAt: row.finishedAt ? new Date(row.finishedAt).toISOString() : null,
      steps,
      revisions,
      toolResults: [],
      comparisons: [],
      variances: [],
      trends: [],
      reports: [],
      provenances: [],
      directNotes: [],
      artifacts: {},
      qualityWarnings: [],
      clarificationQuestions: []
    };
  }

  private _captureToolOutcome(record: InternalRunRecord, toolName: string, result: unknown): void {
    const r = result as Record<string, any>;
    switch (toolName) {
      case 'get_finance_metrics':
        record.toolResults.push(result as GetFinanceMetricsResult);
        if (r.provenance) record.provenances.push(r.provenance as ProvenanceV2);
        return;
      case 'compare_entities':
      case 'compare_periods':
        record.comparisons.push(result as ComparisonResult);
        record.artifacts.comparison = result;
        if (Array.isArray(r.provenances)) {
          for (const p of r.provenances) record.provenances.push(p as ProvenanceV2);
        }
        return;
      case 'explain_variance':
        record.variances.push(result as ExplainVarianceResult);
        record.artifacts.variance = result;
        return;
      case 'analyze_trend':
        record.trends.push(result as AnalyzeTrendResult);
        record.artifacts.trend = result;
        return;
      case 'get_finance_breakdown':
        record.artifacts.breakdown = result;
        if (r.provenance) record.provenances.push(r.provenance as ProvenanceV2);
        return;
      case 'detect_anomalies':
        record.artifacts.anomalies = result;
        return;
      case 'build_report':
        record.reports.push(result as ReportDocument);
        record.artifacts.report = result;
        if (r.provenance) record.provenances.push(r.provenance as ProvenanceV2);
        return;
      case 'export_report':
        record.artifacts.export = result;
        return;
      case 'get_metric_definition':
        record.artifacts.metricDefinition = result;
        if (typeof r.explanation === 'string' && r.explanation.length > 0) {
          record.directNotes.push(r.explanation);
        }
        return;
      case 'search_glossary':
        record.artifacts.glossary = result;
        if (typeof r.exactResolution?.message === 'string' && r.exactResolution.message.length > 0) {
          record.directNotes.push(r.exactResolution.message);
        }
        return;
      case 'get_data_provenance':
        record.artifacts.provenance = result;
        if (r.provenance) record.provenances.push(r.provenance as ProvenanceV2);
        if (typeof r.citation === 'string' && r.citation.length > 0) {
          record.directNotes.push(r.citation);
        }
        return;
      case 'create_dashboard':
        if (r.dashboardSpec) record.dashboardSpec = r.dashboardSpec as DashboardSpec;
        record.artifacts.createDashboard = result;
        return;
      case 'modify_dashboard':
        if (r.dashboardSpec) record.dashboardSpec = r.dashboardSpec as DashboardSpec;
        record.artifacts.modifyResult = result;
        if (typeof r.summary === 'string' && r.summary.length > 0) {
          record.directNotes.push(r.summary);
        }
        return;
      case 'save_dashboard':
      case 'reopen_dashboard':
      case 'refresh_dashboard':
        if (r.dashboardSpec) record.dashboardSpec = r.dashboardSpec as DashboardSpec;
        record.artifacts.dashboardAction = result;
        if (typeof r.summary === 'string' && r.summary.length > 0) {
          record.directNotes.push(r.summary);
        }
        return;
      case 'get_run_status':
        record.artifacts.runStatus = result;
        return;
      default:
        record.artifacts[toolName] = result;
    }
  }

  private async _hydrateViewFromDbRow(row: any): Promise<AgentRunView> {
    const rec = await this._hydrateRecordFromDbRow(row);
    return this._toView(rec);
  }

  /** Record why a run is in safe mode (deduplicated; shown in the run view's modelInfo and in events). */
  private _noteSafeMode(record: InternalRunRecord, reason: string): void {
    const list = (record.safeModeReasons ??= []);
    if (!list.includes(reason)) list.push(reason);
  }

  private _resolveGateway(): LLMGateway | null {
    try {
      if (this._gatewayOpt) return this._gatewayOpt;
      const fromPlanner = (this._llmPlanner as unknown as { activeGateway?: LLMGateway }).activeGateway;
      if (fromPlanner) return fromPlanner;
      return getGateway();
    } catch {
      return null;
    }
  }

  /**
   * Which brain produced this run (mock / replay / live), the provider and models, and the deterministic
   * cost and token totals from the usage meter. Aggregates only: no prompts, answers or keys.
   */
  private _modelInfo(record: InternalRunRecord): ModelInfo | undefined {
    // A run reopened from storage shows the label recorded while it ran; null = recorded nothing ("model not recorded"),
    // never the CURRENT gateway's label.
    if (record.recordedModelInfo !== undefined) return record.recordedModelInfo ?? undefined;
    return this._snapshotModelInfo(record);
  }

  /** The label of the gateway a run is executing on now (stored with the run on every persist). */
  private _snapshotModelInfo(record: InternalRunRecord): ModelInfo | undefined {
    const gw = this._resolveGateway();
    if (!gw || (gw.mode !== 'mock' && gw.mode !== 'replay' && gw.mode !== 'live')) return undefined;
    const meter = gw.meter as { costUsdByRun?: (id: string) => number; tokensUsedByRun?: (id: string) => number } | undefined;
    const goalModel = typeof gw.modelFor === 'function' ? gw.modelFor('goal_understanding') : undefined;
    const plannerModel = typeof gw.modelFor === 'function' ? gw.modelFor('planning') : undefined;
    const reasons = record.safeModeReasons ?? [];
    return {
      mode: gw.mode,
      provider: String(gw.providerName ?? 'unknown').slice(0, 64),
      ...(goalModel ? { goalModel: goalModel.slice(0, 100) } : {}),
      ...(plannerModel ? { plannerModel: plannerModel.slice(0, 100) } : {}),
      costUsd: Math.max(0, meter?.costUsdByRun?.(record.runId) ?? 0),
      tokens: Math.max(0, Math.round(meter?.tokensUsedByRun?.(record.runId) ?? 0)),
      safeMode: reasons.length > 0,
      ...(reasons.length > 0 ? { safeModeReason: reasons.join('; ').slice(0, 300) } : {}),
      ...(record.conversationReply ? { conversationBy: record.conversationReply.tokens > 0 ? ('model' as const) : ('template' as const) } : {})
    };
  }

  private _toView(record: InternalRunRecord): AgentRunView {
    const stepsView: AgentStepView[] = record.steps.map((s) => {
      const manifest = this.registry.get(s.tool);
      return {
        stepId: s.stepId,
        stepNumber: s.stepNumber,
        revision: s.revision,
        tool: s.tool,
        ...(manifest
          ? {
              family: manifest.family,
              priority: manifest.priority,
              risk: manifest.risk,
              dataClass: manifest.dataClass
            }
          : {}),
        purpose: s.purpose,
        status: s.status,
        attempt: s.attempt,
        durationMs: s.durationMs,
        errorCode: s.errorCode,
        errorMessage: s.errorMessage,
        verdict: s.verdict,
        verdictReason: s.verdictReason,
        outputDigest: s.outputDigest
      };
    });

    const pendingApprovals = record.approvals.filter((a) => a.status === 'PENDING');

    const modelInfo = this._modelInfo(record);

    return AgentRunViewSchema.parse({
      runId: record.runId,
      conversationId: record.conversationId,
      taskTitle: record.taskTitle,
      state: record.fsm.state,
      promptDigest: record.promptDigest,
      goal: record.goal as unknown as Record<string, unknown> | null,
      plan: record.activePlan as unknown as Record<string, unknown> | null,
      ...(record.planPreview ? { planPreview: record.planPreview } : {}),
      ...(pendingApprovals.length > 0 ? { pendingApprovals } : {}),
      ...(record.approvals.length > 0 ? { approvalHistory: record.approvals } : {}),
      ...(record.policyDecisions.length > 0 ? { policyDecisions: record.policyDecisions } : {}),
      ...(record.pausedReason ? { pausedReason: record.pausedReason } : {}),
      budget: record.budgets.limits,
      usage: record.budgets.snapshot(),
      completionQuality: record.completionQuality,
      failureCode: record.failureCode,
      failureReason: record.failureReason,
      finalAnswer: record.finalAnswer,
      dashboardSpec: record.dashboardSpec as unknown as Record<string, unknown> | null,
      ...(Object.keys(record.artifacts).length > 0 ? { artifacts: record.artifacts } : {}),
      ...(record.contextUsed ? { contextUsed: record.contextUsed } : {}),
      ...(modelInfo ? { modelInfo } : {}),
      steps: stepsView,
      revisions: record.revisions,
      traceId: record.traceId,
      startedAt: record.startedAt,
      finishedAt: record.finishedAt
    });
  }
}

let sharedRunEngine: RunEngine | undefined;

export function getRunEngine(): RunEngine {
  if (!sharedRunEngine) {
    sharedRunEngine = new RunEngine();
  }
  return sharedRunEngine;
}

export function resetRunEngine(): void {
  sharedRunEngine = undefined;
}
