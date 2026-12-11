/**
 * Frontend API Client
 * Connects the React UI to authenticated SAP CAP endpoints.
 *
 * Local synthetic fallback (bundled fixtures, in-browser calculation, localStorage
 * dashboards) is available ONLY in explicit demo mode:
 *   import.meta.env.VITE_DEMO_MODE === 'true' && !import.meta.env.PROD
 * (or ApiClient.setDemoMode(true), used by unit tests). Otherwise backend failures
 * surface as typed errors (ApiUnavailableError / ApiAuthError) - never fake data.
 */

import {
  AdminQualitySnapshotSchema,
  AgentEventSchema,
  AgentGoalSchema,
  AgentRunViewSchema,
  ApprovalRequestViewSchema,
  AuditCompletenessReportSchema,
  BASELINE_METRIC_CATALOG,
  BiLinkSchema,
  DataSourceInfoSchema,
  EmbedTokenResponseSchema,
  ConversationViewSchema,
  FeedbackEventViewSchema,
  MemorySnapshotSchema,
  MetricCatalogEntrySchema,
  PREFERENCE_KEYS,
  PREFERENCE_WHITELIST_META,
  ProvenanceV2Schema,
  SYNTHETIC_FINANCE_RECORDS,
  UserPreferenceViewSchema,
  ViewerContextSchema,
} from '@sria/contracts';
import type { CapabilitiesSnapshot, DocumentRow, ScheduleRow } from '../pages/admin/capabilities-helpers';
import type {
  BiLink,
  DataSourceInfo,
  EmbedTokenResponse,
  AdminQualitySnapshot,
  AgentEvent,
  AgentGoal,
  AgentRunView,
  ApprovalRequestView,
  AuditCompletenessReport,
  ConversationView,
  FeedbackEventView,
  MemorySnapshot,
  PlatformType,
  PlanEditPatch,
  PreferenceKey,
  RunApprovalStatus,
  RunBudget,
  RunState,
  SubmitFeedbackInput,
  UserPreferenceView,
  ViewerContext,
  VisibilityLevel,
  MetricCatalogEntry,
  MetricVersion,
  DashboardRequest,
  ClarificationQuestion,
  MetricResult,
  DashboardSpec,
  MetricId,
  FinanceRecord,
  ProvenanceMetadata,
  ProvenanceV2,
  QualityFlag,
} from '@sria/contracts';

export type EnvironmentTier = 'mock' | 'local' | 'pilot' | 'production' | 'unknown';

/** Backend rejected the credentials / permissions (HTTP 401 or 403). Never triggers fallback. */
export class ApiAuthError extends Error {
  readonly status: number;
  constructor(status: number, message?: string) {
    super(message || (status === 401 ? 'Authentication required (HTTP 401).' : 'Access denied (HTTP 403).'));
    this.name = 'ApiAuthError';
    this.status = status;
  }
}

/** Backend unreachable or returned a non-auth failure while demo mode is off. */
export class ApiUnavailableError extends Error {
  readonly status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = 'ApiUnavailableError';
    this.status = status;
  }
}

export type AiMode = 'mock' | 'replay' | 'live';

export interface AiEngineStatus {
  provider: string;
  mode: AiMode | 'unknown';
  model: string | null;
  approved: boolean;
}

export const UNKNOWN_AI_ENGINE: AiEngineStatus = { provider: 'unknown', mode: 'unknown', model: null, approved: false };

/** Read components.aiEngine from a /health body; anything malformed degrades to unknown. */
export function parseAiEngine(raw: unknown): AiEngineStatus {
  const r = raw as Record<string, unknown> | null | undefined;
  if (!r || typeof r !== 'object') return { ...UNKNOWN_AI_ENGINE };
  const mode = r.mode === 'mock' || r.mode === 'replay' || r.mode === 'live' ? r.mode : 'unknown';
  return {
    provider: typeof r.provider === 'string' && r.provider ? r.provider : 'unknown',
    mode,
    model: typeof r.model === 'string' && r.model ? r.model : null,
    approved: r.approved === true,
  };
}

/** Parse the `agentGoalJson` string from UnderstandRequest. Invalid -> undefined + console.warn, never throws. */
export function parseAgentGoal(raw: unknown): AgentGoal | undefined {
  if (raw === null || raw === undefined || raw === '') return undefined;
  try {
    const parsed = AgentGoalSchema.safeParse(typeof raw === 'string' ? JSON.parse(raw) : raw);
    if (parsed.success) return parsed.data;
    console.warn('[ApiClient] agentGoalJson is invalid; the understanding card is hidden.', parsed.error.issues[0]);
  } catch (err) {
    console.warn('[ApiClient] agentGoalJson is not valid JSON; the understanding card is hidden.', err);
  }
  return undefined;
}

const KNOWN_MISSING = ['companyCode', 'fiscalYear', 'period', 'metric', 'comparisonTarget', 'dashboardContext'] as const;

/** Best-effort AgentGoal from the local (demo-mode) legacy understanding result. */
export function buildDemoAgentGoal(prompt: string, res: UnderstandResponse): AgentGoal | undefined {
  const emptyPeriod = { fiscalYear: null, periodFrom: null, periodTo: null };
  const base = {
    goalVersion: '1' as const,
    comparisonPeriod: null,
    dimensions: [] as string[],
    constraints: [] as { kind: 'filter'; description: string }[],
  };
  let goal: AgentGoal;
  if (res.status === 'REJECTED') {
    goal = {
      ...base,
      taskType: 'unsupported',
      entities: [],
      period: emptyPeriod,
      metrics: [],
      assumptions: [],
      missingInformation: [],
      rationale: 'I could not turn this request into a supported finance task.',
      unsupportedReason: (res.rejectionReason || 'Request could not be understood.').slice(0, 300),
    };
  } else if (res.status === 'CLARIFICATION_REQUIRED') {
    goal = {
      ...base,
      taskType: 'create_dashboard',
      entities: [],
      period: emptyPeriod,
      metrics: [],
      assumptions: [],
      missingInformation: (res.clarifications ?? []).map((q) => ({
        parameter: (KNOWN_MISSING as readonly string[]).includes(q.parameterName)
          ? (q.parameterName as (typeof KNOWN_MISSING)[number])
          : 'dashboardContext',
        question: (q.prompt || 'More information is needed.').slice(0, 300),
        options: q.options ? q.options.map((o) => String(o).slice(0, 60)).slice(0, 8) : null,
      })),
      rationale: 'I need a little more information before I can build this.',
      unsupportedReason: null,
    };
  } else if (res.resolvedRequest) {
    const f = res.resolvedRequest.filters ?? {};
    const lower = prompt.toLowerCase();
    const assumptions: string[] = [];
    if (!/\b20\d\d\b/.test(prompt)) assumptions.push(`Fiscal year ${f.fiscalYear ?? 2026} (not stated)`);
    const code = f.companyCode ? String(f.companyCode) : '1000';
    goal = {
      ...base,
      taskType: lower.includes('compare') || lower.includes('comparison') ? 'compare' : 'create_dashboard',
      entities: /^[A-Za-z0-9_]{1,10}$/.test(code) ? [code] : [],
      period: {
        fiscalYear: typeof f.fiscalYear === 'number' ? f.fiscalYear : null,
        periodFrom: f.periodFrom ?? null,
        periodTo: f.periodTo ?? null,
      },
      metrics: res.resolvedRequest.metricIds.map(String),
      assumptions,
      missingInformation: [],
      rationale: `I will build a finance view of ${res.resolvedRequest.metricIds.length} metric(s) for company ${code}.`,
      unsupportedReason: null,
    };
  } else {
    return undefined;
  }
  const check = AgentGoalSchema.safeParse(goal);
  return check.success ? check.data : undefined;
}

export interface UnderstandResponse {
  status: 'RESOLVED' | 'CLARIFICATION_REQUIRED' | 'REJECTED';
  /** Validated structured meaning of the request (G2-04); absent for older backends. */
  agentGoal?: AgentGoal;
  aiMode?: AiMode;
  modelId?: string;
  resolvedRequest?: DashboardRequest;
  clarifications?: ClarificationQuestion[];
  rejectionReason?: string;
  supportedMetrics?: string[];
}

export interface ExecutionResponse {
  status: 'SUCCESS' | 'FAILED';
  planJson?: string;
  resultsJson?: string;
  traceJson?: string;
  error?: string;
}

/** Narrow a backend value to a platform type. (Kept local on purpose: this file has no local imports so it loads under the plain Node test runner. Same rule as provider-label.ts.) */
const PLATFORM_TYPE_VALUES: readonly string[] = ['mock', 's4hana', 'fabric', 'datasphere'];
const toPlatformType = (v: unknown): PlatformType | undefined => (typeof v === 'string' && PLATFORM_TYPE_VALUES.includes(v) ? (v as PlatformType) : undefined);

export interface SystemHealthStatus {
  backendReachable: boolean;
  service: string;
  providerMode: PlatformType;
  isSynthetic: boolean;
  statusMessage: string;
  aiProvider: string;
  databaseDialect: string;
  environmentTier: EnvironmentTier;
  aiEngine?: AiEngineStatus;
}

export interface ApprovedMetricSummary {
  metricId: string;
  label: string;
  category: string;
  formulaOrAggregation: string;
  supportedDimensions: string;
  enabled: boolean;
  approvalStatus: string;
}

export interface PeriodSeriesPoint {
  period: string;
  label: string;
  total_revenue: number;
  total_expenses: number;
  net_profit: number;
  profit_margin: number;
  isZeroDenominator: boolean;
  currency: string;
}

export interface BusinessUnitSlice {
  businessUnit: string;
  label: string;
  total_revenue: number;
  total_expenses: number;
  net_profit: number;
  currency: string;
}

export interface CompanyComparisonPoint {
  companyCode: string;
  label: string;
  results: MetricResult[];
}

const getBaseUrl = () => (typeof window !== 'undefined' ? '' : 'http://127.0.0.1:4004');
const isNodeTest = () => typeof process !== 'undefined' && process.env?.NODE_ENV === 'test';

// Demo mode: explicit opt-in, never in production builds. `import.meta.env` only exists under
// Vite, so access is guarded for plain `node --test`.
let demoOverride: boolean | null = null;
const viteEnv = (): Record<string, unknown> => (import.meta as any).env ?? {};
const isDemoMode = (): boolean => {
  if (demoOverride !== null) return demoOverride;
  const env = viteEnv();
  return env.VITE_DEMO_MODE === 'true' && !env.PROD;
};
/** In unit tests with demo mode on, skip the network entirely (deterministic, fast). */
const localOnly = () => isDemoMode() && isNodeTest();

/**
 * Decide what to do with a failed backend call. 401/403 and non-demo failures throw;
 * returning normally means "fall back to local demo data".
 */
function failOrFallback(err: unknown, what: string): void {
  if (err instanceof ApiAuthError) throw err;
  if (!isDemoMode()) {
    if (err instanceof ApiUnavailableError) throw err;
    throw new ApiUnavailableError(
      `${what}: backend unreachable (${err instanceof Error ? err.message : String(err)}).`
    );
  }
  console.warn(`[ApiClient] ${what} failed, demo-mode local fallback in use:`, err);
}

/** Throws ApiAuthError for 401/403 and ApiUnavailableError for any other non-OK status. */
function assertOk(res: Response, what: string): void {
  if (res.status === 401 || res.status === 403) throw new ApiAuthError(res.status);
  if (!res.ok) throw new ApiUnavailableError(`${what} failed with HTTP ${res.status}.`, res.status);
}

function normalizeTier(v: unknown): EnvironmentTier {
  return v === 'mock' || v === 'local' || v === 'pilot' || v === 'production' ? v : 'unknown';
}

const BUSINESS_UNIT_LABELS: Record<string, string> = {
  BU_COMMERCIAL: 'Commercial',
  BU_OPERATIONS: 'Operations',
  BU_ADMIN: 'Administration',
  BU_MARKETING: 'Marketing',
  BU_SHARED_SERVICES: 'Shared Services',
};

function computeFromRecords(
  records: FinanceRecord[],
  metricIds: MetricId[],
  provenance: ProvenanceMetadata
): MetricResult[] {
  let revenue = 0;
  let expenses = 0;
  const currency = records[0]?.currency || 'USD';

  for (const r of records) {
    if (r.accountType === 'REVENUE') {
      revenue += r.debitCredit === 'C' ? r.amount : -r.amount;
    } else if (r.accountType === 'EXPENSE') {
      expenses += r.debitCredit === 'D' ? r.amount : -r.amount;
    }
  }

  revenue = Math.round(revenue * 100) / 100;
  expenses = Math.round(expenses * 100) / 100;
  const netProfit = Math.round((revenue - expenses) * 100) / 100;
  const isZeroDenom = revenue === 0;
  const margin = isZeroDenom ? 0 : Math.round(((netProfit / revenue) * 100) * 100) / 100;

  const fmt = (val: number) =>
    new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(val);

  const all: MetricResult[] = [
    {
      metricId: 'total_revenue',
      label: 'Total Revenue',
      value: revenue,
      formattedValue: fmt(revenue),
      currency,
      provenance,
    },
    {
      metricId: 'total_expenses',
      label: 'Total Expenses',
      value: expenses,
      formattedValue: fmt(expenses),
      currency,
      provenance,
    },
    {
      metricId: 'net_profit',
      label: 'Net Profit',
      value: netProfit,
      formattedValue: fmt(netProfit),
      currency,
      provenance,
    },
    {
      metricId: 'profit_margin',
      label: 'Profit Margin',
      value: margin,
      formattedValue: `${margin.toFixed(2)}%`,
      currency: 'PCT',
      isZeroDenominator: isZeroDenom,
      provenance,
    },
  ];

  return all.filter((m) => metricIds.includes(m.metricId));
}

/**
 * Demo-mode-only semantic catalog built from the contract baseline. Nothing is approved
 * (activeVersion null, latest version PENDING_REVIEW); `executable` is true because the mock
 * tier allows pending metrics to run. Never used when demo mode is off.
 */
const DEMO_FORMULAS: Record<
  MetricId,
  Pick<MetricVersion, 'kind' | 'accountType' | 'signRule' | 'expression' | 'unit' | 'dependsOn'>
> = {
  total_revenue: { kind: 'BASE', accountType: 'REVENUE', signRule: 'CREDIT_POSITIVE', expression: null, unit: 'CURRENCY', dependsOn: [] },
  total_expenses: { kind: 'BASE', accountType: 'EXPENSE', signRule: 'DEBIT_POSITIVE', expression: null, unit: 'CURRENCY', dependsOn: [] },
  net_profit: {
    kind: 'DERIVED',
    accountType: null,
    signRule: null,
    expression: 'total_revenue - total_expenses',
    unit: 'CURRENCY',
    dependsOn: ['total_revenue', 'total_expenses'],
  },
  profit_margin: {
    kind: 'DERIVED',
    accountType: null,
    signRule: null,
    expression: '(net_profit / total_revenue) * 100',
    unit: 'PERCENT',
    dependsOn: ['net_profit', 'total_revenue'],
  },
};

export function buildDemoMetricCatalog(): MetricCatalogEntry[] {
  return Object.values(BASELINE_METRIC_CATALOG).map((m) => {
    const formula = DEMO_FORMULAS[m.id];
    const map = m.sapFieldMapping;
    return {
      metricId: m.id,
      label: m.label,
      category: m.category,
      description: m.description,
      owner: m.owner,
      tenantId: null,
      activeVersion: null,
      latestVersion: {
        id: `${m.id}@v1`,
        metricId: m.id,
        version: 1,
        status: 'PENDING_REVIEW',
        ...formula,
        decimals: 2,
        effectiveFrom: '2026-01-01',
        proposedBy: 'baseline-catalog',
        approvedBy: null,
        approvedAt: null,
      },
      executable: true,
      aliases: [],
      lineage: map
        ? [
            {
              metricId: m.id,
              sourceSystem: formula.kind === 'BASE' ? 'SAP S/4HANA (candidate)' : 'Derived (calculation engine)',
              entitySet: map.suggestedEntitySet,
              field: map.suggestedAmountField,
              mappingStatus: m.sourceMappingStatus,
              evidence: map.mappingEvidence,
            },
          ]
        : [],
    };
  });
}

// ─── Provenance v2 (G2-02) ─────────────────────────────────────────────────────

/** Outcome of ExecutePlan (or the demo-mode local engine). */
export interface ExecutionOutcome {
  results: MetricResult[];
  sourceType: PlatformType;
  isSynthetic: boolean;
  /** Provenance v2 of the first tool result; absent for older backends (v1 only). */
  provenanceV2?: ProvenanceV2;
}

/** Placeholder query hash for browser demo results (no server-side query was made). */
export const DEMO_QUERY_HASH = '0'.repeat(64);

interface RawToolMetric {
  metricId: string;
  metricVersion?: unknown;
  dataState?: unknown;
}

/**
 * Fold per-metric `metricVersion` / `dataState` from a tool result into its provenance v2:
 * versions go into `metricVersions`; a MISSING_DATA / ZERO_VALUE state without a matching
 * metric-scoped flag becomes one, so widgets can read a metric's state from provenance alone
 * (MetricResult is a strict contract without a dataState field).
 */
export function mergeMetricStatesIntoV2(v2: ProvenanceV2, metrics: readonly RawToolMetric[]): ProvenanceV2 {
  const metricVersions = { ...v2.metricVersions };
  const qualityFlags: QualityFlag[] = [...v2.qualityFlags];
  for (const m of metrics) {
    if (!m || typeof m.metricId !== 'string') continue;
    if (typeof m.metricVersion === 'string' && m.metricVersion) metricVersions[m.metricId] = m.metricVersion;
    if (m.dataState === 'MISSING_DATA' || m.dataState === 'ZERO_VALUE') {
      const code = m.dataState;
      if (!qualityFlags.some((f) => f.code === code && f.metricId === m.metricId)) {
        qualityFlags.push({
          code,
          severity: code === 'MISSING_DATA' ? 'warning' : 'info',
          message:
            code === 'MISSING_DATA'
              ? `No source records for ${m.metricId} in the requested scope.`
              : `Source records exist but ${m.metricId} is exactly zero.`,
          metricId: m.metricId,
        });
      }
    }
  }
  return { ...v2, metricVersions, qualityFlags };
}

/**
 * Parse ExecutePlan `resultsJson` (array of tool results). Uses the first tool result; its
 * optional `provenance` (v2) is validated and attached to the outcome and to every metric's
 * provenance. Invalid or missing v2 degrades to v1 provenance, never an error.
 */
export function parseExecutePlanResults(resultsJson: string, request: DashboardRequest): ExecutionOutcome {
  const rawResults = JSON.parse(resultsJson);
  const firstBatch = Array.isArray(rawResults) ? rawResults[0] : undefined;
  const sourceType: PlatformType = toPlatformType(firstBatch?.sourceType) ?? 'mock';
  const isSynthetic: boolean = firstBatch?.isSynthetic ?? true;
  const rawMetrics: any[] = Array.isArray(firstBatch?.metrics) ? firstBatch.metrics : [];

  let provenanceV2: ProvenanceV2 | undefined;
  if (firstBatch?.provenance !== undefined && firstBatch?.provenance !== null) {
    const parsed = ProvenanceV2Schema.safeParse(firstBatch.provenance);
    if (parsed.success) {
      provenanceV2 = mergeMetricStatesIntoV2(parsed.data, rawMetrics);
    } else {
      console.warn('[ApiClient] ExecutePlan provenance v2 is invalid; showing v1 provenance only.', parsed.error.issues[0]);
    }
  }

  const provenance: ProvenanceMetadata = {
    sourceType,
    sourceSystem: isSynthetic ? 'SAP_SYNTHETIC_OFFLINE_FIXTURE' : 'SAP_S4HANA_LIVE',
    retrievedAt: firstBatch?.calculatedAt || provenanceV2?.retrievedAt || new Date().toISOString(),
    calculationVersion: '1.0.0',
    isSynthetic,
    appliedFilters: request.filters as Record<string, unknown>,
  };

  const results: MetricResult[] = rawMetrics.map((m: any) => {
    const base: ProvenanceMetadata = m.provenance || provenance;
    return {
      metricId: m.metricId as MetricId,
      label: m.label,
      value: Number(m.value),
      formattedValue: m.formattedValue,
      currency: m.currency,
      isZeroDenominator: m.isZeroDenominator,
      provenance: provenanceV2 ? { ...base, v2: provenanceV2 } : base,
    };
  });

  return { results, sourceType, isSynthetic, ...(provenanceV2 ? { provenanceV2 } : {}) };
}

/** Dashboard-level provenance for a spec built from an execution outcome (carries v2 when present). */
export function buildSpecDataProvenance(
  exec: Pick<ExecutionOutcome, 'sourceType' | 'isSynthetic' | 'provenanceV2'>,
  appliedFilters?: Record<string, unknown>
): ProvenanceMetadata {
  return {
    sourceType: exec.sourceType,
    sourceSystem: exec.isSynthetic ? 'SAP_SYNTHETIC_OFFLINE_FIXTURE' : 'SAP_S4HANA_LIVE',
    retrievedAt: exec.provenanceV2?.retrievedAt ?? new Date().toISOString(),
    calculationVersion: '1.0.0',
    isSynthetic: exec.isSynthetic,
    ...(appliedFilters ? { appliedFilters } : {}),
    ...(exec.provenanceV2 ? { v2: exec.provenanceV2 } : {}),
  };
}

/** Provenance v2 for results computed in the browser in demo mode. */
export function buildDemoProvenanceV2(
  metricIds: readonly string[],
  opts: { recordCount?: number; retrievedAt?: string; extraFlags?: QualityFlag[] } = {}
): ProvenanceV2 {
  return {
    provenanceVersion: '2',
    sourceType: 'mock',
    sourceSystem: 'BROWSER_DEMO',
    apiName: 'local-demo',
    apiVersion: '0',
    queryHash: DEMO_QUERY_HASH,
    retrievedAt: opts.retrievedAt ?? new Date().toISOString(),
    freshness: { ttlSeconds: 0, ageSeconds: 0, stale: false },
    recordCount: opts.recordCount ?? 0,
    qualityFlags: [
      { code: 'SYNTHETIC_DATA', severity: 'info', message: 'Demo mode: synthetic data computed in the browser' },
      ...(opts.extraFlags ?? []),
    ],
    metricVersions: Object.fromEntries(metricIds.map((id) => [id, `${id}@demo`])),
    environmentTier: 'mock',
    isSynthetic: true,
    dataVersion: 'actual',
    truncated: false,
    reusedFromRunCache: false,
  };
}

export class ApiClient {
  /** Enable/disable demo mode (null = revert to the VITE_DEMO_MODE build flag). */
  static setDemoMode(value: boolean | null): void {
    demoOverride = value;
  }

  static isDemoMode(): boolean {
    return isDemoMode();
  }

  /**
   * Health-check
   */
  static async checkHealth(): Promise<boolean> {
    try {
      const res = await fetch(`${getBaseUrl()}/health`, { signal: AbortSignal.timeout(1500) });
      return res.ok;
    } catch {
      return false;
    }
  }

  /**
   * Rich system health and data provider status
   */
  static async getSystemStatus(): Promise<SystemHealthStatus> {
    if (localOnly()) {
      return {
        backendReachable: false,
        service: 'offline-test',
        providerMode: 'mock',
        isSynthetic: true,
        statusMessage: 'Test runtime - synthetic fixtures active.',
        aiProvider: 'mock',
        databaseDialect: 'sqlite',
        environmentTier: 'unknown',
        aiEngine: { ...UNKNOWN_AI_ENGINE },
      };
    }

    try {
      const [healthRes, providerRes] = await Promise.allSettled([
        fetch(`${getBaseUrl()}/health`, { signal: AbortSignal.timeout(1500) }),
        fetch(`${getBaseUrl()}/api/finance/GetProviderStatus()`, {
          signal: AbortSignal.timeout(1500),
        }),
      ]);

      const healthOk = healthRes.status === 'fulfilled' && healthRes.value.ok;
      const healthData = healthOk ? await healthRes.value.json() : null;
      const providerOk = providerRes.status === 'fulfilled' && providerRes.value.ok;
      const providerData = providerOk ? await providerRes.value.json() : null;

      return {
        backendReachable: healthOk,
        service: healthData?.service || 'sria-cap-backend',
        // the tenant's own source wins over the deployment default; anything unrecognised is shown as mock, never as a live platform
        providerMode:
          toPlatformType(providerData?.providerType) ?? toPlatformType(healthData?.components?.dataProvider?.mode) ?? 'mock',
        isSynthetic: providerData?.isSynthetic ?? true,
        statusMessage:
          providerData?.statusMessage ||
          (healthOk
            ? 'Connected to SAP CAP runtime.'
            : isDemoMode()
            ? 'CAP backend offline - demo mode, local synthetic data.'
            : 'CAP backend unreachable.'),
        aiProvider: healthData?.components?.aiEngine?.provider || 'mock',
        databaseDialect: healthData?.components?.database?.dialect || 'sqlite',
        environmentTier: normalizeTier(healthData?.environmentTier),
        aiEngine: parseAiEngine(healthData?.components?.aiEngine),
      };
    } catch {
      return {
        backendReachable: false,
        service: isDemoMode() ? 'offline-fallback' : 'unreachable',
        providerMode: 'mock',
        isSynthetic: true,
        statusMessage: isDemoMode()
          ? 'CAP backend unreachable - demo mode, local synthetic data.'
          : 'CAP backend unreachable.',
        aiProvider: 'mock',
        databaseDialect: isDemoMode() ? 'localStorage' : 'unknown',
        environmentTier: 'unknown',
        aiEngine: { ...UNKNOWN_AI_ENGINE },
      };
    }
  }

  /**
   * Approved Metric Catalog from CAP MetricCatalogService
   */
  static async getApprovedMetrics(): Promise<ApprovedMetricSummary[]> {
    if (!localOnly()) {
      try {
        const res = await fetch(`${getBaseUrl()}/api/v1/metrics/getApprovedMetrics()`, {
          signal: AbortSignal.timeout(3000),
        });
        assertOk(res, 'Approved metric catalog');
        const data = await res.json();
        const list = data.value || data;
        if (Array.isArray(list) && list.length > 0) return list;
        throw new ApiUnavailableError('Approved metric catalog returned no entries.');
      } catch (err) {
        failOrFallback(err, 'Approved metric catalog');
      }
    }

    return Object.values(BASELINE_METRIC_CATALOG).map((m) => ({
      metricId: m.id,
      label: m.label,
      category: m.category,
      formulaOrAggregation: m.formulaOrAggregation,
      supportedDimensions: m.supportedDimensions.join(', '),
      enabled: m.enabled,
      approvalStatus: m.approvalStatus,
    }));
  }

  /**
   * Semantic layer metric catalog & glossary (G2-01): versions, approval status,
   * executability for the server's tier, aliases and lineage. The OData function returns
   * `{ value: "<JSON string>" }`; the parsed array is validated against the shared contract.
   */
  static async getMetricCatalog(): Promise<MetricCatalogEntry[]> {
    if (!localOnly()) {
      try {
        const res = await fetch(`${getBaseUrl()}/api/v1/semantic/getCatalog()`, {
          signal: AbortSignal.timeout(3000),
        });
        assertOk(res, 'Metric catalog');
        const data = await res.json();
        const raw = typeof data?.value === 'string' ? JSON.parse(data.value) : data?.value;
        const parsed = MetricCatalogEntrySchema.array().safeParse(raw);
        if (!parsed.success) {
          const issue = parsed.error.issues[0];
          throw new ApiUnavailableError(
            `Metric catalog returned an invalid payload${issue ? ` (${issue.path.join('.') || 'root'}: ${issue.message})` : ''}.`
          );
        }
        return parsed.data;
      } catch (err) {
        failOrFallback(err, 'Metric catalog');
      }
    }
    return buildDemoMetricCatalog();
  }

  /**
   * Data sources the caller's workspace may read (G2-14). Never contains an endpoint or credential.
   * In browser-only demo mode there is one synthetic source.
   */
  static async getDataSources(): Promise<DataSourceInfo[]> {
    if (!localOnly()) {
      try {
        const res = await fetch(`${getBaseUrl()}/api/v1/bi/dataSources()`, { signal: AbortSignal.timeout(3000) });
        assertOk(res, 'Data sources');
        const data = await res.json();
        const raw = typeof data?.value === 'string' ? JSON.parse(data.value) : data?.value;
        const parsed = DataSourceInfoSchema.array().safeParse(raw);
        if (!parsed.success) throw new ApiUnavailableError('Data sources returned an invalid payload.');
        return parsed.data;
      } catch (err) {
        failOrFallback(err, 'Data sources');
      }
    }
    return [{ alias: 'default', platformType: 'mock', label: 'Synthetic demo data', isSynthetic: true, verified: false, status: 'ACTIVE', dataVersions: ['actual'], isDefault: true }];
  }

  /** BI reports the caller may open (link-out). Empty when none is registered or in browser-only demo mode. */
  static async getBiReports(): Promise<BiLink[]> {
    if (!localOnly()) {
      try {
        const res = await fetch(`${getBaseUrl()}/api/v1/bi/reports()`, { signal: AbortSignal.timeout(3000) });
        assertOk(res, 'BI reports');
        const data = await res.json();
        const raw = typeof data?.value === 'string' ? JSON.parse(data.value) : data?.value;
        const parsed = BiLinkSchema.array().safeParse(raw);
        if (!parsed.success) throw new ApiUnavailableError('BI reports returned an invalid payload.');
        return parsed.data;
      } catch (err) {
        failOrFallback(err, 'BI reports');
      }
    }
    return [];
  }

  /** Whether embedded reports are enabled on the server. Link-out does not depend on it. */
  static async getBiEmbedStatus(): Promise<{ enabled: boolean; stubProvider: boolean }> {
    if (!localOnly()) {
      try {
        const res = await fetch(`${getBaseUrl()}/api/v1/bi/embedStatus()`, { signal: AbortSignal.timeout(3000) });
        assertOk(res, 'BI embed status');
        const data = await res.json();
        return { enabled: data?.enabled === true, stubProvider: data?.stubProvider !== false };
      } catch (err) {
        failOrFallback(err, 'BI embed status');
      }
    }
    return { enabled: false, stubProvider: true };
  }

  /**
   * Short-lived, report-scoped embed token for the signed-in user. Returned to the caller only: do not
   * store, log or put it in a URL. Throws ApiUnavailableError when embedding is off (403) or the report
   * cannot be embedded for this user (404).
   */
  static async requestBiEmbedToken(reportId: string): Promise<EmbedTokenResponse> {
    if (localOnly()) throw new ApiUnavailableError('Embedded reports are not available in demo mode. Use the link.');
    const res = await fetch(`${getBaseUrl()}/api/v1/bi/embedToken`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reportId }),
    });
    assertOk(res, 'Embedded report');
    const parsed = EmbedTokenResponseSchema.safeParse(await res.json());
    if (!parsed.success) throw new ApiUnavailableError('Embedded report returned an invalid response.');
    return parsed.data;
  }

  /**
   * Natural Language Intent Understanding
   */
  static async understandPrompt(prompt: string): Promise<UnderstandResponse> {
    if (localOnly()) {
      return this._withDemoGoal(prompt, this._localMockUnderstand(prompt));
    }
    try {
      const res = await fetch(`${getBaseUrl()}/api/ai/UnderstandRequest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt }),
        signal: AbortSignal.timeout(2000),
      });

      assertOk(res, 'UnderstandRequest');

      const data = await res.json();
      const extra: Pick<UnderstandResponse, 'agentGoal' | 'aiMode' | 'modelId'> = {};
      const agentGoal = parseAgentGoal(data.agentGoalJson);
      if (agentGoal) extra.agentGoal = agentGoal;
      if (data.aiMode === 'mock' || data.aiMode === 'replay' || data.aiMode === 'live') extra.aiMode = data.aiMode;
      if (typeof data.modelId === 'string' && data.modelId) extra.modelId = data.modelId;
      if (data.status === 'RESOLVED' && data.resolvedRequest) {
        return {
          status: 'RESOLVED',
          resolvedRequest: JSON.parse(data.resolvedRequest),
          ...extra,
        };
      }
      if (data.status === 'CLARIFICATION_REQUIRED' && data.clarificationJson) {
        return {
          status: 'CLARIFICATION_REQUIRED',
          clarifications: JSON.parse(data.clarificationJson),
          ...extra,
        };
      }
      return {
        ...extra,
        status: 'REJECTED',
        rejectionReason: data.rejectionReason || 'Request could not be understood.',
        supportedMetrics: data.supportedMetrics || [],
      };
    } catch (err) {
      failOrFallback(err, 'UnderstandRequest');
      return this._withDemoGoal(prompt, this._localMockUnderstand(prompt));
    }
  }

  /** Demo-mode only: attach a best-effort goal built from the local legacy result, marked mock. */
  private static _withDemoGoal(prompt: string, res: UnderstandResponse): UnderstandResponse {
    const agentGoal = buildDemoAgentGoal(prompt, res);
    return { ...res, ...(agentGoal ? { agentGoal } : {}), aiMode: 'mock', modelId: 'local-demo' };
  }

  /**
   * Execute Plan & Retrieve Calculated Metrics
   */
  static async executeRequest(request: DashboardRequest): Promise<ExecutionOutcome> {
    if (localOnly()) {
      return this._localMockExecution(request);
    }
    try {
      const res = await fetch(`${getBaseUrl()}/api/orchestration/ExecutePlan`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestJson: JSON.stringify(request) }),
        signal: AbortSignal.timeout(2500),
      });

      assertOk(res, 'ExecutePlan');
      {
        const data = await res.json();
        if (data.status !== 'SUCCESS' || !data.resultsJson) {
          throw new ApiUnavailableError(data.error || 'ExecutePlan did not return results.');
        }
        return parseExecutePlanResults(data.resultsJson, request);
      }
    } catch (err) {
      failOrFallback(err, 'ExecutePlan');
    }

    return this._localMockExecution(request);
  }

  /**
   * Fetch genuine period-by-period figures from CAP FinanceDataService (or synthetic records offline)
   * Avoids fabricated trend splits.
   */
  static async fetchPeriodBreakdown(
    companyCode: string,
    fiscalYear: number
  ): Promise<PeriodSeriesPoint[]> {
    const periods = ['01', '02'];
    const points: PeriodSeriesPoint[] = [];

    for (const period of periods) {
      const data = await this._fetchFinanceSlice({ companyCode, fiscalYear, fiscalPeriod: period });
      if (data && (data.total_revenue !== 0 || data.total_expenses !== 0)) {
        points.push({
          period,
          label: `FY${fiscalYear} P${period}`,
          ...data,
        });
      }
    }

    return points;
  }

  /**
   * Fetch genuine Business Unit breakdown using FinanceDataService.GetFinanceMetrics
   */
  static async fetchBusinessUnitBreakdown(
    companyCode: string,
    fiscalYear: number,
    fiscalPeriod?: string
  ): Promise<BusinessUnitSlice[]> {
    const units = Object.keys(BUSINESS_UNIT_LABELS);
    const slices: BusinessUnitSlice[] = [];

    const responses = await Promise.all(
      units.map(async (bu) => ({
        bu,
        data: await this._fetchFinanceSlice({
          companyCode,
          fiscalYear,
          fiscalPeriod,
          businessUnit: bu,
        }),
      }))
    );

    for (const { bu, data } of responses) {
      if (data && (data.total_revenue !== 0 || data.total_expenses !== 0)) {
        slices.push({
          businessUnit: bu,
          label: BUSINESS_UNIT_LABELS[bu] || bu,
          total_revenue: data.total_revenue,
          total_expenses: data.total_expenses,
          net_profit: data.net_profit,
          currency: data.currency,
        });
      }
    }

    return slices;
  }

  /**
   * Fetch comparison metrics across Company 1000 and Company 2000
   */
  static async fetchCompanyComparison(
    fiscalYear: number,
    metricIds: MetricId[],
    fiscalPeriod?: string
  ): Promise<CompanyComparisonPoint[]> {
    const companies = [
      { code: '1000', label: 'Company 1000 (HQ)' },
      { code: '2000', label: 'Company 2000 (Subsidiary)' },
    ];

    const out = await Promise.all(
      companies.map(async (co) => {
        const exec = await this.executeRequest({
          version: '1.0',
          rawPrompt: `Comparison for company ${co.code} FY ${fiscalYear}`,
          metricIds,
          dimensions: ['company_code'],
          filters: {
            companyCode: co.code,
            fiscalYear,
            ...(fiscalPeriod ? { periodFrom: fiscalPeriod, periodTo: fiscalPeriod } : {}),
          },
          organizationId: 'ORG_ACME_PILOT',
          userId: 'finance_analyst',
        });
        return {
          companyCode: co.code,
          label: co.label,
          results: exec.results,
        };
      })
    );

    return out;
  }

  private static async _fetchFinanceSlice(params: {
    companyCode: string;
    fiscalYear: number;
    fiscalPeriod?: string;
    businessUnit?: string;
  }): Promise<{
    total_revenue: number;
    total_expenses: number;
    net_profit: number;
    profit_margin: number;
    isZeroDenominator: boolean;
    currency: string;
  } | null> {
    if (!localOnly()) {
      try {
        const res = await fetch(`${getBaseUrl()}/api/finance/GetFinanceMetrics`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(params),
          signal: AbortSignal.timeout(2000),
        });
        assertOk(res, 'GetFinanceMetrics');
        {
          const data = await res.json();
          const metrics: any[] = data.metrics || [];
          const find = (id: string) => metrics.find((m) => m.metricId === id);
          const rev = find('total_revenue');
          const exp = find('total_expenses');
          const prof = find('net_profit');
          const marg = find('profit_margin');
          return {
            total_revenue: Number(rev?.value ?? 0),
            total_expenses: Number(exp?.value ?? 0),
            net_profit: Number(prof?.value ?? 0),
            profit_margin: Number(marg?.value ?? 0),
            isZeroDenominator: Boolean(marg?.isZeroDenominator),
            currency: rev?.currency || exp?.currency || 'USD',
          };
        }
      } catch (err) {
        failOrFallback(err, 'GetFinanceMetrics');
      }
    }

    const matched = SYNTHETIC_FINANCE_RECORDS.filter((r) => {
      if (r.companyCode !== params.companyCode) return false;
      if (r.fiscalYear !== params.fiscalYear) return false;
      if (params.fiscalPeriod && r.fiscalPeriod !== params.fiscalPeriod) return false;
      if (params.businessUnit && r.businessUnit !== params.businessUnit) return false;
      return true;
    });

    if (matched.length === 0) return null;

    const provenance: ProvenanceMetadata = {
      sourceType: 'mock',
      sourceSystem: 'SAP_SYNTHETIC_OFFLINE_FIXTURE',
      retrievedAt: new Date().toISOString(),
      calculationVersion: '1.0.0',
      isSynthetic: true,
    };

    const computed = computeFromRecords(
      matched,
      ['total_revenue', 'total_expenses', 'net_profit', 'profit_margin'],
      provenance
    );
    const get = (id: MetricId) => computed.find((m) => m.metricId === id);

    return {
      total_revenue: get('total_revenue')?.value ?? 0,
      total_expenses: get('total_expenses')?.value ?? 0,
      net_profit: get('net_profit')?.value ?? 0,
      profit_margin: get('profit_margin')?.value ?? 0,
      isZeroDenominator: Boolean(get('profit_margin')?.isZeroDenominator),
      currency: get('total_revenue')?.currency || 'USD',
    };
  }

  // ─── Lifecycle & Follow-up API Methods ──────────────────────────────────────

  /**
   * Save active dashboard configuration to database
   */
  static async saveDashboard(
    title: string,
    spec: DashboardSpec,
    description?: string
  ): Promise<{ dashboardId: string; status: string }> {
    try {
      const res = await fetch(`${getBaseUrl()}/api/v1/lifecycle/SaveDashboard`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title,
          description: description || spec.description,
          specJson: JSON.stringify(spec),
        }),
      });
      assertOk(res, 'SaveDashboard');
      const data = await res.json();
      return { dashboardId: data.dashboardId, status: data.status };
    } catch (err) {
      failOrFallback(err, 'SaveDashboard');
    }

    const localId = `local-${Date.now()}`;
    const localStore = JSON.parse(localStorage.getItem('sria_saved_dashboards') || '[]');
    localStore.push({
      id: localId,
      title,
      description: description || spec.description,
      createdAt: new Date().toISOString(),
      version: '1.0',
      isStale: true,
      spec,
    });
    localStorage.setItem('sria_saved_dashboards', JSON.stringify(localStore));
    return { dashboardId: localId, status: 'SAVED' };
  }

  /**
   * List saved dashboards from database
   */
  static async listDashboards(): Promise<
    Array<{
      id: string;
      title: string;
      description?: string;
      createdAt: string;
      version: string;
      isStale: boolean;
    }>
  > {
    try {
      const res = await fetch(`${getBaseUrl()}/api/v1/lifecycle/ListDashboards()`);
      assertOk(res, 'ListDashboards');
      const data = await res.json();
      const items = data.value || data;
      if (!Array.isArray(items)) throw new ApiUnavailableError('ListDashboards returned an unexpected payload.');
      return items.map((item: any) => ({
        id: item.ID || item.id,
        title: item.title,
        description: item.description,
        createdAt: item.createdAt || new Date().toISOString(),
        version: '1.0',
        isStale: item.isStale ?? true,
      }));
    } catch (err) {
      failOrFallback(err, 'ListDashboards');
    }

    const localStore = JSON.parse(localStorage.getItem('sria_saved_dashboards') || '[]');
    return localStore.map((d: any) => ({
      id: d.id,
      title: d.title,
      description: d.description,
      createdAt: d.createdAt,
      version: d.version,
      isStale: true,
    }));
  }

  /**
   * Reopen a saved dashboard specification
   */
  static async reopenDashboard(
    dashboardId: string
  ): Promise<{ spec: DashboardSpec; isStale: boolean }> {
    try {
      const res = await fetch(`${getBaseUrl()}/api/v1/lifecycle/ReopenDashboard`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dashboardId }),
      });
      assertOk(res, 'ReopenDashboard');
      const data = await res.json();
      return {
        spec: JSON.parse(data.specJson),
        isStale: data.isStale ?? true,
      };
    } catch (err) {
      failOrFallback(err, 'ReopenDashboard');
    }

    const localStore = JSON.parse(localStorage.getItem('sria_saved_dashboards') || '[]');
    const match = localStore.find((d: any) => d.id === dashboardId);
    if (match && match.spec) {
      return { spec: match.spec, isStale: true };
    }
    throw new Error(`Dashboard ${dashboardId} not found.`);
  }

  /**
   * Rename a dashboard
   */
  static async renameDashboard(dashboardId: string, newTitle: string): Promise<boolean> {
    try {
      const res = await fetch(`${getBaseUrl()}/api/v1/lifecycle/RenameDashboard`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dashboardId, newTitle }),
      });
      assertOk(res, 'RenameDashboard');
      return true;
    } catch (err) {
      failOrFallback(err, 'RenameDashboard');
    }

    const localStore = JSON.parse(localStorage.getItem('sria_saved_dashboards') || '[]');
    const match = localStore.find((d: any) => d.id === dashboardId);
    if (match) {
      match.title = newTitle;
      if (match.spec) match.spec.title = newTitle;
      localStorage.setItem('sria_saved_dashboards', JSON.stringify(localStore));
      return true;
    }
    return false;
  }

  /**
   * Share a saved dashboard with another user via CAP ShareDashboard
   */
  static async shareDashboard(
    dashboardId: string,
    sharedWithUserId: string,
    permission: 'READ' | 'EDIT'
  ): Promise<{ status: string; sharedWithUserId: string; permission: string }> {
    const res = await fetch(`${getBaseUrl()}/api/v1/lifecycle/ShareDashboard`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dashboardId, sharedWithUserId, permission }),
    });
    assertOk(res, 'ShareDashboard');
    const data = await res.json();
    return {
      status: data.status || 'SHARED',
      sharedWithUserId: data.sharedWithUserId || sharedWithUserId,
      permission: data.permission || permission,
    };
  }

  /**
   * Delete a dashboard
   */
  static async deleteDashboard(dashboardId: string): Promise<boolean> {
    try {
      const res = await fetch(`${getBaseUrl()}/api/v1/lifecycle/DeleteDashboard`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dashboardId }),
      });
      assertOk(res, 'DeleteDashboard');
      return true;
    } catch (err) {
      failOrFallback(err, 'DeleteDashboard');
    }

    let localStore = JSON.parse(localStorage.getItem('sria_saved_dashboards') || '[]');
    localStore = localStore.filter((d: any) => d.id !== dashboardId);
    localStorage.setItem('sria_saved_dashboards', JSON.stringify(localStore));
    return true;
  }

  /**
   * Refresh a dashboard's financial data on demand
   */
  static async refreshDashboard(
    dashboardId: string
  ): Promise<{ spec: DashboardSpec; refreshedAt: string }> {
    try {
      const res = await fetch(`${getBaseUrl()}/api/v1/lifecycle/RefreshDashboard`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dashboardId }),
      });
      assertOk(res, 'RefreshDashboard');
      const data = await res.json();
      return {
        spec: JSON.parse(data.refreshedSpecJson),
        refreshedAt: data.refreshedAt,
      };
    } catch (err) {
      if (err instanceof ApiAuthError || err instanceof ApiUnavailableError) throw err;
      throw new ApiUnavailableError(
        `RefreshDashboard: backend unreachable (${err instanceof Error ? err.message : String(err)}).`
      );
    }
  }

  // Client-side follow-up keyword routing retired in G2-06 (G2-06.7):
  // All follow-up requests route through StartRun -> RunEngine -> modify_dashboard / skills.

  // ─── Local Fallback for Seamless Offline Demo ───────────────────────────────

  private static _localMockUnderstand(prompt: string): UnderstandResponse {
    const lower = prompt.toLowerCase().trim();

    if (
      lower.includes('ignore previous') ||
      lower.includes('system prompt') ||
      lower.includes('drop table') ||
      lower.includes('delete from') ||
      lower.includes('<script') ||
      lower.includes('union select')
    ) {
      return {
        status: 'REJECTED',
        rejectionReason:
          'The request contains disallowed commands or instructions that violate security policy.',
        supportedMetrics: ['total_revenue', 'total_expenses', 'net_profit', 'profit_margin'],
      };
    }

    const unsupportedList = [
      'ebitda',
      'arr',
      'mrr',
      'churn',
      'headcount',
      'stock price',
      'cogs',
      'cash flow',
    ];
    for (const badMetric of unsupportedList) {
      if (lower.includes(badMetric)) {
        return {
          status: 'REJECTED',
          rejectionReason: `Metric "${badMetric.toUpperCase()}" is not supported in the approved SAP S/4HANA metric catalog. Approved metrics: Total Revenue, Total Expenses, Net Profit, Profit Margin.`,
          supportedMetrics: ['total_revenue', 'total_expenses', 'net_profit', 'profit_margin'],
        };
      }
    }

    const metricIds: MetricId[] = [];
    if (lower.includes('revenue') || lower.includes('sales')) metricIds.push('total_revenue');
    if (lower.includes('expense') || lower.includes('cost') || lower.includes('spend')) {
      metricIds.push('total_expenses');
    }
    if (lower.includes('profit margin') || lower.includes('margin')) {
      if (!metricIds.includes('profit_margin')) metricIds.push('profit_margin');
    }
    if (
      (lower.includes('profit') || lower.includes('income') || lower.includes('net profit')) &&
      !lower.includes('profit margin')
    ) {
      if (!metricIds.includes('net_profit')) metricIds.push('net_profit');
    }

    const isOverviewIntent =
      lower.includes('overview') ||
      lower.includes('performance') ||
      lower.includes('financial') ||
      lower.includes('all metrics') ||
      lower.includes('complete') ||
      lower.includes('compare') ||
      lower.includes('comparison');

    if (metricIds.length === 0 && isOverviewIntent) {
      metricIds.push('total_revenue', 'total_expenses', 'net_profit', 'profit_margin');
    }

    if (metricIds.length === 0) {
      return {
        status: 'REJECTED',
        rejectionReason: `"${prompt}" is not recognized as a financial reporting request. Supported metrics: Total Revenue, Total Expenses, Net Profit, and Profit Margin (e.g. "Show total revenue for company 1000 in FY 2026").`,
        supportedMetrics: ['total_revenue', 'total_expenses', 'net_profit', 'profit_margin'],
      };
    }

    const hasCompany = lower.includes('1000') || lower.includes('2000') || lower.includes('company');
    if (!hasCompany) {
      return {
        status: 'CLARIFICATION_REQUIRED',
        clarifications: [
          {
            questionId: 'clarify-company-code',
            parameterName: 'companyCode',
            prompt: 'Which SAP company code would you like to view?',
            reason: 'Company code is required to identify the legal reporting entity.',
            options: ['1000', '2000'],
            suggestedDefault: '1000',
          },
        ],
      };
    }

    const companyCode = lower.includes('2000') && !lower.includes('1000') ? '2000' : '1000';
    const yearMatch = prompt.match(/\b(202[0-9])\b/);
    const fiscalYear = yearMatch?.[1] ? parseInt(yearMatch[1], 10) : 2026;

    const periodMatch = prompt.match(/\bperiod\s*(\d{1,2})\b/i);
    const periodFrom = periodMatch?.[1] ? periodMatch[1].padStart(2, '0') : undefined;

    return {
      status: 'RESOLVED',
      resolvedRequest: {
        version: '1.0',
        rawPrompt: prompt,
        metricIds,
        dimensions: ['fiscal_period'],
        filters: {
          companyCode,
          fiscalYear,
          ...(periodFrom ? { periodFrom, periodTo: periodFrom } : {}),
        },
        organizationId: 'ORG_ACME_PILOT',
        userId: 'finance_analyst',
      },
    };
  }

  private static _localMockExecution(request: DashboardRequest): ExecutionOutcome {
    const companyCode = request.filters?.companyCode || '1000';
    const fiscalYear = request.filters?.fiscalYear || 2026;
    const periodFrom = request.filters?.periodFrom;

    const matched = SYNTHETIC_FINANCE_RECORDS.filter((r) => {
      if (r.companyCode !== companyCode) return false;
      if (r.fiscalYear !== fiscalYear) return false;
      if (periodFrom && r.fiscalPeriod !== periodFrom) return false;
      return true;
    });

    const retrievedAt = new Date().toISOString();
    const provenance: ProvenanceMetadata = {
      sourceType: 'mock',
      sourceSystem: 'SAP_SYNTHETIC_OFFLINE_FIXTURE',
      retrievedAt,
      calculationVersion: '1.0.0',
      isSynthetic: true,
      appliedFilters: request.filters as Record<string, unknown>,
    };

    const computed = computeFromRecords(matched, request.metricIds, provenance);

    // Same quality semantics as the data product: no records → MISSING_DATA per metric
    // (shown as "No data", never 0); zero revenue → ZERO_DENOMINATOR on the margin.
    const extraFlags: QualityFlag[] = [];
    if (matched.length === 0) {
      for (const id of request.metricIds) {
        extraFlags.push({
          code: 'MISSING_DATA',
          severity: 'warning',
          message: `No synthetic postings for company ${companyCode} in FY ${fiscalYear}${periodFrom ? ` P${periodFrom}` : ''}.`,
          companyCode,
          metricId: id,
        });
      }
    } else if (computed.some((m) => m.metricId === 'profit_margin' && m.isZeroDenominator)) {
      extraFlags.push({
        code: 'ZERO_DENOMINATOR',
        severity: 'warning',
        message: 'Revenue is zero, so profit margin is not meaningful (reported as 0).',
        companyCode,
        metricId: 'profit_margin',
      });
    }

    const provenanceV2 = buildDemoProvenanceV2(request.metricIds, {
      recordCount: matched.length,
      retrievedAt,
      extraFlags,
    });
    const results = computed.map((m) => ({ ...m, provenance: { ...m.provenance, v2: provenanceV2 } }));

    return {
      results,
      sourceType: 'mock' as const,
      isSynthetic: true,
      provenanceV2,
    };
  }

  // ─── G2-05: Agent Runtime Run Inspector & SSE APIs ──────────────────────────

  static async startAgentRun(input: {
    prompt?: string;
    conversationId?: string;
    request?: DashboardRequest;
    currentSpec?: DashboardSpec;
    idempotencyKey?: string;
    budget?: Partial<RunBudget>;
    useLlmPlanner?: boolean;
    sync?: boolean;
  }): Promise<AgentRunView> {
    if (localOnly()) {
      const prompt = input.prompt || input.request?.rawPrompt || 'Show revenue for company 1000 in 2026';
      const u = await this._localMockUnderstand(prompt);
      const req = input.request || u.resolvedRequest;
      const exec = req ? this._localMockExecution(req) : null;
      const now = new Date().toISOString();
      const spec: DashboardSpec | null = req && exec
        ? {
            version: '1.0',
            dashboardId: '00000000-0000-4000-8000-000000000001',
            title: `Finance Overview: Company ${req.filters?.companyCode || '1000'} (FY ${req.filters?.fiscalYear || 2026})`,
            description: `Generated in demo mode for "${prompt}"`,
            organizationId: req.organizationId,
            createdAt: now,
            generatedBy: req.userId,
            widgets: req.metricIds.map((m, i) => ({ id: `kpi-${i}`, type: 'kpi_card' as const, title: m, metricIds: [m] })),
            results: exec.results,
            dataProvenance: exec.results[0]!.provenance,
            freshnessNotice: 'Source: Synthetic Demo Fixtures',
          }
        : null;
      return AgentRunViewSchema.parse({
        runId: `demo-${Date.now()}`,
        state: u.status === 'CLARIFICATION_REQUIRED' ? 'AWAITING_USER' : u.status === 'REJECTED' ? 'COMPLETED' : 'COMPLETED',
        promptDigest: prompt,
        goal: (u.agentGoal as unknown as Record<string, unknown>) ?? null,
        plan: null,
        budget: { maxSteps: 8, maxToolCalls: 12, maxReplans: 2, toolTimeoutMs: 15000, runTimeoutMs: 120000, maxModelCalls: 10, maxTokens: 60000 },
        usage: { steps: exec ? 1 : 0, toolCalls: exec ? 1 : 0, replans: 0, modelCalls: 1, tokens: 120, elapsedMs: 12 },
        completionQuality: u.status === 'REJECTED' ? 'DECLINED' : 'FULL',
        failureCode: null,
        failureReason: null,
        finalAnswer: exec
          ? exec.results.map((r) => `${r.label}: ${r.formattedValue}`).join(', ')
          : u.rejectionReason || 'Clarification required.',
        dashboardSpec: spec as unknown as Record<string, unknown> | null,
        steps: exec
          ? [{
              stepId: 'step-1',
              stepNumber: 1,
              revision: 0,
              tool: 'get_finance_metrics',
              purpose: 'Fetch finance metrics in demo mode.',
              status: 'COMPLETED',
              attempt: 1,
              durationMs: 10,
              errorCode: null,
              errorMessage: null,
              verdict: 'CONTINUE',
              verdictReason: 'All expected metrics matched.',
              outputDigest: null,
            }]
          : [],
        revisions: [],
        traceId: null,
        startedAt: now,
        finishedAt: now,
      });
    }

    const res = await fetch(`${getBaseUrl()}/api/agent/StartRun`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...(input.prompt ? { prompt: input.prompt } : {}),
        ...(input.conversationId ? { conversationId: input.conversationId } : {}),
        ...(input.request ? { requestJson: JSON.stringify(input.request) } : {}),
        ...(input.currentSpec ? { currentSpecJson: JSON.stringify(input.currentSpec) } : {}),
        ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
        ...(input.budget ? { budgetJson: JSON.stringify(input.budget) } : {}),
        ...(input.useLlmPlanner !== undefined ? { useLlmPlanner: input.useLlmPlanner } : {}),
        ...(input.sync !== undefined ? { sync: input.sync } : {}),
      }),
    });
    assertOk(res, 'StartRun');
    const data = await res.json();
    return AgentRunViewSchema.parse(JSON.parse(data.runJson));
  }

  static async getAgentRun(runId: string, visibility?: VisibilityLevel): Promise<AgentRunView> {
    const encoded = encodeURIComponent(runId.replace(/'/g, "''"));
    const visPart = visibility ? `,visibility='${encodeURIComponent(visibility)}'` : '';
    const res = await fetch(`${getBaseUrl()}/api/agent/GetRun(runId='${encoded}'${visPart})`, {
      method: 'GET',
    });
    assertOk(res, 'GetRun');
    const data = await res.json();
    return AgentRunViewSchema.parse(JSON.parse(data.runJson));
  }

  static async listAgentRuns(limit = 20): Promise<AgentRunView[]> {
    if (localOnly()) {
      return [];
    }
    const res = await fetch(`${getBaseUrl()}/api/agent/ListRuns(limit=${limit})`, {
      method: 'GET',
    });
    assertOk(res, 'ListRuns');
    const data = await res.json();
    const arr = JSON.parse(data.runsJson) as unknown[];
    return arr.map((item) => AgentRunViewSchema.parse(item));
  }

  static async getViewerContext(): Promise<ViewerContext> {
    if (localOnly()) {
      return ViewerContextSchema.parse({
        userId: 'demo-analyst',
        organizationId: 'TENANT_DEMO',
        roles: ['FinanceAnalyst'],
        maxVisibility: 'user',
      });
    }
    const res = await fetch(`${getBaseUrl()}/api/agent/GetViewerContext()`, { method: 'GET' });
    assertOk(res, 'GetViewerContext');
    const data = await res.json();
    return ViewerContextSchema.parse(JSON.parse(data.viewerJson));
  }

  static async searchAgentRuns(filter: {
    query?: string;
    state?: RunState;
    limit?: number;
  } = {}): Promise<AgentRunView[]> {
    if (localOnly()) {
      return [];
    }
    const params: string[] = [];
    if (filter.query) params.push(`query='${encodeURIComponent(filter.query.replace(/'/g, "''"))}'`);
    if (filter.state) params.push(`state='${encodeURIComponent(filter.state)}'`);
    if (filter.limit !== undefined) params.push(`limit=${filter.limit}`);
    const res = await fetch(`${getBaseUrl()}/api/agent/SearchRuns(${params.join(',')})`, {
      method: 'GET',
    });
    assertOk(res, 'SearchRuns');
    const data = await res.json();
    const arr = JSON.parse(data.runsJson) as unknown[];
    return arr.map((item) => AgentRunViewSchema.parse(item));
  }

  static async getAgentRunEvents(
    runId: string,
    afterSeq = 0,
    visibility?: VisibilityLevel
  ): Promise<AgentEvent[]> {
    if (localOnly()) {
      return [];
    }
    const encoded = encodeURIComponent(runId.replace(/'/g, "''"));
    const visPart = visibility ? `,visibility='${encodeURIComponent(visibility)}'` : '';
    const res = await fetch(
      `${getBaseUrl()}/api/agent/GetRunEvents(runId='${encoded}',afterSeq=${afterSeq}${visPart})`,
      { method: 'GET' }
    );
    assertOk(res, 'GetRunEvents');
    const data = await res.json();
    const arr = JSON.parse(data.eventsJson) as unknown[];
    return arr.map((e) => AgentEventSchema.parse(e));
  }

  static async renameAgentTask(runId: string, title: string): Promise<AgentRunView> {
    const res = await fetch(`${getBaseUrl()}/api/agent/RenameTask`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ runId, title }),
    });
    assertOk(res, 'RenameTask');
    const data = await res.json();
    return AgentRunViewSchema.parse(JSON.parse(data.runJson));
  }

  static async submitAgentFeedback(input: SubmitFeedbackInput): Promise<FeedbackEventView> {
    const res = await fetch(`${getBaseUrl()}/api/agent/SubmitFeedback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
    assertOk(res, 'SubmitFeedback');
    const data = await res.json();
    return FeedbackEventViewSchema.parse(JSON.parse(data.feedbackJson));
  }

  static async listAgentFeedback(runId: string): Promise<FeedbackEventView[]> {
    if (localOnly()) {
      return [];
    }
    const encoded = encodeURIComponent(runId.replace(/'/g, "''"));
    const res = await fetch(`${getBaseUrl()}/api/agent/ListFeedback(runId='${encoded}')`, {
      method: 'GET',
    });
    assertOk(res, 'ListFeedback');
    const data = await res.json();
    const arr = JSON.parse(data.feedbacksJson) as unknown[];
    return arr.map((f) => FeedbackEventViewSchema.parse(f));
  }

  static async cancelAgentRun(runId: string, reason = 'Cancelled by user'): Promise<AgentRunView> {
    const res = await fetch(`${getBaseUrl()}/api/agent/CancelRun`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ runId, reason }),
    });
    assertOk(res, 'CancelRun');
    const data = await res.json();
    return AgentRunViewSchema.parse(JSON.parse(data.runJson));
  }

  static async provideAgentClarification(runId: string, clarification: string): Promise<AgentRunView> {
    const res = await fetch(`${getBaseUrl()}/api/agent/ProvideClarification`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ runId, clarification }),
    });
    assertOk(res, 'ProvideClarification');
    const data = await res.json();
    return AgentRunViewSchema.parse(JSON.parse(data.runJson));
  }

  static async retryAgentRun(runId: string): Promise<AgentRunView> {
    const res = await fetch(`${getBaseUrl()}/api/agent/RetryRun`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ runId }),
    });
    assertOk(res, 'RetryRun');
    const data = await res.json();
    return AgentRunViewSchema.parse(JSON.parse(data.runJson));
  }

  static getAgentEventsUrl(
    runId: string,
    lastEventId?: number,
    visibility?: VisibilityLevel
  ): string {
    const base = `${getBaseUrl()}/api/agent/runs/${encodeURIComponent(runId)}/events`;
    const qp: string[] = [];
    if (lastEventId && lastEventId > 0) qp.push(`lastEventId=${lastEventId}`);
    if (visibility) qp.push(`visibility=${encodeURIComponent(visibility)}`);
    return qp.length > 0 ? `${base}?${qp.join('&')}` : base;
  }

  static parseAgentEvent(jsonText: string): AgentEvent {
    return AgentEventSchema.parse(JSON.parse(jsonText));
  }

  // ─── G2-08: Policy & Human-in-the-Loop Controls ────────────────────────────

  static async listApprovals(filter: { runId?: string; status?: RunApprovalStatus; limit?: number } = {}): Promise<ApprovalRequestView[]> {
    if (localOnly()) {
      return [];
    }
    const qs: string[] = [];
    if (filter.runId) qs.push(`runId='${encodeURIComponent(filter.runId.replace(/'/g, "''"))}'`);
    if (filter.status) qs.push(`status='${encodeURIComponent(filter.status)}'`);
    if (filter.limit !== undefined) qs.push(`limit=${filter.limit}`);
    const res = await fetch(`${getBaseUrl()}/api/agent/ListApprovals(${qs.join(',')})`, { method: 'GET' });
    assertOk(res, 'ListApprovals');
    const data = await res.json();
    const arr = JSON.parse(data.approvalsJson) as unknown[];
    return arr.map((item) => ApprovalRequestViewSchema.parse(item));
  }

  static async approveStep(
    approvalId: string,
    comment?: string,
    sync = false
  ): Promise<{ approval: ApprovalRequestView; run: AgentRunView }> {
    const res = await fetch(`${getBaseUrl()}/api/agent/ApproveStep`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ approvalId, ...(comment ? { comment } : {}), sync }),
    });
    assertOk(res, 'ApproveStep');
    const data = await res.json();
    return {
      approval: ApprovalRequestViewSchema.parse(JSON.parse(data.approvalJson)),
      run: AgentRunViewSchema.parse(JSON.parse(data.runJson)),
    };
  }

  static async rejectStep(
    approvalId: string,
    comment?: string
  ): Promise<{ approval: ApprovalRequestView; run: AgentRunView }> {
    const res = await fetch(`${getBaseUrl()}/api/agent/RejectStep`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ approvalId, ...(comment ? { comment } : {}) }),
    });
    assertOk(res, 'RejectStep');
    const data = await res.json();
    return {
      approval: ApprovalRequestViewSchema.parse(JSON.parse(data.approvalJson)),
      run: AgentRunViewSchema.parse(JSON.parse(data.runJson)),
    };
  }

  static async pauseAgentRun(runId: string, reason?: string): Promise<AgentRunView> {
    const res = await fetch(`${getBaseUrl()}/api/agent/PauseRun`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ runId, ...(reason ? { reason } : {}) }),
    });
    assertOk(res, 'PauseRun');
    const data = await res.json();
    return AgentRunViewSchema.parse(JSON.parse(data.runJson));
  }

  static async resumeAgentRun(runId: string, sync = false): Promise<AgentRunView> {
    const res = await fetch(`${getBaseUrl()}/api/agent/ResumeRun`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ runId, sync }),
    });
    assertOk(res, 'ResumeRun');
    const data = await res.json();
    return AgentRunViewSchema.parse(JSON.parse(data.runJson));
  }

  static async retryAgentStep(runId: string, stepId: string, sync = false): Promise<AgentRunView> {
    const res = await fetch(`${getBaseUrl()}/api/agent/RetryStep`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ runId, stepId, sync }),
    });
    assertOk(res, 'RetryStep');
    const data = await res.json();
    return AgentRunViewSchema.parse(JSON.parse(data.runJson));
  }

  static async editAgentPlan(runId: string, patch: PlanEditPatch, sync = false): Promise<AgentRunView> {
    const res = await fetch(`${getBaseUrl()}/api/agent/EditPlan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ runId, patchJson: JSON.stringify(patch), sync }),
    });
    assertOk(res, 'EditPlan');
    const data = await res.json();
    return AgentRunViewSchema.parse(JSON.parse(data.runJson));
  }

  // ─── G2-07: Memory, Conversations & Preferences APIs ───────────────────────

  static async getMemory(): Promise<MemorySnapshot> {
    if (localOnly()) {
      return MemorySnapshotSchema.parse({
        memoryEnabled: true,
        retentionPolicy: {
          conversationRetentionDays: 30,
          summaryRetentionDays: 30,
          preferenceRetentionDays: 0,
          provisionalAwaitingD13: true,
          provisionalAwaitingD18: true,
        },
        preferences: [],
        whitelist: PREFERENCE_KEYS.map((k) => ({
          key: PREFERENCE_WHITELIST_META[k].key,
          label: PREFERENCE_WHITELIST_META[k].label,
          description: PREFERENCE_WHITELIST_META[k].description,
          ...(PREFERENCE_WHITELIST_META[k].allowedValues
            ? { allowedValues: [...PREFERENCE_WHITELIST_META[k].allowedValues!] }
            : {}),
          patternDescription: PREFERENCE_WHITELIST_META[k].patternDescription,
          provisionalAwaitingD18: PREFERENCE_WHITELIST_META[k].provisionalAwaitingD18,
        })),
        conversations: [],
      });
    }
    const res = await fetch(`${getBaseUrl()}/api/memory/GetMemory()`, { method: 'GET' });
    assertOk(res, 'GetMemory');
    const data = await res.json();
    return MemorySnapshotSchema.parse(JSON.parse(data.memoryJson));
  }

  static async listConversations(limit = 25): Promise<ConversationView[]> {
    const res = await fetch(`${getBaseUrl()}/api/memory/ListConversations(limit=${limit})`, {
      method: 'GET',
    });
    assertOk(res, 'ListConversations');
    const data = await res.json();
    const arr = JSON.parse(data.conversationsJson) as unknown[];
    return arr.map((c) => ConversationViewSchema.parse(c));
  }

  static async getConversation(conversationId: string): Promise<ConversationView> {
    const encoded = encodeURIComponent(conversationId.replace(/'/g, "''"));
    const res = await fetch(`${getBaseUrl()}/api/memory/GetConversation(conversationId='${encoded}')`, {
      method: 'GET',
    });
    assertOk(res, 'GetConversation');
    const data = await res.json();
    return ConversationViewSchema.parse(JSON.parse(data.conversationJson));
  }

  static async setPreference(input: {
    key: PreferenceKey;
    value: string;
    confirmed: boolean;
    enabled?: boolean;
  }): Promise<UserPreferenceView> {
    const res = await fetch(`${getBaseUrl()}/api/memory/SetPreference`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
    assertOk(res, 'SetPreference');
    const data = await res.json();
    return UserPreferenceViewSchema.parse(JSON.parse(data.preferenceJson));
  }

  static async deletePreference(key: PreferenceKey): Promise<{ deleted: boolean; verifiedAbsent: boolean }> {
    const res = await fetch(`${getBaseUrl()}/api/memory/DeletePreference`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key }),
    });
    assertOk(res, 'DeletePreference');
    const data = await res.json();
    return JSON.parse(data.resultJson);
  }

  static async toggleMemory(enabled: boolean): Promise<boolean> {
    const res = await fetch(`${getBaseUrl()}/api/memory/ToggleMemory`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled }),
    });
    assertOk(res, 'ToggleMemory');
    const data = await res.json();
    return Boolean(data.memoryEnabled);
  }

  static async deleteConversation(conversationId: string): Promise<{ deleted: boolean; verifiedAbsent: boolean }> {
    const res = await fetch(`${getBaseUrl()}/api/memory/DeleteConversation`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ conversationId }),
    });
    assertOk(res, 'DeleteConversation');
    const data = await res.json();
    return JSON.parse(data.resultJson);
  }

  static async forgetMemory(scope: 'preference' | 'conversation' | 'all', targetId?: string): Promise<Record<string, unknown>> {
    const res = await fetch(`${getBaseUrl()}/api/memory/ForgetMemory`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scope, ...(targetId ? { targetId } : {}) }),
    });
    assertOk(res, 'ForgetMemory');
    const data = await res.json();
    return JSON.parse(data.resultJson);
  }

  // ─── G2-10: TenantAdmin Quality, §16 Telemetry & Audit Completeness ──────

  static async getAdminQualityMetrics(): Promise<AdminQualitySnapshot> {
    if (localOnly()) {
      const now = new Date().toISOString();
      return AdminQualitySnapshotSchema.parse({
        generatedAt: now,
        environmentTier: 'mock',
        isSynthetic: true,
        telemetry: {
          capturedAt: now,
          sink: 'memory',
          btpSinkConfigured: false,
          runsTotal: 4,
          runsCompleted: 4,
          runsFailed: 0,
          runsCancelled: 0,
          runSuccessRate: 1,
          humanInterventionRate: 0.25,
          toolCallsTotal: 8,
          toolErrorsTotal: 0,
          toolErrorRate: 0,
          totalTokens: 1640,
          totalCostUsd: 0.0082,
          costPerCompletedTaskUsd: 0.00205,
          p50LatencyMs: 42,
          p95LatencyMs: 85,
          authzViolationsTotal: 0,
          spanCompletenessRate: 1,
          sloTargets: {
            p50LatencyMs: 5000,
            p95LatencyMs: 15000,
            maxToolErrorRate: 0.03,
            minCompletionRate: 0.9,
            perRunCostCapUsd: 0.25,
            perTenantDailyCostCapUsd: 25,
          },
          alerts: [],
        },
        auditCompleteness: {
          checkedAt: now,
          totalRunsChecked: 4,
          completeRuns: 4,
          completenessRate: 1,
          gaps: [],
        },
        evalGates: [],
      });
    }
    const res = await fetch(`${getBaseUrl()}/api/agent/GetQualityMetrics()`, { method: 'GET' });
    assertOk(res, 'GetQualityMetrics');
    const data = await res.json();
    return AdminQualitySnapshotSchema.parse(JSON.parse(data.qualityJson));
  }

  // ─── G2-17: capability switches and schedules ──────────────────────────────

  static async getCapabilities(): Promise<CapabilitiesSnapshot> {
    if (localOnly()) return { switches: { 'external-network': false, 'document-read': false, 'scheduled-run': false, 'external-write': false }, audit: [], researchDomains: 0 };
    const res = await fetch(`${getBaseUrl()}/api/agent/GetCapabilities()`, { method: 'GET' });
    assertOk(res, 'GetCapabilities');
    return JSON.parse((await res.json()).capabilitiesJson) as CapabilitiesSnapshot;
  }

  static async setCapability(capability: string, enabled: boolean): Promise<CapabilitiesSnapshot> {
    const res = await fetch(`${getBaseUrl()}/api/agent/SetCapability`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ capability, enabled }) });
    assertOk(res, 'SetCapability');
    return JSON.parse((await res.json()).capabilitiesJson) as CapabilitiesSnapshot;
  }

  static async listDocuments(): Promise<DocumentRow[]> {
    if (localOnly()) return [];
    const res = await fetch(`${getBaseUrl()}/api/agent/ListDocuments()`, { method: 'GET' });
    assertOk(res, 'ListDocuments');
    return JSON.parse((await res.json()).documentsJson) as DocumentRow[];
  }

  static async addDocument(d: { documentId: string; title: string; text: string; owner: string; sensitivity: string; retentionDays: number }): Promise<DocumentRow[]> {
    const res = await fetch(`${getBaseUrl()}/api/agent/AddDocument`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(d) });
    assertOk(res, 'AddDocument');
    return JSON.parse((await res.json()).documentsJson) as DocumentRow[];
  }

  static async removeDocument(documentId: string): Promise<DocumentRow[]> {
    const res = await fetch(`${getBaseUrl()}/api/agent/RemoveDocument`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ documentId }) });
    assertOk(res, 'RemoveDocument');
    return JSON.parse((await res.json()).documentsJson) as DocumentRow[];
  }

  static async setResearchDomains(domains: string[]): Promise<CapabilitiesSnapshot> {
    const res = await fetch(`${getBaseUrl()}/api/agent/SetResearchDomains`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ domains }) });
    assertOk(res, 'SetResearchDomains');
    return JSON.parse((await res.json()).capabilitiesJson) as CapabilitiesSnapshot;
  }

  static async listSchedules(): Promise<ScheduleRow[]> {
    if (localOnly()) return [];
    const res = await fetch(`${getBaseUrl()}/api/agent/ListSchedules()`, { method: 'GET' });
    assertOk(res, 'ListSchedules');
    return JSON.parse((await res.json()).schedulesJson) as ScheduleRow[];
  }

  static async pauseSchedule(scheduleId: string): Promise<ScheduleRow[]> {
    const res = await fetch(`${getBaseUrl()}/api/agent/PauseSchedule`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ scheduleId }) });
    assertOk(res, 'PauseSchedule');
    return JSON.parse((await res.json()).schedulesJson) as ScheduleRow[];
  }

  static async deleteSchedule(scheduleId: string): Promise<ScheduleRow[]> {
    const res = await fetch(`${getBaseUrl()}/api/agent/DeleteSchedule`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ scheduleId }) });
    assertOk(res, 'DeleteSchedule');
    return JSON.parse((await res.json()).schedulesJson) as ScheduleRow[];
  }

  static async checkAuditCompleteness(limit = 100): Promise<AuditCompletenessReport> {
    if (localOnly()) {
      return AuditCompletenessReportSchema.parse({
        checkedAt: new Date().toISOString(),
        totalRunsChecked: 4,
        completeRuns: 4,
        completenessRate: 1,
        gaps: [],
      });
    }
    const res = await fetch(`${getBaseUrl()}/api/agent/CheckAuditCompleteness(limit=${limit})`, {
      method: 'GET',
    });
    assertOk(res, 'CheckAuditCompleteness');
    const data = await res.json();
    return AuditCompletenessReportSchema.parse(JSON.parse(data.auditReportJson));
  }
}
