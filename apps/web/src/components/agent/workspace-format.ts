import type {
  AgentRunView,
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
      return run.completionQuality === 'DECLINED' ? 'idle' : 'verified';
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
