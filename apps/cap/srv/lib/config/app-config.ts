/**
 * AppConfig — the single, validated source of runtime configuration (G2-00).
 *
 * Every environment variable the backend reads is defined here once. Invalid or
 * missing values fail at startup (ConfigError) instead of silently falling back.
 * /health, the provider factory, the planner and the CORS middleware all read this
 * module, so what /health reports is what the code actually uses (finding F-06).
 *
 * Environment tiers:
 *   mock        synthetic data, mock AI. CI, demos, offline development.
 *   local       developer machine; synthetic data allowed.
 *   pilot       live pilot on BTP. Must be set explicitly.
 *   production  production. Synthetic providers are rejected.
 */
import { z } from 'zod';
import { ReferenceSchema } from '@sria/contracts';
import { parseAllowedHosts, invalidHostPatterns, hostMatchesAllowlist } from './egress.ts';
import { checkApprovalRecord, resolveApprovalPath } from './ai-approval.ts';
import { resolveAiApiKey, isLoopbackEndpoint, DEFAULT_AI_KEY_ALIAS } from './ai-key.ts';

export const ENVIRONMENT_TIERS = ['mock', 'local', 'pilot', 'production'] as const;
export type EnvironmentTier = (typeof ENVIRONMENT_TIERS)[number];

export class ConfigError extends Error {
  readonly problems: string[];
  constructor(problems: string[]) {
    super(`Invalid configuration:\n - ${problems.join('\n - ')}`);
    this.name = 'ConfigError';
    this.problems = problems;
  }
}

/** One Microsoft Fabric SQL endpoint. Non-secret only: the client secret is read from the secret source at connect time. */
const FabricEndpointSchema = z.object({
  host: z.string().regex(/^[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/, 'host name only: no scheme, port, path or credentials'),
  database: z.string().regex(/^[A-Za-z0-9_.-]{1,128}$/, 'database name'),
  tenantId: z.string().regex(/^[A-Za-z0-9.-]{1,100}$/, 'directory (tenant) id or domain'),
  clientId: z.string().regex(/^[A-Za-z0-9-]{1,100}$/, 'application (client) id'),
  /** Alias of the secret (see FABRIC_CRED__<ALIAS> or the managed secret store). Defaults to the endpoint alias. */
  credentialRef: ReferenceSchema.optional()
}).strict();
export type FabricEndpoint = z.infer<typeof FabricEndpointSchema>;

const EnvSchema = z.object({
  NODE_ENV: z.string().optional(),
  APP_ENV_TIER: z.enum(ENVIRONMENT_TIERS).optional(),
  // fabric / datasphere: G2-12 enterprise platforms. Datasphere is a fixture-only, labelled-not-live slot.
  FINANCE_DATA_PROVIDER: z.enum(['mock', 's4hana', 'fabric', 'datasphere']).default('mock'),
  FINANCE_S4HANA_DESTINATION_NAME: z.string().min(1).optional(),
  // mock = deterministic test double · replay = recorded answers (CI) · openai/anthropic = live adapters
  // (azure-openai and gemini-api are accepted names but have no adapter yet; startup fails clearly if selected)
  AI_RUNTIME_PROVIDER: z.enum(['mock', 'replay', 'openai', 'anthropic', 'azure-openai', 'gemini-api']).default('mock'),
  // Live providers refuse to start unless this is 'true' AND docs/ai/PROVIDER-APPROVAL.md records the approval (D-08/D-09)
  AI_PROVIDER_APPROVED: z.enum(['true', 'false']).default('false'),
  AI_REPLAY_FILE: z.string().min(1).optional(),
  // Model routing: a smaller model for goal parsing, a stronger one for planning. Falls back to AI_RUNTIME_MODEL.
  AI_MODEL_GOAL: z.string().min(1).optional(),
  AI_MODEL_PLANNER: z.string().min(1).optional(),
  AI_TIMEOUT_MS: z.coerce.number().int().min(500).max(120_000).default(20_000),
  AI_MAX_RETRIES: z.coerce.number().int().min(0).max(5).default(2),
  AI_MAX_TOKENS_PER_RUN: z.coerce.number().int().min(100).max(2_000_000).default(20_000),
  AI_MAX_TOKENS_PER_TENANT_DAY: z.coerce.number().int().min(100).max(100_000_000).default(500_000),
  // Cost estimate inputs (USD per million tokens). Default 0 = unknown; set from your provider's price list.
  AI_PRICE_IN_PER_MTOK: z.coerce.number().min(0).default(0),
  AI_PRICE_OUT_PER_MTOK: z.coerce.number().min(0).default(0),
  AGENT_GOAL: z.enum(['on', 'off']).default('on'),
  AGENT_RUNTIME: z.enum(['on', 'off']).default('on'),
  AGENT_INTERRUPTED_POLICY: z.enum(['resume', 'fail']).default('resume'),
  AGENT_MAX_CONCURRENT_PER_USER: z.coerce.number().int().min(1).max(20).default(2),
  AGENT_RATE_LIMIT_PER_MIN: z.coerce.number().int().min(1).max(600).default(30),
  // G2-07 Context, Memory & Compaction (retention defaults provisional pending D-13)
  CONTEXT_MEMORY: z.enum(['on', 'off']).default('on'),
  CONTEXT_RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).default(30),
  CONTEXT_SUMMARY_RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).default(30),
  PREFERENCE_RETENTION_DAYS: z.coerce.number().int().min(0).max(3650).default(0),
  CONTEXT_MAX_TOKENS: z.coerce.number().int().min(1500).max(32_000).default(6700),
  CONTEXT_COMPACT_AFTER_TURNS: z.coerce.number().int().min(2).max(50).default(4),
  CONTEXT_RECENT_TURNS: z.coerce.number().int().min(1).max(10).default(3),
  // G2-08 Policy Engine & Human-in-the-Loop Approvals (thresholds provisional pending D-14 / D-15)
  POLICY_ENGINE: z.enum(['on', 'off']).default('on'),
  POLICY_APPROVAL_TTL_MS: z.coerce.number().int().min(1000).max(86_400_000).default(900_000),
  POLICY_PLAN_PREVIEW_MAX_STEPS: z.coerce.number().int().min(1).max(20).default(3),
  POLICY_PLAN_PREVIEW_MAX_ENTITIES: z.coerce.number().int().min(1).max(20).default(2),
  POLICY_MAX_COST_USD: z.coerce.number().min(0.01).max(100).default(2.0),
  // G2-10 Quality, Observability, Cost Guardrails & SLO Targets (D-19 telemetry sink, D-20 SLO/cost caps)
  TELEMETRY_ENABLED: z.enum(['on', 'off']).default('on'),
  TELEMETRY_SINK: z.enum(['memory', 'console', 'ndjson', 'otlp_http', 'btp_cloud_logging']).default('memory'),
  TELEMETRY_ENDPOINT: z.string().url().optional(),
  COST_CAP_PER_RUN_USD: z.coerce.number().min(0.01).max(500).default(2.0),
  COST_CAP_TENANT_DAILY_USD: z.coerce.number().min(0.1).max(50_000).default(50.0),
  SLO_P50_LATENCY_MS: z.coerce.number().int().min(50).max(120_000).default(1500),
  SLO_P95_LATENCY_MS: z.coerce.number().int().min(100).max(300_000).default(5000),
  SLO_MAX_TOOL_ERROR_RATE: z.coerce.number().min(0).max(1).default(0.05),
  SLO_MIN_COMPLETION_RATE: z.coerce.number().min(0).max(1).default(0.9),
  EVAL_GATE_MODE: z.enum(['enforce', 'report_only']).default('enforce'),
  // G2-16: the key itself is NOT read here (never held in AppConfig). Only the alias is: the key is resolved from the secret source
  // when a provider is created (env var named by the alias, or the file of that name under SECRET_FILE_DIR).
  AI_RUNTIME_API_KEY_ALIAS: z.string().regex(/^[A-Za-z][A-Za-z0-9_.-]{0,99}$/, 'secret alias').default(DEFAULT_AI_KEY_ALIAS),
  // G2-16: path of the signed approval record (default docs/ai/PROVIDER-APPROVAL.md at the repository root); lets tests point at temp records
  AI_APPROVAL_RECORD: z.string().min(1).optional(),
  // G2-16: native tool calling for planning. Off until a model is measured to plan reliably with it.
  AI_TOOL_CALLING: z.enum(['on', 'off']).default('off'),
  /** G2-16b: allow a live model to answer non-finance conversation (no tools, no SAP data). Unset = on for mock/local tiers, off for pilot/production. */
  AI_GENERAL_CHAT: z.enum(['on', 'off']).optional(),
  /** G2-17: run independent pure read steps of a plan concurrently (off by default; forced sequential when off) */
  AI_PARALLEL_STEPS: z.enum(['on', 'off']).optional(),
  /** G2-17: start the recurring-task timer in the host (off by default; schedules never fire on their own otherwise) */
  AI_SCHEDULER: z.enum(['on', 'off']).optional(),
  AI_PARALLEL_MAX: z.coerce.number().int().min(1).max(8).default(4),
  // G2-16: structured-output repair attempts after the first answer fails validation (never silent; counted in the usage record)
  AI_MAX_REPAIRS: z.coerce.number().int().min(0).max(2).default(1),
  AI_RUNTIME_ENDPOINT: z.string().url().optional(),
  AI_RUNTIME_MODEL: z.string().min(1).optional(),
  CORS_ALLOWED_ORIGINS: z.string().optional(),
  SEMANTIC_LAYER: z.enum(['on', 'off']).default('on'),
  DATA_PRODUCT: z.enum(['on', 'off']).default('on'),
  DP_MAX_ENTITIES: z.coerce.number().int().min(1).max(100).default(10),
  DP_MAX_PERIODS: z.coerce.number().int().min(1).max(16).default(16),
  DP_MAX_ROWS: z.coerce.number().int().min(1).max(1_000_000).default(50_000),
  DP_TIMEOUT_MS: z.coerce.number().int().min(100).max(120_000).default(10_000),
  // G2-03 S/4HANA adapter. All values are candidates until confirmed against the real system's $metadata.
  S4_SERVICE_ROOT: z.string().regex(/^\/[A-Za-z0-9_\-\/.]+$/, 'must be a URL path starting with /').default('/sap/opu/odata/sap/API_JOURNALENTRYITEMBASIC_SRV'),
  S4_ENTITY_SET: z.string().regex(/^[A-Za-z0-9_]+$/).default('A_JournalEntryItemBasic'),
  S4_LEDGER: z.string().regex(/^[A-Za-z0-9]{1,4}$/, 'ledger code, 1-4 characters').default('0L'),
  S4_AMOUNT_CONVENTION: z.enum(['INDICATOR', 'SIGNED_DEBIT_POSITIVE']).default('INDICATOR'),
  S4_REVENUE_ACCOUNTS: z.string().regex(/^\d{1,10}-\d{1,10}(,\d{1,10}-\d{1,10})*$/).default('400000-499999'),
  S4_EXPENSE_ACCOUNTS: z.string().regex(/^\d{1,10}-\d{1,10}(,\d{1,10}-\d{1,10})*$/).default('500000-699999'),
  // ---- G2-12: Microsoft Fabric lakehouse (gold layer). No secret is ever read here. ----
  // JSON object: { "<endpointRef>": { host, database, tenantId, clientId, credentialRef? } }
  FABRIC_ENDPOINTS: z.string().optional(),
  FABRIC_DEFAULT_ENDPOINT: z.string().regex(/^[A-Za-z][A-Za-z0-9_.-]{0,99}$/).default('default'),
  // Egress allowlist (exact hosts or *.suffix). REQUIRED when any endpoint is configured; empty means nothing is allowed.
  FABRIC_ALLOWED_HOSTS: z.string().optional(),
  // Operator attestation that live conformance evidence exists (docs/data/FABRIC-FIELD-EVIDENCE.md). Pilot/production refuse an unverified fabric provider.
  FABRIC_VERIFIED: z.enum(['true', 'false']).default('false'),
  // CANDIDATE until fabric-discover evidence confirms it; allowlisted at startup, never taken from a request.
  FABRIC_GOLD_VIEW: z.string().regex(/^[a-z][a-z0-9_]{0,40}(\.[a-z][a-z0-9_]{0,60})?$/, 'schema.view or view, lowercase letters, digits, underscore').default('gold.fin_journal_line'),
  // CANDIDATE: the audience commonly used for the Fabric / Azure SQL endpoint; confirm against the live evidence.
  FABRIC_TOKEN_SCOPE: z.string().regex(/^https:\/\/[A-Za-z0-9./-]+\/\.default$/).default('https://database.windows.net/.default'),
  // G2-13: the plan view (budget / forecast / scenario) and whether connections may serve plan versions by default. Off until a plan source is verified (D-28).
  FABRIC_PLAN_VIEW: z.string().regex(/^[a-z][a-z0-9_]{0,40}(\.[a-z][a-z0-9_]{0,60})?$/, 'schema.view or view, lowercase letters, digits, underscore').default('gold.fin_plan_line'),
  FABRIC_PLAN_VERSIONS: z.enum(['on', 'off']).default('off'),
  FABRIC_BALANCE_CHECK: z.enum(['on', 'off']).default('off'),
  FABRIC_BAD_ROW_POLICY: z.enum(['flag', 'refuse']).default('flag'),
  // Datasphere is NOT live: 'on' enables the fixture-backed slot in mock/local tiers only.
  DATASPHERE_SLOT: z.enum(['on', 'off']).default('off'),
  // G2-14: embedded BI. OFF by default: link-out always works. 'stub' is a development stand-in that mints NON-Power-BI tokens
  // and is refused in pilot/production; a real provider needs verified capacity (decision D-24).
  BI_EMBED: z.enum(['on', 'off']).default('off'),
  BI_EMBED_PROVIDER: z.enum(['stub']).default('stub'),
  BI_EMBED_TTL_SECONDS: z.coerce.number().int().min(30).max(600).default(300),
  // G2-15: where platform credentials and the telemetry token are read from. 'env' is for developer machines (a pilot/production tier
  // refuses it unless SECRET_ENV_EXCEPTION=true records an explicit exception); 'file' reads files that a managed secret store mounts
  // (one file per alias), re-read on every use so a rotation needs no restart.
  SECRET_SOURCE: z.enum(['env', 'file']).default('env'),
  SECRET_FILE_DIR: z.string().min(1).optional(),
  SECRET_ENV_EXCEPTION: z.enum(['true', 'false']).default('false'),
  // Alias of the secret holding the bearer token for the OTLP endpoint (optional; the endpoint may be authenticated at the network level).
  TELEMETRY_AUTH_REF: z.string().regex(/^[A-Za-z][A-Za-z0-9_.-]{0,99}$/).optional()
});

export interface AppConfig {
  nodeEnv: string;
  tier: EnvironmentTier;
  financeProvider: 'mock' | 's4hana' | 'fabric' | 'datasphere';
  s4DestinationName?: string;
  /** G2-12: Fabric lakehouse settings. Contains NO secrets (the client secret is read by the secret source at connect time). */
  fabric: {
    endpoints: Record<string, FabricEndpoint>;
    defaultEndpoint: string;
    allowedHosts: string[];
    verified: boolean;
    goldView: string;
    planView: string;
    planVersions: boolean;
    tokenScope: string;
    balanceCheck: boolean;
    badRowPolicy: 'flag' | 'refuse';
  };
  /** G2-12: fixture-backed Datasphere slot (never live). */
  datasphereSlot: boolean;
  /** G2-14: embedded BI capability (off by default; link-out does not depend on it). */
  biEmbed: { enabled: boolean; provider: 'stub'; ttlSeconds: number };
  aiProvider: 'mock' | 'replay' | 'openai' | 'anthropic' | 'azure-openai' | 'gemini-api';
  /** G2-16: alias under which the live provider key is looked up in the secret source. The key itself is never held here. */
  aiKeyAlias: string;
  /** G2-16: true when a key is not required (self-hosted model on a loopback endpoint in the mock/local tiers) */
  aiKeyOptional: boolean;
  /** G2-16: state of docs/ai/PROVIDER-APPROVAL.md as read at load time (read-only; people sign it, code never does) */
  aiApproval: { path: string; complete: boolean; problems: string[] };
  aiEndpoint?: string;
  aiModel?: string;
  /** G2-04 */
  aiApproved: boolean;
  /** 'live' only for a real provider; mock and replay are never live */
  aiMode: 'mock' | 'replay' | 'live';
  aiReplayFile?: string;
  aiModels: { goal?: string; planner?: string };
  ai: { generalChat: boolean; scheduler: boolean; parallelSteps: boolean; parallelMax: number; toolCalling: boolean; maxRepairs: number; timeoutMs: number; maxRetries: number; maxTokensPerRun: number; maxTokensPerTenantDay: number; priceInPerMTok: number; priceOutPerMTok: number };
  /** AgentGoal understanding (G2-04); 'off' keeps the legacy keyword-intent path */
  agentGoal: boolean;
  /** Plan-Act-Observe agent runtime (G2-05); 'off' delegates back to legacy orchestrator */
  agentRuntime: boolean;
  /** Decision D-10: 'resume' resumes retry-safe steps at boundary; 'fail' marks FAILED(INTERRUPTED) */
  agentInterruptedPolicy: 'resume' | 'fail';
  agentMaxConcurrentPerUser: number;
  agentRateLimitPerMin: number;
  /** G2-07: Context, Memory & Compaction ('off' = stateless single-turn rollback switch) */
  contextMemory: boolean;
  context: {
    retentionDays: number;
    summaryRetentionDays: number;
    preferenceRetentionDays: number;
    maxTokens: number;
    compactAfterTurns: number;
    recentTurns: number;
  };
  /** G2-08: Policy Engine & HITL Approvals */
  policyEngine: boolean;
  policy: {
    approvalTtlMs: number;
    planPreviewMaxSteps: number;
    planPreviewMaxEntities: number;
    maxCostUsd: number;
  };
  /** G2-10: Telemetry, Cost Caps & SLOs (D-19 / D-20) */
  telemetryEnabled: boolean;
  telemetry: {
    sink: 'memory' | 'console' | 'ndjson' | 'otlp_http' | 'btp_cloud_logging';
    endpoint?: string;
    authRef?: string;
    costCapPerRunUsd: number;
    costCapTenantDailyUsd: number;
    sloP50LatencyMs: number;
    sloP95LatencyMs: number;
    sloMaxToolErrorRate: number;
    sloMinCompletionRate: number;
    evalGateMode: 'enforce' | 'report_only';
  };
  /** G2-15: secret source (never the secrets themselves). */
  secrets: { source: 'env' | 'file'; fileDir?: string; envException: boolean };
  corsAllowedOrigins: string[];
  /** G2-01: semantic layer drives gate and formulas; 'off' = legacy hard-coded catalog (rollback). */
  semanticLayer: boolean;
  /** G2-02: tools read through the FinancialPerformance data product; 'off' = legacy provider path (rollback). */
  dataProduct: boolean;
  /** G2-02 retrieval bounds: queries beyond them are rejected, never silently cut short. */
  bounds: { maxEntities: number; maxPeriods: number; maxRows: number; timeoutMs: number };
  /** G2-03: S/4HANA adapter settings (candidates until confirmed from the real system's metadata). */
  s4: { serviceRoot: string; entitySet: string; ledger: string; amountConvention: 'INDICATOR' | 'SIGNED_DEBIT_POSITIVE'; revenueAccounts: string; expenseAccounts: string };
  /** true when answers are built from synthetic data or the mock model */
  isSynthetic: boolean;
}

const LOCAL_ORIGINS = ['http://localhost:5173', 'http://127.0.0.1:5173'];

export function loadConfig(env: Record<string, string | undefined> = process.env): AppConfig {
  const problems: string[] = [];
  // Treat empty strings as unset so a blank .env line cannot silently change behaviour.
  const cleaned: Record<string, string | undefined> = {};
  for (const k of Object.keys(EnvSchema.shape)) cleaned[k] = env[k] === '' ? undefined : env[k];

  const parsed = EnvSchema.safeParse(cleaned);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) problems.push(`${issue.path.join('.')}: ${issue.message}`);
    throw new ConfigError(problems);
  }
  const e = parsed.data;
  const nodeEnv = e.NODE_ENV ?? 'development';

  if (nodeEnv === 'production' && !e.APP_ENV_TIER) {
    problems.push('APP_ENV_TIER must be set explicitly (pilot or production) when NODE_ENV=production');
  }
  const tier: EnvironmentTier = e.APP_ENV_TIER ?? 'local';

  if (nodeEnv === 'production' && (tier === 'mock' || tier === 'local')) {
    problems.push(`APP_ENV_TIER=${tier} is not allowed when NODE_ENV=production`);
  }
  if (tier === 'production' && (e.FINANCE_DATA_PROVIDER === 'mock' || e.AI_RUNTIME_PROVIDER === 'mock')) {
    problems.push('APP_ENV_TIER=production cannot use the mock finance provider or the mock AI provider');
  }
  if (e.FINANCE_DATA_PROVIDER === 's4hana' && !e.FINANCE_S4HANA_DESTINATION_NAME) {
    problems.push('FINANCE_S4HANA_DESTINATION_NAME is required when FINANCE_DATA_PROVIDER=s4hana');
  }
  // ---- G2-12 platform rules ----
  const fabricEndpoints: Record<string, FabricEndpoint> = {};
  if (e.FABRIC_ENDPOINTS) {
    let raw: unknown;
    try { raw = JSON.parse(e.FABRIC_ENDPOINTS); } catch { raw = undefined; problems.push('FABRIC_ENDPOINTS is not valid JSON (expected an object of endpoint aliases; not echoed because it may contain sensitive text)'); }
    if (raw !== undefined) {
      const parsedEndpoints = z.record(z.string().regex(/^[A-Za-z][A-Za-z0-9_.-]{0,99}$/, 'endpoint alias'), FabricEndpointSchema).safeParse(raw);
      if (!parsedEndpoints.success) {
        // paths and messages only: never the offending values
        for (const issue of parsedEndpoints.error.issues) problems.push(`FABRIC_ENDPOINTS.${issue.path.join('.')}: ${issue.message}`);
      } else Object.assign(fabricEndpoints, parsedEndpoints.data);
    }
  }
  const allowedHosts = parseAllowedHosts(e.FABRIC_ALLOWED_HOSTS);
  const badPatterns = invalidHostPatterns(allowedHosts);
  if (badPatterns.length) problems.push(`FABRIC_ALLOWED_HOSTS has invalid entries (exact host names or *.suffix only): ${badPatterns.join(', ')}`);
  for (const [alias, ep] of Object.entries(fabricEndpoints)) {
    if (!hostMatchesAllowlist(ep.host, allowedHosts)) problems.push(`FABRIC_ENDPOINTS.${alias}.host is not covered by FABRIC_ALLOWED_HOSTS (egress allowlist); list the host or a *.suffix pattern explicitly`);
  }
  if ((e.FINANCE_DATA_PROVIDER === 'fabric' || e.FINANCE_DATA_PROVIDER === 'datasphere') && e.DATA_PRODUCT !== 'on') {
    problems.push(`FINANCE_DATA_PROVIDER=${e.FINANCE_DATA_PROVIDER} requires DATA_PRODUCT=on (platform sources are served only by the data product)`);
  }
  if (e.FINANCE_DATA_PROVIDER === 'fabric') {
    if (!fabricEndpoints[e.FABRIC_DEFAULT_ENDPOINT]) problems.push(`FINANCE_DATA_PROVIDER=fabric requires FABRIC_ENDPOINTS to define the endpoint "${e.FABRIC_DEFAULT_ENDPOINT}" (FABRIC_DEFAULT_ENDPOINT)`);
    if ((tier === 'pilot' || tier === 'production') && e.FABRIC_VERIFIED !== 'true') {
      problems.push(`APP_ENV_TIER=${tier} cannot use an unverified fabric provider: complete the live checks in docs/data/FABRIC-FIELD-EVIDENCE.md, then set FABRIC_VERIFIED=true`);
    }
  }
  if (e.BI_EMBED === 'on' && (tier === 'pilot' || tier === 'production') && e.BI_EMBED_PROVIDER === 'stub') {
    problems.push(`APP_ENV_TIER=${tier} cannot enable BI_EMBED with the stub provider: it mints stand-in tokens, not Power BI tokens`);
  }
  if (e.FINANCE_DATA_PROVIDER === 'datasphere') {
    if (tier === 'pilot' || tier === 'production') problems.push(`APP_ENV_TIER=${tier} cannot use the datasphere provider: it is a fixture-only slot and is not live`);
    if (e.DATASPHERE_SLOT !== 'on') problems.push('FINANCE_DATA_PROVIDER=datasphere requires DATASPHERE_SLOT=on (a fixture-backed slot, labelled not live)');
  }
  const p = e.AI_RUNTIME_PROVIDER;
  const isLive = p !== 'mock' && p !== 'replay';
  const aiApproval = { path: resolveApprovalPath(e.AI_APPROVAL_RECORD), complete: false, problems: [] as string[] };
  { const chk = checkApprovalRecord(aiApproval.path); aiApproval.complete = chk.complete; aiApproval.problems = chk.problems; }
  // A self-hosted model on this machine needs no key in the mock/local tiers; anything else does.
  const aiKeyOptional = isLive && (tier === 'mock' || tier === 'local') && isLoopbackEndpoint(e.AI_RUNTIME_ENDPOINT);
  if (isLive) {
    if (p === 'azure-openai' || p === 'gemini-api') problems.push(`AI_RUNTIME_PROVIDER=${p} has no adapter yet; use 'openai' (any OpenAI-compatible endpoint) or 'anthropic'`);
    if (e.AI_PROVIDER_APPROVED !== 'true') problems.push(`AI_RUNTIME_PROVIDER=${p} is a live provider and may not start until it is approved: record the approval in docs/ai/PROVIDER-APPROVAL.md, then set AI_PROVIDER_APPROVED=true`);
    if (e.AI_PROVIDER_APPROVED === 'true' && !aiApproval.complete) {
      problems.push(`AI_PROVIDER_APPROVED=true but the approval record is not complete (${aiApproval.problems.join('; ')}): a person must complete and sign docs/ai/PROVIDER-APPROVAL.md first`);
    }
    // Presence check only: the value is not kept (the key is resolved again, lazily, when the provider is created).
    if (!aiKeyOptional && !resolveAiApiKey({ secrets: { source: e.SECRET_SOURCE, fileDir: e.SECRET_FILE_DIR }, aiKeyAlias: e.AI_RUNTIME_API_KEY_ALIAS }, env)) {
      problems.push(`The AI provider key is required when AI_RUNTIME_PROVIDER=${p}: provide it in the secret source under the alias ${e.AI_RUNTIME_API_KEY_ALIAS} (never in git)`);
    }
    if (e.AI_RUNTIME_ENDPOINT && (tier === 'pilot' || tier === 'production') && new URL(e.AI_RUNTIME_ENDPOINT).protocol !== 'https:') {
      problems.push(`APP_ENV_TIER=${tier} requires an https AI_RUNTIME_ENDPOINT`);
    }
    if (p === 'openai' && !e.AI_RUNTIME_ENDPOINT) problems.push('AI_RUNTIME_ENDPOINT is required for AI_RUNTIME_PROVIDER=openai (for example your provider base URL ending in /v1)');
    // USD caps need a price to mean anything: with both prices 0 every call costs "$0" and the caps could never fire.
    if (!isLoopbackEndpoint(e.AI_RUNTIME_ENDPOINT) && e.AI_PRICE_IN_PER_MTOK === 0 && e.AI_PRICE_OUT_PER_MTOK === 0) {
      problems.push('AI_PRICE_IN_PER_MTOK and AI_PRICE_OUT_PER_MTOK are both 0 for a live provider: the USD cost caps (COST_CAP_PER_RUN_USD, COST_CAP_TENANT_DAILY_USD) would never fire and cost would read as free; set the prices from your provider price list');
    }
    if (!(e.AI_MODEL_GOAL ?? e.AI_RUNTIME_MODEL)) problems.push('AI_RUNTIME_MODEL (or AI_MODEL_GOAL) is required for a live provider; no model is chosen by default');
  }
  if (p === 'replay' && !e.AI_REPLAY_FILE) problems.push('AI_REPLAY_FILE is required when AI_RUNTIME_PROVIDER=replay');
  if (tier === 'production' && p === 'replay') problems.push('APP_ENV_TIER=production cannot use the replay AI provider');
  if ((e.TELEMETRY_SINK === 'otlp_http' || e.TELEMETRY_SINK === 'btp_cloud_logging') && !e.TELEMETRY_ENDPOINT) {
    problems.push(`TELEMETRY_ENDPOINT is required when TELEMETRY_SINK=${e.TELEMETRY_SINK}`);
  }
  // G2-15 secret handling and telemetry transport rules
  if (e.SECRET_SOURCE === 'file' && !e.SECRET_FILE_DIR) problems.push('SECRET_FILE_DIR is required when SECRET_SOURCE=file');
  // Applies only when something actually needs a platform credential (a lakehouse endpoint or an authenticated telemetry endpoint).
  const needsPlatformSecret = Object.keys(fabricEndpoints).length > 0 || Boolean(e.TELEMETRY_AUTH_REF) || (isLive && !aiKeyOptional);
  if ((tier === 'pilot' || tier === 'production') && e.SECRET_SOURCE === 'env' && e.SECRET_ENV_EXCEPTION !== 'true' && needsPlatformSecret) {
    problems.push(`APP_ENV_TIER=${tier} cannot read platform credentials from environment variables: use SECRET_SOURCE=file with a managed secret store mount, or record an explicit exception with SECRET_ENV_EXCEPTION=true`);
  }
  if (e.TELEMETRY_SINK === 'otlp_http' && e.TELEMETRY_ENDPOINT) {
    const u = new URL(e.TELEMETRY_ENDPOINT);
    if (u.username || u.password) problems.push('TELEMETRY_ENDPOINT must not contain credentials: use TELEMETRY_AUTH_REF');
    if ((tier === 'pilot' || tier === 'production') && u.protocol !== 'https:') problems.push(`APP_ENV_TIER=${tier} requires an https TELEMETRY_ENDPOINT`);
  }
  if (e.TELEMETRY_AUTH_REF && e.TELEMETRY_SINK !== 'otlp_http') problems.push('TELEMETRY_AUTH_REF is only used with TELEMETRY_SINK=otlp_http');
  if (problems.length) throw new ConfigError(problems);

  let corsAllowedOrigins: string[];
  if (e.CORS_ALLOWED_ORIGINS !== undefined) {
    corsAllowedOrigins = e.CORS_ALLOWED_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean);
    if (corsAllowedOrigins.includes('*')) {
      throw new ConfigError(['CORS_ALLOWED_ORIGINS must list explicit origins; "*" is not allowed']);
    }
  } else {
    corsAllowedOrigins = tier === 'mock' || tier === 'local' ? LOCAL_ORIGINS : [];
  }

  return {
    nodeEnv,
    tier,
    financeProvider: e.FINANCE_DATA_PROVIDER,
    s4DestinationName: e.FINANCE_S4HANA_DESTINATION_NAME,
    fabric: {
      endpoints: fabricEndpoints, defaultEndpoint: e.FABRIC_DEFAULT_ENDPOINT, allowedHosts, verified: e.FABRIC_VERIFIED === 'true',
      goldView: e.FABRIC_GOLD_VIEW, planView: e.FABRIC_PLAN_VIEW, planVersions: e.FABRIC_PLAN_VERSIONS === 'on', tokenScope: e.FABRIC_TOKEN_SCOPE, balanceCheck: e.FABRIC_BALANCE_CHECK === 'on', badRowPolicy: e.FABRIC_BAD_ROW_POLICY
    },
    datasphereSlot: e.DATASPHERE_SLOT === 'on',
    biEmbed: { enabled: e.BI_EMBED === 'on', provider: e.BI_EMBED_PROVIDER, ttlSeconds: e.BI_EMBED_TTL_SECONDS },
    aiProvider: e.AI_RUNTIME_PROVIDER,
    aiKeyAlias: e.AI_RUNTIME_API_KEY_ALIAS,
    aiKeyOptional,
    aiApproval,
    aiEndpoint: e.AI_RUNTIME_ENDPOINT,
    aiModel: e.AI_RUNTIME_MODEL,
    aiApproved: e.AI_PROVIDER_APPROVED === 'true',
    aiMode: isLive ? 'live' : p,
    aiReplayFile: e.AI_REPLAY_FILE,
    aiModels: { goal: e.AI_MODEL_GOAL ?? e.AI_RUNTIME_MODEL, planner: e.AI_MODEL_PLANNER ?? e.AI_RUNTIME_MODEL },
    ai: { scheduler: e.AI_SCHEDULER === 'on', parallelSteps: e.AI_PARALLEL_STEPS === 'on', parallelMax: e.AI_PARALLEL_MAX, generalChat: e.AI_GENERAL_CHAT ? e.AI_GENERAL_CHAT === 'on' : (tier === 'mock' || tier === 'local'), toolCalling: e.AI_TOOL_CALLING === 'on', maxRepairs: e.AI_MAX_REPAIRS, timeoutMs: e.AI_TIMEOUT_MS, maxRetries: e.AI_MAX_RETRIES, maxTokensPerRun: e.AI_MAX_TOKENS_PER_RUN, maxTokensPerTenantDay: e.AI_MAX_TOKENS_PER_TENANT_DAY, priceInPerMTok: e.AI_PRICE_IN_PER_MTOK, priceOutPerMTok: e.AI_PRICE_OUT_PER_MTOK },
    agentGoal: e.AGENT_GOAL === 'on',
    agentRuntime: e.AGENT_RUNTIME === 'on',
    agentInterruptedPolicy: e.AGENT_INTERRUPTED_POLICY,
    agentMaxConcurrentPerUser: e.AGENT_MAX_CONCURRENT_PER_USER,
    agentRateLimitPerMin: e.AGENT_RATE_LIMIT_PER_MIN,
    contextMemory: e.CONTEXT_MEMORY === 'on',
    context: {
      retentionDays: e.CONTEXT_RETENTION_DAYS,
      summaryRetentionDays: e.CONTEXT_SUMMARY_RETENTION_DAYS,
      preferenceRetentionDays: e.PREFERENCE_RETENTION_DAYS,
      maxTokens: e.CONTEXT_MAX_TOKENS,
      compactAfterTurns: e.CONTEXT_COMPACT_AFTER_TURNS,
      recentTurns: e.CONTEXT_RECENT_TURNS
    },
    policyEngine: e.POLICY_ENGINE === 'on',
    policy: {
      approvalTtlMs: e.POLICY_APPROVAL_TTL_MS,
      planPreviewMaxSteps: e.POLICY_PLAN_PREVIEW_MAX_STEPS,
      planPreviewMaxEntities: e.POLICY_PLAN_PREVIEW_MAX_ENTITIES,
      maxCostUsd: e.POLICY_MAX_COST_USD
    },
    telemetryEnabled: e.TELEMETRY_ENABLED === 'on',
    telemetry: {
      sink: e.TELEMETRY_SINK,
      endpoint: e.TELEMETRY_ENDPOINT,
      authRef: e.TELEMETRY_AUTH_REF,
      costCapPerRunUsd: e.COST_CAP_PER_RUN_USD,
      costCapTenantDailyUsd: e.COST_CAP_TENANT_DAILY_USD,
      sloP50LatencyMs: e.SLO_P50_LATENCY_MS,
      sloP95LatencyMs: e.SLO_P95_LATENCY_MS,
      sloMaxToolErrorRate: e.SLO_MAX_TOOL_ERROR_RATE,
      sloMinCompletionRate: e.SLO_MIN_COMPLETION_RATE,
      evalGateMode: e.EVAL_GATE_MODE
    },
    secrets: { source: e.SECRET_SOURCE, fileDir: e.SECRET_FILE_DIR, envException: e.SECRET_ENV_EXCEPTION === 'true' },
    corsAllowedOrigins,
    semanticLayer: e.SEMANTIC_LAYER === 'on',
    dataProduct: e.DATA_PRODUCT === 'on',
    s4: { serviceRoot: e.S4_SERVICE_ROOT, entitySet: e.S4_ENTITY_SET, ledger: e.S4_LEDGER, amountConvention: e.S4_AMOUNT_CONVENTION, revenueAccounts: e.S4_REVENUE_ACCOUNTS, expenseAccounts: e.S4_EXPENSE_ACCOUNTS },
    bounds: { maxEntities: e.DP_MAX_ENTITIES, maxPeriods: e.DP_MAX_PERIODS, maxRows: e.DP_MAX_ROWS, timeoutMs: e.DP_TIMEOUT_MS },
    isSynthetic: e.FINANCE_DATA_PROVIDER === 'mock' || e.FINANCE_DATA_PROVIDER === 'datasphere' || !isLive
  };
}

let cached: AppConfig | null = null;

/** Validated configuration, loaded once per process. */
export function getConfig(): AppConfig {
  if (!cached) cached = loadConfig();
  return cached;
}

/** @internal tests only */
export function resetConfig(): void {
  cached = null;
}
