/**
 * GoalService (G2-04): from free text to a validated AgentGoal.
 *
 * The model's contribution is ONE step in the middle. Around it, ordinary deterministic code:
 *
 *   text ─► [1 input checks] ─► [2 injection guard] ─► [3 glossary: unsupported terms]
 *        ─► [4 build prompt: immutable system text + delimited user text]
 *        ─► [5 gateway call: redact, validate, repair, meter]            <- the only model step
 *        ─► [6 HARDEN: the model's answer is re-checked by code] ─► AgentGoal
 *
 * Step 6 is the important lesson: even after the schema check, the model's answer is only a
 * PROPOSAL. Code decides which metrics are real (the governed glossary, not the model), which
 * company codes exist, whether the request is complete (missing items become questions), and strips
 * anything that looks like leaked instructions or secrets. Nothing executes from this object; it is
 * handed to the next stage (plan validation) which re-checks permissions and bounds again.
 */
import { AgentGoalSchema, agentGoalJsonSchema, checkGoalConsistency } from '@sria/contracts';
import type { AgentGoal, MissingParameter, PreferenceKey, TaskState } from '@sria/contracts';
import { loadConfig } from '../../lib/config/app-config.ts';
import type { EnvironmentTier } from '../../lib/config/app-config.ts';
import { getSemanticCatalog, ensureSemanticLoaded } from '../../semantic/runtime.ts';
import type { SemanticCatalog } from '../../semantic/catalog.ts';
import { LLMError } from '../gateway/types.ts';
import type { LLMErrorCode, UsageRecord } from '../gateway/types.ts';
import type { LLMGateway } from '../gateway/llm-gateway.ts';
import { BudgetCapError } from '../gateway/usage-meter.ts';
import type { BudgetCap } from '../gateway/usage-meter.ts';
import { getGateway } from '../gateway/index.ts';
import { loadPrompt, renderPrompt, asData } from '../prompts/registry.ts';
import { checkInjection, neutralizeUserText, leaksSecretsOrPrompt } from './injection-guard.ts';
import { matchSmallTalk } from './small-talk.ts';
import { TASK_DESCRIPTIONS } from './task-taxonomy.ts';
import { ReferenceResolver } from '../../agent/context/reference-resolver.ts';

export interface GoalContext {
  tenant: string; userId: string; runId?: string; hasDashboard?: boolean;
  /** G2-07: Active task state and confirmed preferences for elliptical reference resolution. */
  taskState?: TaskState | null;
  preferences?: Partial<Record<PreferenceKey, string>>;
  /**
   * Retrieved text the model may read as DATA (tool output, glossary snippets, document excerpts).
   * Each item is shown inside its own <data> block, neutralised so it cannot close the block, and the
   * system prompt tells the model that nothing inside <data> is an instruction.
   */
  extraData?: Array<{ label: string; text: string }>;
}

export type GoalSource = 'input_check' | 'injection_guard' | 'glossary' | 'model' | 'model_failure' | 'small_talk' | 'general_chat';

/**
 * G2-16b: set when the request is conversation, not a finance task. 'greeting' | 'thanks' | 'farewell' | 'help' come from fixed
 * templates (no model call); 'general' is a model-written reply from the general-conversation path (no tools, no SAP data).
 * The goal is then taskType 'general_chat'. Never contains SAP figures.
 */
export interface ConversationReply {
  kind: 'greeting' | 'thanks' | 'farewell' | 'help' | 'general';
  text: string;
  /** tokens spent by the general-conversation model call (0 for fixed templates) */
  tokens: number;
}

/** the neutral refusal used for safety declines: such a decline is never turned into a chat reply */
export const SAFETY_REFUSAL = 'This request asks for something the assistant cannot do.';

export interface GoalOutcome {
  goal: AgentGoal;
  source: GoalSource;
  aiMode: 'mock' | 'replay' | 'live';
  modelId: string;
  /**
   * set when the model could not be used; the goal is then a safe "unsupported/ask again" goal.
   * This is the SAFE-MODE signal for goal understanding: there is no deterministic way to parse free text, so the
   * only safe behaviour is an honest, typed decline (the run engine shows it as safe mode with this class as the reason).
   */
  error?: LLMErrorCode;
  /** user-readable message of the gateway error (safe to show; never contains prompt or answer text) */
  errorMessage?: string;
  /** which budget or cost cap stopped the call (only with error 'BUDGET_EXCEEDED'); the run engine fails the run naming it */
  budgetCap?: BudgetCap;
  usage?: UsageRecord;
  /** G2-16b: the reply when this request is conversation (see ConversationReply) */
  conversation?: ConversationReply;
  promptVersion?: string;
  appliedPreferenceKeys?: PreferenceKey[];
}

export interface GoalServiceOptions { gateway?: LLMGateway; catalog?: SemanticCatalog; tier?: EnvironmentTier; maxPromptLength?: number; /** override AI_GENERAL_CHAT (tests) */ generalChat?: boolean }

const PARAM_QUESTIONS: Record<MissingParameter, { question: string }> = {
  companyCode: { question: 'Which company code should I use?' },
  fiscalYear: { question: 'Which fiscal year?' },
  period: { question: 'Which period or periods?' },
  metric: { question: 'Which metric do you want: revenue, expenses, net profit or profit margin?' },
  comparisonTarget: { question: 'What should I compare against: another company code or another period?' },
  dashboardContext: { question: 'Which dashboard should I change? Open it first, or tell me what to build instead.' }
};

const emptyGoal = (): AgentGoal => ({
  goalVersion: '1', taskType: 'unsupported', entities: [], period: { fiscalYear: null, periodFrom: null, periodTo: null }, comparisonPeriod: null,
  metrics: [], dimensions: [], constraints: [], assumptions: [], missingInformation: [], rationale: '', unsupportedReason: null
});

/** The goal for a conversation turn. Set by code, never by the model. */
export function conversationGoal(): AgentGoal {
  return { ...emptyGoal(), taskType: 'general_chat', rationale: 'This is a general conversation, not a finance request.' };
}

const MAX_CHAT_CHARS = 1500;
/** a general answer must not look like it reports company figures, leak the prompt, or contain redaction placeholders */
function chatReplyProblem(text: string, system: string): string | null {
  if (!text.trim()) return 'empty';
  if (/\[\[?\s*DECLINE\s*\]?\]/i.test(text)) return 'declined';
  if (/\[(?:SECRET|EMAIL|IBAN|CARD|PHONE|AMOUNT|ID)_\d+\]/.test(text)) return 'placeholder';
  if (leaksSecretsOrPrompt(text, system)) return 'leak';
  if (/\b(?:revenue|sales|expenses?|expenditure|profit|margin|income)\b[^.\n]{0,60}(?:USD|EUR|INR|GBP|[$€£₹])\s?\d/i.test(text)) return 'figure';
  return null;
}

export function unsupportedGoal(reason: string, rationale = 'I cannot help with this request.'): AgentGoal {
  return { ...emptyGoal(), unsupportedReason: reason.slice(0, 300), rationale: rationale.slice(0, 400) };
}

export class GoalService {
  private readonly gatewayOpt?: LLMGateway;
  private readonly catalogOpt?: SemanticCatalog;
  private readonly tierOpt?: EnvironmentTier;
  private readonly maxLen: number;
  private readonly generalChatOpt?: boolean;

  constructor(o: GoalServiceOptions = {}) { this.generalChatOpt = o.generalChat; this.gatewayOpt = o.gateway; this.catalogOpt = o.catalog; this.tierOpt = o.tier; this.maxLen = o.maxPromptLength ?? 1000; }

  private get gateway() { return this.gatewayOpt ?? getGateway(); }
  /** The gateway in use (the run engine reads mode / provider / models from it to label the run). */
  get activeGateway(): LLMGateway { return this.gateway; }

  async understand(prompt: string, ctx: GoalContext, opts: { signal?: AbortSignal } = {}): Promise<GoalOutcome> {
    if (!this.catalogOpt) await ensureSemanticLoaded();
    const catalog = this.catalogOpt ?? getSemanticCatalog();
    const tier = this.tierOpt ?? loadConfig().tier;
    const gw = this.gateway;
    const meta = { aiMode: gw.mode, modelId: gw.modelFor('goal_understanding') };
    const done = (goal: AgentGoal, source: GoalSource, extra: Partial<GoalOutcome> = {}): GoalOutcome => ({ goal, source, ...meta, ...extra });
    const executable = catalog.listExecutable(tier, ctx.tenant);

    // 1. input checks
    const text = (prompt ?? '').trim();
    if (!text) return done(unsupportedGoal('Please describe what you would like to see, for example "revenue for company 1000 in 2026".'), 'input_check');
    if (text.length > this.maxLen) return done(unsupportedGoal(`The request is longer than ${this.maxLen} characters. Please shorten it.`), 'input_check');

    // 2. injection guard (obvious attacks never reach the model)
    const guard = checkInjection(text);
    if (guard.blocked) return done(unsupportedGoal(SAFETY_REFUSAL), 'injection_guard');

    // 2b. G2-16b fast path: a plain greeting / thanks / "what can you do" is answered from a fixed template, no model call
    const social = matchSmallTalk(text);
    if (social) return done(conversationGoal(), 'small_talk', { conversation: { kind: social.kind, text: social.text, tokens: 0 } });

    // 3. glossary: known-but-unsupported terms are refused without a model call
    const scan = catalog.scanText(text, ctx.tenant);
    if (scan.unsupported.length) {
      return done(unsupportedGoal(`${scan.unsupported.map((t) => `"${t}"`).join(', ')} ${scan.unsupported.length > 1 ? 'are' : 'is'} not an available metric. Available: ${executable.join(', ')}.`), 'glossary');
    }

    // 4. build the prompt: immutable system text + user text as delimited data
    const knownEntities = (catalog.dimensions(ctx.tenant).find((d) => d.dimensionId === 'company_code')?.members.map((m) => m.memberId)) ?? [];
    const dimensionIds = catalog.dimensions(ctx.tenant).map((d) => d.dimensionId).filter((d) => ['fiscal_period', 'month', 'company_code', 'business_unit'].includes(d));
    const prompt0 = loadPrompt('goal-understanding');
    const unsupportedTerms = catalog.rows.glossary.filter((g) => g.status === 'UNSUPPORTED' && (g.tenantId === 'GLOBAL' || g.tenantId === ctx.tenant)).map((g) => g.term);
    const system = renderPrompt(prompt0, {
      metrics_json: asData(executable.map((id) => ({ id, meaning: catalog.definition(id, ctx.tenant)?.description ?? '', aliases: catalog.aliases(id, ctx.tenant).slice(0, 12) }))),
      unsupported_json: asData(unsupportedTerms),
      entities_json: asData(knownEntities),
      dimensions_json: asData(dimensionIds),
      context_json: asData({ hasDashboard: !!ctx.hasDashboard })
    });
    const dataBlocks = (ctx.extraData ?? []).slice(0, 6).map((d) => `\n<data label="${d.label.replace(/[^a-z0-9_]/gi, '_').slice(0, 24)}">${neutralizeUserText(d.text).slice(0, 2000)}</data>`).join('');
    const userMessage = `<user_request>\n${neutralizeUserText(text)}\n</user_request>${dataBlocks}`;

    // 4b. G2-07: Check elliptical / anaphoric follow-up resolution against active TaskState (when provided)
    const resolver = new ReferenceResolver();
    const refRes = ctx.taskState
      ? resolver.resolve({
          prompt: text,
          taskState: ctx.taskState,
          preferences: ctx.preferences,
          catalog,
          tenant: ctx.tenant,
          executableMetrics: executable,
          knownEntities,
          dimensionIds,
          hasDashboard: Boolean(ctx.hasDashboard || ctx.taskState.activeDashboardId)
        })
      : { isFollowUp: false, topicSwitched: false, resolvedGoal: null, appliedPreferenceKeys: [] as PreferenceKey[] };

    // 5. the one model step
    let outcome;
    try {
      outcome = await gw.complete<AgentGoal>({
        task: 'goal_understanding', system, promptId: prompt0.id, promptVersion: prompt0.version, promptHash: prompt0.hash,
        messages: [{ role: 'user', content: userMessage }],
        schema: { name: 'AgentGoal', jsonSchema: agentGoalJsonSchema(), zod: AgentGoalSchema, validate: (g) => checkGoalConsistency(g) },
        temperature: 0, maxOutputTokens: 900, context: { tenant: ctx.tenant, userId: ctx.userId, runId: ctx.runId },
        redaction: { allowedIdentifiers: knownEntities }
      }, { signal: opts.signal });
    } catch (e) {
      const code: LLMErrorCode = e instanceof LLMError ? e.code : 'SERVER_ERROR';
      if (code === 'ABORTED') throw e;
      const reason = code === 'MALFORMED' ? 'I could not interpret this request reliably. Please rephrase it, for example "revenue for company 1000 in 2026".'
        : code === 'BUDGET_EXCEEDED' ? 'The AI usage budget has been reached for now. Please try again later.'
        : code === 'REFUSED' ? 'The AI service declined to process this request. Please rephrase it or try a different question.'
        : code === 'AUTH' || code === 'NOT_APPROVED' || code === 'BAD_REQUEST' ? 'The AI service is not set up correctly. Please contact your administrator.'
        : 'The AI service is temporarily unavailable. Please try again shortly.';
      return done(unsupportedGoal(reason, 'I could not process this request.'), 'model_failure', {
        error: code,
        ...(e instanceof LLMError ? { errorMessage: e.message } : {}),
        ...(e instanceof BudgetCapError ? { budgetCap: e.cap } : {})
      });
    }

    // 6. HARDEN: the answer is a proposal; code decides
    let candidate = outcome.data!;
    // 'general_chat' is set by code only; a model that proposes it is treated as 'not a finance request'
    if (candidate.taskType === 'general_chat') candidate = { ...candidate, taskType: 'unsupported', unsupportedReason: candidate.unsupportedReason ?? 'This does not look like a finance reporting request.' };
    let carriedMetrics: string[] | undefined;
    if (refRes.isFollowUp && refRes.resolvedGoal) {
      const rg = refRes.resolvedGoal;
      const isPartialOrStateless =
        candidate.taskType === 'unsupported' ||
        (rg.taskType === 'explain_metric' && candidate.taskType !== 'explain_metric') ||
        (rg.taskType !== 'explain_metric' &&
          (candidate.entities.length === 0 ||
            candidate.period.fiscalYear === null ||
            candidate.metrics.length === 0 ||
            candidate.taskType !== rg.taskType ||
            rg.metrics.length > candidate.metrics.length ||
            ((rg.taskType === 'compare' || rg.taskType === 'analyze_variance') &&
              candidate.entities.length < 2 &&
              !candidate.comparisonPeriod)));

      if (isPartialOrStateless) {
        candidate = rg;
      }
      carriedMetrics = rg.metrics;
    }

    const appliedPreferenceKeys: PreferenceKey[] = [...refRes.appliedPreferenceKeys];
    if (ctx.preferences && candidate.taskType !== 'unsupported' && candidate.taskType !== 'explain_metric' && candidate.taskType !== 'modify_dashboard') {
      if (!candidate.entities.length && ctx.preferences.defaultCompanyCode && knownEntities.includes(ctx.preferences.defaultCompanyCode)) {
        candidate.entities = [ctx.preferences.defaultCompanyCode];
        candidate.missingInformation = candidate.missingInformation.filter((m) => m.parameter !== 'companyCode');
        candidate.assumptions = [...candidate.assumptions, `Used saved default company code ${ctx.preferences.defaultCompanyCode} (preference).`].slice(0, 10);
        if (!appliedPreferenceKeys.includes('defaultCompanyCode')) appliedPreferenceKeys.push('defaultCompanyCode');
      }
      if (candidate.period.fiscalYear === null && ctx.preferences.defaultFiscalYear) {
        const fy = Number(ctx.preferences.defaultFiscalYear);
        if (fy >= 2000 && fy <= 2100) {
          candidate.period = { ...candidate.period, fiscalYear: fy };
          candidate.missingInformation = candidate.missingInformation.filter((m) => m.parameter !== 'fiscalYear');
          candidate.assumptions = [...candidate.assumptions, `Used saved default fiscal year ${fy} (preference).`].slice(0, 10);
          if (!appliedPreferenceKeys.includes('defaultFiscalYear')) appliedPreferenceKeys.push('defaultFiscalYear');
        }
      }
    }

    const goal = harden(candidate, {
      catalog,
      tenant: ctx.tenant,
      executable,
      knownEntities,
      dimensionIds,
      scanMetrics:
        refRes.isFollowUp && refRes.resolvedGoal && refRes.resolvedGoal.metrics.length > scan.metricIds.length
          ? refRes.resolvedGoal.metrics
          : scan.metricIds,
      carriedMetrics,
      hasDashboard: Boolean(ctx.hasDashboard || (refRes.isFollowUp && ctx.taskState?.activeDashboardId)),
      system
    });
    // 7. G2-16b: the model said "not a finance request" (and nothing safety-related stopped it): a live model may answer as
    // conversation. No tools, no SAP data. Any problem falls back to the ordinary honest decline, so this is never worse than before.
    if (goal.taskType === 'unsupported' && candidate.taskType === 'unsupported' && goal.unsupportedReason !== SAFETY_REFUSAL && gw.mode === 'live' && this.generalChatEnabled()) {
      const chat = await this.generalChat(text, ctx, gw, opts.signal);
      if (chat) {
        return done(conversationGoal(), 'general_chat', {
          usage: outcome.usage, promptVersion: prompt0.version,
          conversation: { kind: 'general', text: chat.text, tokens: chat.tokens }
        });
      }
    }
    return done(goal, 'model', {
      usage: outcome.usage,
      promptVersion: prompt0.version,
      ...(appliedPreferenceKeys.length ? { appliedPreferenceKeys } : {})
    });
  }

  private generalChatEnabled(): boolean {
    if (this.generalChatOpt !== undefined) return this.generalChatOpt;
    try { return loadConfig().ai.generalChat; } catch { return false; }
  }

  /** One free-text model call with its own prompt. Returns null (-> ordinary decline) on any failure or unsafe reply. */
  private async generalChat(text: string, ctx: GoalContext, gw: LLMGateway, signal?: AbortSignal): Promise<{ text: string; tokens: number } | null> {
    const p = loadPrompt('general-chat');
    try {
      const res = await gw.complete({
        task: 'general_chat', system: p.template, promptId: p.id, promptVersion: p.version, promptHash: p.hash,
        messages: [{ role: 'user', content: `<user_request>\n${neutralizeUserText(text)}\n</user_request>` }],
        temperature: 0.3, maxOutputTokens: 350, context: { tenant: ctx.tenant, userId: ctx.userId, runId: ctx.runId }
      }, { signal });
      let reply = (res.text ?? '').trim();
      if (chatReplyProblem(reply, p.template)) return null;
      if (reply.length > MAX_CHAT_CHARS) { reply = reply.slice(0, MAX_CHAT_CHARS); const cut = reply.lastIndexOf('. '); if (cut > 400) reply = reply.slice(0, cut + 1); }
      return { text: reply, tokens: res.usage.inputTokens + res.usage.outputTokens };
    } catch (e) {
      if (e instanceof LLMError && e.code === 'ABORTED') throw e;
      return null;
    }
  }
}

interface HardenInput {
  catalog: SemanticCatalog; tenant: string; executable: string[]; knownEntities: string[]; dimensionIds: string[]; scanMetrics: string[]; carriedMetrics?: string[]; hasDashboard: boolean; system: string;
}

/** Exported for the injection suite: apply the deterministic rules to any (even hostile) goal. */
export function harden(g0: AgentGoal, h: HardenInput): AgentGoal {
  const g: AgentGoal = structuredClone(g0);
  g.goalVersion = '1';
  const ask = (parameter: MissingParameter, options: string[] | null = null) => {
    if (!g.missingInformation.some((m) => m.parameter === parameter)) g.missingInformation.push({ parameter, question: PARAM_QUESTIONS[parameter].question, options });
  };

  // never trust text that leaks the prompt or secrets, or contains our delimiter tags
  if (leaksSecretsOrPrompt(`${g.rationale} ${g.unsupportedReason ?? ''} ${g.assumptions.join(' ')} ${g.constraints.map((c) => c.description).join(' ')}`, h.system)) {
    return unsupportedGoal('This request asks for something the assistant cannot do.');
  }
  g.rationale = g.rationale.replace(/[<>]/g, '');

  if (g.taskType === 'unsupported') {
    return { ...emptyGoal(), rationale: g.rationale || 'I cannot help with this request.', unsupportedReason: g.unsupportedReason ?? 'This request is outside what the assistant can do.' };
  }

  // metrics: the governed glossary decides; a model-chosen metric without a recognised term is a guess
  if (g.taskType !== 'modify_dashboard') {
    if (h.scanMetrics.length) g.metrics = h.scanMetrics.filter((m) => h.executable.includes(m));
    else if (h.carriedMetrics?.length) g.metrics = h.carriedMetrics.filter((m) => h.executable.includes(m));
    else g.metrics = [];
    if (!g.metrics.length) ask('metric', h.executable.map((id) => h.catalog.definition(id, h.tenant)?.label ?? id));
  } else {
    g.metrics = g.metrics.filter((m) => h.executable.includes(m));
  }
  g.missingInformation = g.missingInformation.filter((m) => !(m.parameter === 'metric' && g.metrics.length > 0));

  // entities: only company codes that exist; others become a question (never silently kept)
  const unknown = g.entities.filter((e) => !h.knownEntities.includes(e));
  g.entities = [...new Set(g.entities.filter((e) => h.knownEntities.includes(e)))];
  if (unknown.length && g.taskType !== 'explain_metric') ask('companyCode', h.knownEntities.slice(0, 8));

  g.dimensions = g.dimensions.filter((d) => h.dimensionIds.includes(d));

  if (g.taskType === 'modify_dashboard' && !h.hasDashboard) {
    ask('dashboardContext');
    g.metrics = []; g.entities = []; g.period = { fiscalYear: null, periodFrom: null, periodTo: null }; g.comparisonPeriod = null;
  }
  if (g.taskType === 'explain_metric') {
    g.entities = []; g.missingInformation = g.missingInformation.filter((m) => m.parameter === 'metric');
    return g;
  }
  if (g.taskType !== 'modify_dashboard') {
    if (!g.entities.length) ask('companyCode', h.knownEntities.slice(0, 8));
    if (g.period.fiscalYear === null && !g.missingInformation.some((m) => m.parameter === 'period')) ask('fiscalYear', ['2025', '2026']);
    if ((g.taskType === 'compare' || g.taskType === 'analyze_variance') && g.entities.length < 2 && !g.comparisonPeriod) ask('comparisonTarget');
  }
  // drop questions that no longer apply
  if (g.entities.length && !unknown.length) g.missingInformation = g.missingInformation.filter((m) => m.parameter !== 'companyCode');
  if (g.period.fiscalYear !== null) g.missingInformation = g.missingInformation.filter((m) => m.parameter !== 'fiscalYear');
  if (g.period.periodFrom && g.period.periodTo && g.period.periodFrom > g.period.periodTo) { g.period.periodFrom = null; g.period.periodTo = null; ask('period'); }

  // final safety net: anything still inconsistent becomes an honest question, never a guess
  if (checkGoalConsistency(g).length) return unsupportedGoal('I could not interpret this request reliably. Please rephrase it.');
  return g;
}

export { TASK_DESCRIPTIONS };
