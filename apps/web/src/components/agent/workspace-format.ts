import type {
  AgentEvent,
  AgentRunView,
  ModelInfo,
  ProvenanceV2,
  VisibilityLevel,
} from '@sria/contracts';
import { TERMINAL_RUN_STATES } from '@sria/contracts';
import type { SystemHealthStatus } from '../../services/api-client';

export const HONEST_STATE_LABELS = {
  syntheticBanner:
    'Synthetic SAP Fixtures Active — figures are deterministic mock data for offline pilot evaluation, not live S/4HANA production postings.',
  mockModelBadge: 'Offline Deterministic / Mock Model',
  staleReopened:
    'Reopened from run history. Values reflect the snapshot captured when this run finished — verify freshness or start a fresh run before executive decisions.',
  completedFull: 'Completed — Numerically Verified',
  completedCaveats: 'Completed With Caveats',
  completedDeclined: 'Declined Outside Scope',
  completedConversation: 'Conversation',
  failed: 'Run Failed Safely',
  cancelled: 'Cancelled (Zero Unapproved Side Effects)',
  awaitingApproval: 'Paused — Bound Human Approval Required',
  awaitingUser: 'Paused — Clarification Needed',
  paused: 'Paused at Step Boundary',
} as const;

export type TaskFilterMode = 'all' | 'waiting' | 'active' | 'done';

export interface GroupedTasks {
  waiting: AgentRunView[];
  active: AgentRunView[];
  history: AgentRunView[];
}

export interface HonestBannerInfo {
  tone: 'positive' | 'warning' | 'negative' | 'info' | 'neutral';
  headline: string;
  detail: string;
  freshnessText: string | null;
  showSyntheticBanner: boolean;
  showStaleBanner: boolean;
}

export interface VirtualWindow {
  startIndex: number;
  endIndex: number;
  offsetTopPx: number;
  totalHeightPx: number;
}

export interface EvidenceSummary {
  provenances: ProvenanceV2[];
  metricVersions: Array<{ metricId: string; version: string }>;
  qualityFlags: Array<{ code: string; severity: string; message: string }>;
  groundingVerified: boolean;
  stepsCompleted: number;
  totalSteps: number;
}

const VIS_RANK: Record<VisibilityLevel, number> = {
  user: 1,
  details: 2,
  admin: 3,
};

export function allowedVisibilityLevels(maxAllowed: VisibilityLevel): VisibilityLevel[] {
  const levels: VisibilityLevel[] = ['user'];
  if (VIS_RANK[maxAllowed] >= 2) levels.push('details');
  if (VIS_RANK[maxAllowed] >= 3) levels.push('admin');
  return levels;
}

export function canSelectVisibility(
  requested: VisibilityLevel,
  maxAllowed: VisibilityLevel
): boolean {
  return VIS_RANK[requested] <= VIS_RANK[maxAllowed];
}

export function filterAndGroupRuns(
  runs: readonly AgentRunView[],
  query: string,
  filter: TaskFilterMode
): GroupedTasks {
  const q = query.trim().toLowerCase();
  const filtered = runs.filter((r) => {
    const isWaiting =
      r.state === 'AWAITING_APPROVAL' || r.state === 'AWAITING_USER' || r.state === 'PAUSED';
    const isDone = TERMINAL_RUN_STATES.has(r.state);
    const isActive = !isWaiting && !isDone;

    if (filter === 'waiting' && !isWaiting) return false;
    if (filter === 'active' && !isActive) return false;
    if (filter === 'done' && !isDone) return false;

    if (!q) return true;
    const text = [r.taskTitle ?? '', r.promptDigest ?? '', r.runId, r.state]
      .join(' ')
      .toLowerCase();
    return text.includes(q);
  });

  const waiting: AgentRunView[] = [];
  const active: AgentRunView[] = [];
  const history: AgentRunView[] = [];

  for (const r of filtered) {
    if (r.state === 'AWAITING_APPROVAL' || r.state === 'AWAITING_USER' || r.state === 'PAUSED') {
      waiting.push(r);
    } else if (!TERMINAL_RUN_STATES.has(r.state)) {
      active.push(r);
    } else {
      history.push(r);
    }
  }

  return { waiting, active, history };
}

export function getRunDisplayTitle(run: Pick<AgentRunView, 'taskTitle' | 'promptDigest' | 'runId'>): string {
  if (run.taskTitle && run.taskTitle.trim().length > 0) return run.taskTitle.trim();
  if (run.promptDigest && run.promptDigest.trim().length > 0) return run.promptDigest.trim();
  return `Task ${run.runId.slice(0, 8)}`;
}

export function deriveHonestRunBanner(
  run: AgentRunView,
  systemStatus: SystemHealthStatus | null,
  isReopened: boolean
): HonestBannerInfo {
  const evidence = extractEvidenceSummary(run);
  const firstProv = evidence.provenances[0];
  const isSynthetic =
    Boolean(firstProv?.isSynthetic) ||
    Boolean((run.dashboardSpec as any)?.dataProvenance?.isSynthetic) ||
    (systemStatus?.isSynthetic ?? true);

  const retrievedAt =
    firstProv?.retrievedAt ??
    (run.dashboardSpec as any)?.dataProvenance?.retrievedAt ??
    run.finishedAt ??
    run.startedAt;

  const freshnessText = retrievedAt
    ? `Snapshot ${new Date(retrievedAt).toLocaleString()} · Source: ${
        firstProv?.sourceSystem ??
        (run.dashboardSpec as any)?.dataProvenance?.sourceSystem ??
        (isSynthetic ? 'SAP_SYNTHETIC_FIXTURES' : 'S/4HANA')
      }`
    : null;

  let tone: HonestBannerInfo['tone'] = 'info';
  let headline = `Running (${run.state})`;
  let detail = 'Executing validated steps under server budgets and policy rules.';

  if (run.state === 'COMPLETED') {
    if (run.completionQuality === 'WITH_CAVEATS') {
      tone = 'warning';
      headline = HONEST_STATE_LABELS.completedCaveats;
      detail = 'Completed with data quality caveats or partial period warnings listed in Evidence.';
    } else if (run.completionQuality === 'CONVERSATION') {
      tone = 'info';
      headline = HONEST_STATE_LABELS.completedConversation;
      detail = 'A general reply. It uses no SAP data and contains no verified figures.';
    } else if (run.completionQuality === 'DECLINED') {
      tone = 'info';
      headline = HONEST_STATE_LABELS.completedDeclined;
      detail = 'Request declined safely without unverified financial calculation or schema bypass.';
    } else {
      tone = 'positive';
      headline = HONEST_STATE_LABELS.completedFull;
      detail = 'All outputs observed deterministically and numeric claims verified against tool digests.';
    }
  } else if (run.state === 'AWAITING_APPROVAL') {
    tone = 'warning';
    headline = HONEST_STATE_LABELS.awaitingApproval;
    detail = 'Execution halted prior to restricted action until an authorized reviewer approves or edits.';
  } else if (run.state === 'AWAITING_USER') {
    tone = 'warning';
    headline = HONEST_STATE_LABELS.awaitingUser;
    detail = 'Provide the missing parameter below so planning can resume cleanly.';
  } else if (run.state === 'PAUSED') {
    tone = 'warning';
    headline = HONEST_STATE_LABELS.paused;
    detail = run.pausedReason || 'Execution paused cleanly between steps.';
  } else if (run.state === 'FAILED') {
    tone = 'negative';
    headline = HONEST_STATE_LABELS.failed;
    detail = run.failureReason || 'A step failed without mutating downstream SAP records.';
  } else if (run.state === 'CANCELLED') {
    tone = 'neutral';
    headline = HONEST_STATE_LABELS.cancelled;
    detail = run.failureReason || 'Run cancelled cleanly prior to completion.';
  }

  return {
    tone,
    headline,
    detail,
    freshnessText,
    showSyntheticBanner: isSynthetic,
    showStaleBanner: isReopened && run.state === 'COMPLETED',
  };
}

export function extractEvidenceSummary(run: AgentRunView): EvidenceSummary {
  const provenances: ProvenanceV2[] = [];
  const artifacts = (run.artifacts ?? {}) as Record<string, any>;

  const pushProv = (p: unknown) => {
    if (p && typeof p === 'object' && 'sourceSystem' in p) {
      provenances.push(p as ProvenanceV2);
    }
  };

  pushProv(artifacts.provenance?.provenance);
  pushProv(artifacts.comparison?.provenance);
  pushProv(artifacts.variance?.provenance);
  pushProv(artifacts.trend?.provenance);
  pushProv(artifacts.breakdown?.provenance);
  pushProv(artifacts.report?.provenance);
  if (Array.isArray(artifacts.comparison?.provenances)) {
    for (const p of artifacts.comparison.provenances) pushProv(p);
  }

  const versionMap = new Map<string, string>();
  const flagMap = new Map<string, { code: string; severity: string; message: string }>();

  for (const p of provenances) {
    if (p.metricVersions && typeof p.metricVersions === 'object') {
      for (const [k, v] of Object.entries(p.metricVersions)) {
        versionMap.set(k, String(v));
      }
    }
    if (Array.isArray(p.qualityFlags)) {
      for (const f of p.qualityFlags) {
        flagMap.set(`${f.code}:${f.message}`, f);
      }
    }
  }

  const stepsCompleted = run.steps.filter((s) => s.status === 'COMPLETED').length;

  return {
    provenances,
    metricVersions: [...versionMap.entries()].map(([metricId, version]) => ({ metricId, version })),
    qualityFlags: [...flagMap.values()],
    groundingVerified: run.state === 'COMPLETED' && Boolean(run.finalAnswer),
    stepsCompleted,
    totalSteps: run.steps.length,
  };
}

export function computeVirtualWindow(
  totalItems: number,
  scrollTop: number,
  itemHeight: number,
  containerHeight: number,
  overscan = 6
): VirtualWindow {
  if (totalItems <= 0) {
    return { startIndex: 0, endIndex: 0, offsetTopPx: 0, totalHeightPx: 0 };
  }
  const safeHeight = Math.max(24, itemHeight);
  const visibleCount = Math.max(1, Math.ceil(containerHeight / safeHeight));
  const rawStart = Math.floor(Math.max(0, scrollTop) / safeHeight);
  const startIndex = Math.max(0, rawStart - overscan);
  const endIndex = Math.min(totalItems, rawStart + visibleCount + overscan);
  return {
    startIndex,
    endIndex,
    offsetTopPx: startIndex * safeHeight,
    totalHeightPx: totalItems * safeHeight,
  };
}

export type SriaBotMood = 'idle' | 'thinking' | 'acting' | 'awaiting' | 'verified' | 'error';

export function deriveBotMood(
  run?: Pick<AgentRunView, 'state' | 'completionQuality'> | null,
  isLoading = false
): SriaBotMood {
  if (!run) {
    return isLoading ? 'thinking' : 'idle';
  }
  switch (run.state) {
    case 'COMPLETED':
      return run.completionQuality === 'DECLINED' || run.completionQuality === 'CONVERSATION' ? 'idle' : 'verified';
    case 'FAILED':
    case 'CANCELLED':
      return 'error';
    case 'AWAITING_APPROVAL':
    case 'AWAITING_USER':
    case 'PAUSED':
      return 'awaiting';
    case 'ACTING':
    case 'OBSERVING':
    case 'RESPONDING':
      return 'acting';
    case 'CREATED':
    case 'UNDERSTANDING':
    case 'PLANNING':
    case 'REPLANNING':
      return 'thinking';
    default:
      return isLoading ? 'thinking' : 'idle';
  }
}

export function getBotMoodLabel(mood: SriaBotMood): string {
  switch (mood) {
    case 'thinking':
      return 'Reasoning & planning...';
    case 'acting':
      return 'Querying SAP CAP tools...';
    case 'awaiting':
      return 'Paused for your input';
    case 'verified':
      return 'Verified results ready';
    case 'error':
      return 'Stopped safely';
    default:
      return 'Online · Ready to assist';
  }
}

// ---------------------------------------------------------------------------
// G2-16 Live Agent Brain: model badge, run cost, safe-mode banner, step "why".
//
// Everything here is a pure view-model over fields the BACKEND computed
// (AgentRunView.modelInfo, AgentEvent.rationale). The client never calculates a
// cost or decides a mode; it only words them. All strings are returned as plain
// text and are rendered as React text nodes (never as HTML).
// ---------------------------------------------------------------------------

export type ModelBadgeMode = ModelInfo['mode'] | 'unknown';

export interface ModelBadgeView {
  mode: ModelBadgeMode;
  /** Short uppercase badge text. Never colour-only: the word itself carries the meaning. */
  label: 'MOCK' | 'REPLAY' | 'LIVE' | 'MODEL NOT RECORDED';
  /** One plain sentence under the badge saying what this mode means for the user. */
  description: string;
  /** Screen-reader label for the whole badge group. */
  ariaLabel: string;
  provider: string | null;
  goalModel: string | null;
  plannerModel: string | null;
  /** Cost wording, always carries "est." or a no-price statement; null when no model info. */
  costText: string | null;
  tokensText: string | null;
  safeMode: boolean;
}

const BADGE_COPY: Record<ModelBadgeMode, { label: ModelBadgeView['label']; description: string }> = {
  mock: {
    label: 'MOCK',
    description: 'Offline mock model. No real AI model was called and nothing was billed.',
  },
  replay: {
    label: 'REPLAY',
    description: 'Replayed from a recording. No real AI model was called and nothing was billed.',
  },
  live: {
    label: 'LIVE',
    description: 'A real AI model was called for this run. Numbers still come only from verified tools.',
  },
  unknown: {
    label: 'MODEL NOT RECORDED',
    description: 'This run has no model record (it may pre-date model tracking). Do not assume it used a live model.',
  },
};

/** Strip control, zero-width and bidi-override characters; collapse whitespace; cap length. Plain text out. */
export function cleanDisplayText(input: unknown, maxLength = 300): string {
  if (typeof input !== 'string') return '';
  const cleaned = input
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const chars = Array.from(cleaned);
  return chars.length > maxLength ? `${chars.slice(0, Math.max(0, maxLength - 1)).join('')}\u2026` : cleaned;
}

export function formatTokenCount(tokens: unknown): string {
  if (typeof tokens !== 'number' || !Number.isFinite(tokens) || tokens < 0) return 'unavailable';
  const n = Math.round(tokens);
  return `${n.toLocaleString('en-US')} ${n === 1 ? 'token' : 'tokens'}`;
}

/**
 * Honest run-cost wording. The figure is an ESTIMATE from the backend usage meter
 * (tokens x configured price). A zero on a live run means no price is configured
 * (or nothing was billed) so it is never presented as a real "$0.00 spent".
 */
export function formatRunCost(
  costUsd: unknown,
  mode: ModelBadgeMode,
  tokens: unknown = undefined
): string {
  if (typeof costUsd !== 'number' || !Number.isFinite(costUsd) || costUsd < 0) {
    return 'cost unavailable';
  }
  if (costUsd === 0) {
    if (mode === 'mock' || mode === 'replay') return '$0.00 (no billed model call)';
    const usedTokens = typeof tokens === 'number' && tokens > 0;
    return usedTokens ? 'no price configured (cost not estimated)' : '$0.00 est.';
  }
  if (costUsd < 0.0001) return '<$0.0001 est.';
  if (costUsd < 0.1) return `$${costUsd.toFixed(4)} est.`;
  return `$${costUsd.toFixed(2)} est.`;
}

export function deriveModelBadge(run: Pick<AgentRunView, 'modelInfo'> | null | undefined): ModelBadgeView {
  const info = run?.modelInfo;
  if (!info) {
    const copy = BADGE_COPY.unknown;
    return {
      mode: 'unknown',
      label: copy.label,
      description: copy.description,
      ariaLabel: 'Model: not recorded for this run',
      provider: null,
      goalModel: null,
      plannerModel: null,
      costText: null,
      tokensText: null,
      safeMode: false,
    };
  }
  const copy = BADGE_COPY[info.mode] ?? BADGE_COPY.unknown;
  const mode: ModelBadgeMode = BADGE_COPY[info.mode] ? info.mode : 'unknown';
  const provider = cleanDisplayText(info.provider, 64) || null;
  const goalModel = cleanDisplayText(info.goalModel, 100) || null;
  const plannerModel = cleanDisplayText(info.plannerModel, 100) || null;
  const costText = formatRunCost(info.costUsd, mode, info.tokens);
  const tokensText = formatTokenCount(info.tokens);
  const modelPart = [goalModel && `goal model ${goalModel}`, plannerModel && `planner model ${plannerModel}`]
    .filter(Boolean)
    .join(', ');
  return {
    mode,
    label: copy.label,
    description: copy.description,
    ariaLabel: [
      `${copy.label} run`,
      provider ? `provider ${provider}` : null,
      modelPart || null,
      `cost ${costText}`,
      tokensText,
    ]
      .filter(Boolean)
      .join(', '),
    provider,
    goalModel,
    plannerModel,
    costText,
    tokensText,
    safeMode: Boolean(info.safeMode),
  };
}

export interface SafeModeBannerView {
  /** Full plain-language message, ready to render as text. */
  message: string;
  reason: string | null;
}

function planCreatedDigest(events: readonly AgentEvent[] | undefined): Record<string, unknown> | null {
  if (!events) return null;
  for (let i = events.length - 1; i >= 0; i--) {
    const ev = events[i]!;
    if (ev.type === 'plan.created' && ev.outputDigest) return ev.outputDigest;
  }
  return null;
}

/**
 * Banner shown when the planner fell back to the rule-based template planner.
 * Source of truth is modelInfo.safeMode; the plan.created event digest is used
 * only while modelInfo has not arrived yet (older/streaming view).
 */
export function deriveSafeModeBanner(
  run: Pick<AgentRunView, 'modelInfo'> | null | undefined,
  events?: readonly AgentEvent[]
): SafeModeBannerView | null {
  let active = false;
  let rawReason: unknown;
  if (run?.modelInfo) {
    active = run.modelInfo.safeMode === true;
    rawReason = run.modelInfo.safeModeReason;
  } else {
    const digest = planCreatedDigest(events);
    if (digest && digest['safeMode'] === true) {
      active = true;
      rawReason = digest['fallbackReason'];
    }
  }
  if (!active) return null;
  const reason = cleanDisplayText(rawReason, 300) || null;
  return {
    reason,
    message: `The model was unavailable${reason ? ` (${reason.replace(/[.\s]+$/, '')})` : ''}. A standard, rule-based plan was used instead.`,
  };
}

/** Defensive display cleanup for the redacted 'why'. Plain text only; empty string means "show nothing". */
export function cleanRationale(input: unknown): string {
  return cleanDisplayText(input, 200);
}

/**
 * Merge every place the backend may carry a step 'why' into stepId -> text.
 * Precedence (later wins): stored plan -> plan.created digest -> per-step events.
 * Display only; nothing here feeds a decision.
 */
export function collectStepRationales(
  run: Pick<AgentRunView, 'plan'> | null | undefined,
  events: readonly AgentEvent[] | undefined
): Map<string, string> {
  const out = new Map<string, string>();
  const put = (stepId: unknown, text: unknown) => {
    if (typeof stepId !== 'string' || stepId.length === 0) return;
    const cleaned = cleanRationale(text);
    if (cleaned) out.set(stepId, cleaned);
  };

  const steps = (run?.plan as { steps?: unknown } | null | undefined)?.steps;
  if (Array.isArray(steps)) {
    for (const s of steps) {
      if (s && typeof s === 'object') put((s as any).stepId, (s as any).rationale);
    }
  }

  for (const ev of events ?? []) {
    if (ev.type === 'plan.created' && ev.outputDigest) {
      const map = ev.outputDigest['stepRationales'];
      if (map && typeof map === 'object' && !Array.isArray(map)) {
        for (const [k, v] of Object.entries(map as Record<string, unknown>)) put(k, v);
      }
    }
  }
  for (const ev of events ?? []) {
    if (ev.stepId) put(ev.stepId, ev.rationale);
  }
  return out;
}

export interface FailureNoticeView {
  title: string;
  reason: string;
  code: string | null;
  /** Extra sentence for usage/cost-limit stops so the user knows nothing ran past the limit. */
  hint: string | null;
}

const COST_LIMIT_PATTERN = /\b(cost|spend|spending)\b.*\b(cap|limit|budget|exceed)/i;

/** Readable failure notice. The reason text is the backend's; we only add framing. */
export function deriveFailureNotice(
  run: Pick<AgentRunView, 'state' | 'failureCode' | 'failureReason'> | null | undefined
): FailureNoticeView | null {
  if (!run || (run.state !== 'FAILED' && run.state !== 'CANCELLED')) return null;
  const reason = cleanDisplayText(run.failureReason, 500);
  if (!reason) return null;
  const code = run.failureCode ?? null;
  const isLimit = (code !== null && code.startsWith('BUDGET_')) || COST_LIMIT_PATTERN.test(reason);
  return {
    title: code ? `Failure Code: ${code}` : 'Run Terminated',
    reason,
    code,
    hint: isLimit
      ? 'A usage or cost limit was reached, so the run was stopped before exceeding it. Results shown so far remain verified.'
      : null,
  };
}
