/**
 * Context, Memory & Compaction Contracts (G2-07, §10, Decisions D-13 & D-18).
 *
 * Principle: "Carry what matters, compact what doesn't, persist almost nothing sensitive."
 * Raw financial ledger rows, full tool outputs, credentials, and cross-tenant/cross-user
 * data are NEVER stored in conversation history, summaries, or user preferences.
 */
import { z } from 'zod';
import { PeriodSchema, TaskTypeEnum } from './agent-goal.js';

export const CONTEXT_SECTION_NAMES = [
  'system_policy',
  'user_role',
  'workspace',
  'active_task_state',
  'compacted_summary',
  'recent_turns',
  'retrieved_definitions',
  'tool_result_digests'
] as const;

export const ContextSectionNameEnum = z.enum(CONTEXT_SECTION_NAMES);
export type ContextSectionName = z.infer<typeof ContextSectionNameEnum>;

export const DEFAULT_SECTION_BUDGETS: Record<ContextSectionName, number> = {
  system_policy: 1200,
  user_role: 300,
  workspace: 400,
  active_task_state: 600,
  compacted_summary: 1100,
  recent_turns: 900,
  retrieved_definitions: 700,
  tool_result_digests: 1500
};

export const DEFAULT_TOTAL_CONTEXT_BUDGET = 6700;

export const SectionBudgetSchema = z.object({
  system_policy: z.number().int().min(100).max(8000).default(DEFAULT_SECTION_BUDGETS.system_policy),
  user_role: z.number().int().min(50).max(2000).default(DEFAULT_SECTION_BUDGETS.user_role),
  workspace: z.number().int().min(50).max(2000).default(DEFAULT_SECTION_BUDGETS.workspace),
  active_task_state: z.number().int().min(100).max(4000).default(DEFAULT_SECTION_BUDGETS.active_task_state),
  compacted_summary: z.number().int().min(100).max(4000).default(DEFAULT_SECTION_BUDGETS.compacted_summary),
  recent_turns: z.number().int().min(100).max(6000).default(DEFAULT_SECTION_BUDGETS.recent_turns),
  retrieved_definitions: z.number().int().min(50).max(4000).default(DEFAULT_SECTION_BUDGETS.retrieved_definitions),
  tool_result_digests: z.number().int().min(100).max(6000).default(DEFAULT_SECTION_BUDGETS.tool_result_digests)
}).strict();
export type SectionBudgets = z.infer<typeof SectionBudgetSchema>;

/**
 * Provisional preference key whitelist pending D-18 Finance confirmation.
 * Writes outside this whitelist are unconditionally rejected.
 */
export const PREFERENCE_KEYS = [
  'defaultCompanyCode',
  'defaultFiscalYear',
  'preferredChartStyle',
  'preferredLanguage'
] as const;

export const PreferenceKeyEnum = z.enum(PREFERENCE_KEYS);
export type PreferenceKey = z.infer<typeof PreferenceKeyEnum>;

export interface PreferenceMetadata {
  key: PreferenceKey;
  label: string;
  description: string;
  provisionalAwaitingD18: boolean;
  allowedValues?: readonly string[];
  patternDescription: string;
}

export const PREFERENCE_WHITELIST_META: Record<PreferenceKey, PreferenceMetadata> = {
  defaultCompanyCode: {
    key: 'defaultCompanyCode',
    label: 'Default Company Code',
    description: 'Preferred company code when omitted in a request (shown as an assumption).',
    provisionalAwaitingD18: true,
    patternDescription: '1-10 alphanumeric characters (e.g. 1000, 2000)'
  },
  defaultFiscalYear: {
    key: 'defaultFiscalYear',
    label: 'Default Fiscal Year',
    description: 'Preferred fiscal year when omitted in a request (shown as an assumption).',
    provisionalAwaitingD18: true,
    patternDescription: '4-digit year between 2020 and 2035'
  },
  preferredChartStyle: {
    key: 'preferredChartStyle',
    label: 'Preferred Chart Style',
    description: 'Default visual chart representation on generated dashboards.',
    provisionalAwaitingD18: true,
    allowedValues: ['bar', 'line', 'area', 'donut'],
    patternDescription: 'bar | line | area | donut'
  },
  preferredLanguage: {
    key: 'preferredLanguage',
    label: 'Preferred Language',
    description: 'Preferred UI and narrative response language code.',
    provisionalAwaitingD18: true,
    allowedValues: ['en', 'de', 'fr', 'es'],
    patternDescription: 'en | de | fr | es'
  }
};

export function validatePreferenceValue(key: PreferenceKey, rawValue: string): { valid: boolean; normalized?: string; error?: string } {
  const val = (rawValue ?? '').trim();
  if (!val || val.length > 64) {
    return { valid: false, error: 'Preference value must be between 1 and 64 characters.' };
  }
  switch (key) {
    case 'defaultCompanyCode':
      if (!/^[A-Za-z0-9_]{1,10}$/.test(val)) {
        return { valid: false, error: 'defaultCompanyCode must match ^[A-Za-z0-9_]{1,10}$.' };
      }
      return { valid: true, normalized: val.toUpperCase() };
    case 'defaultFiscalYear': {
      if (!/^20[2-3]\d$/.test(val)) {
        return { valid: false, error: 'defaultFiscalYear must be a 4-digit year between 2020 and 2039.' };
      }
      return { valid: true, normalized: val };
    }
    case 'preferredChartStyle': {
      const low = val.toLowerCase();
      if (!['bar', 'line', 'area', 'donut'].includes(low)) {
        return { valid: false, error: 'preferredChartStyle must be one of: bar, line, area, donut.' };
      }
      return { valid: true, normalized: low };
    }
    case 'preferredLanguage': {
      const low = val.toLowerCase();
      if (!['en', 'de', 'fr', 'es'].includes(low)) {
        return { valid: false, error: 'preferredLanguage must be one of: en, de, fr, es.' };
      }
      return { valid: true, normalized: low };
    }
  }
}

export const PinnedFactKindEnum = z.enum([
  'entity',
  'period',
  'metric',
  'currency',
  'dimension',
  'approval',
  'preference',
  'decision'
]);
export type PinnedFactKind = z.infer<typeof PinnedFactKindEnum>;

export const PinnedFactSchema = z.object({
  kind: PinnedFactKindEnum,
  key: z.string().min(1).max(60),
  value: z.string().min(1).max(120),
  pinnedAt: z.string().min(1).max(40)
}).strict();
export type PinnedFact = z.infer<typeof PinnedFactSchema>;

export const TaskStateSchema = z.object({
  conversationId: z.string().max(64).optional(),
  lastTaskType: TaskTypeEnum.nullable().default(null),
  entities: z.array(z.string().regex(/^[A-Za-z0-9_]{1,10}$/)).max(10).default([]),
  period: PeriodSchema.default({ fiscalYear: null, periodFrom: null, periodTo: null }),
  comparisonPeriod: PeriodSchema.nullable().default(null),
  metrics: z.array(z.string().regex(/^[a-z][a-z0-9_]{1,49}$/)).max(20).default([]),
  dimensions: z.array(z.string().regex(/^[a-z][a-z0-9_]{1,49}$/)).max(5).default([]),
  currency: z.string().max(10).nullable().default(null),
  pendingClarifications: z.array(z.object({
    parameter: z.string().max(40),
    question: z.string().max(240)
  }).strict()).max(6).default([]),
  activeDashboardId: z.string().max(80).nullable().default(null),
  activeRunId: z.string().max(80).nullable().default(null),
  pinnedFacts: z.array(PinnedFactSchema).max(40).default([]),
  updatedAt: z.string()
}).strict();
export type TaskState = z.infer<typeof TaskStateSchema>;

export const ArtifactRefSchema = z.object({
  kind: z.enum(['run', 'dashboard', 'comparison', 'variance', 'report', 'trend']),
  id: z.string().min(1).max(80),
  label: z.string().min(1).max(120)
}).strict();
export type ArtifactRef = z.infer<typeof ArtifactRefSchema>;

export const StructuredSummarySchema = z.object({
  summaryVersion: z.literal('1'),
  fromTurn: z.number().int().positive(),
  toTurn: z.number().int().positive(),
  goals: z.array(z.string().min(1).max(160)).max(15),
  confirmedParameters: z.object({
    entities: z.array(z.string().max(16)).max(10),
    metrics: z.array(z.string().max(50)).max(20),
    fiscalYears: z.array(z.number().int().min(2000).max(2100)).max(10),
    periods: z.array(z.string().max(16)).max(16),
    dimensions: z.array(z.string().max(40)).max(8),
    currency: z.string().max(10).nullable()
  }).strict(),
  decisions: z.array(z.string().min(1).max(180)).max(20),
  openQuestions: z.array(z.string().min(1).max(180)).max(10),
  artifactRefs: z.array(ArtifactRefSchema).max(20),
  pinnedFacts: z.array(PinnedFactSchema).max(40)
}).strict();
export type StructuredSummary = z.infer<typeof StructuredSummarySchema>;

export const ContextSectionUsedSchema = z.object({
  section: ContextSectionNameEnum,
  tokensAllocated: z.number().int().nonnegative(),
  tokensUsed: z.number().int().nonnegative(),
  itemIds: z.array(z.string().max(80)).max(40),
  truncated: z.boolean()
}).strict();
export type ContextSectionUsed = z.infer<typeof ContextSectionUsedSchema>;

/**
 * Disclosure exposed in the Run Inspector (`ContextUsed.tsx`).
 * Strictly section names, token accounting, and referenced IDs — NEVER raw text/content.
 */
export const ContextUsedDisclosureSchema = z.object({
  conversationId: z.string().max(64).nullable(),
  memoryEnabled: z.boolean(),
  compactedSummaryUsed: z.boolean(),
  totalTokensAllocated: z.number().int().nonnegative(),
  totalTokensUsed: z.number().int().nonnegative(),
  sections: z.array(ContextSectionUsedSchema),
  preferenceKeysApplied: z.array(z.string().max(60)),
  referenceIds: z.array(z.string().max(80))
}).strict();
export type ContextUsedDisclosure = z.infer<typeof ContextUsedDisclosureSchema>;

export const UserPreferenceViewSchema = z.object({
  id: z.string(),
  key: PreferenceKeyEnum,
  value: z.string(),
  enabled: z.boolean(),
  confirmedByUser: z.boolean(),
  source: z.enum(['explicit_user', 'ui_panel']),
  updatedAt: z.string(),
  expiresAt: z.string().nullable()
}).strict();
export type UserPreferenceView = z.infer<typeof UserPreferenceViewSchema>;

export const TurnViewSchema = z.object({
  turnId: z.string(),
  turnNumber: z.number().int().positive(),
  runId: z.string().nullable(),
  userText: z.string(),
  assistantText: z.string().nullable(),
  goalSummary: z.record(z.string(), z.unknown()).nullable(),
  toolDigests: z.array(z.record(z.string(), z.unknown())),
  compacted: z.boolean(),
  tokenCount: z.number().int().nonnegative(),
  createdAt: z.string(),
  expiresAt: z.string().nullable()
}).strict();
export type TurnView = z.infer<typeof TurnViewSchema>;

export const ConversationViewSchema = z.object({
  conversationId: z.string(),
  title: z.string(),
  status: z.enum(['ACTIVE', 'ARCHIVED']),
  lastTurnNumber: z.number().int().nonnegative(),
  lastCompactedTurn: z.number().int().nonnegative(),
  lastActiveAt: z.string(),
  expiresAt: z.string().nullable(),
  taskState: TaskStateSchema,
  pinnedFacts: z.array(PinnedFactSchema),
  turns: z.array(TurnViewSchema).optional(),
  latestSummary: StructuredSummarySchema.nullable().optional()
}).strict();
export type ConversationView = z.infer<typeof ConversationViewSchema>;

export const MemorySnapshotSchema = z.object({
  memoryEnabled: z.boolean(),
  retentionPolicy: z.object({
    conversationRetentionDays: z.number().int().positive(),
    summaryRetentionDays: z.number().int().positive(),
    preferenceRetentionDays: z.number().int().nonnegative(),
    provisionalAwaitingD13: z.boolean(),
    provisionalAwaitingD18: z.boolean()
  }).strict(),
  preferences: z.array(UserPreferenceViewSchema),
  whitelist: z.array(z.object({
    key: PreferenceKeyEnum,
    label: z.string(),
    description: z.string(),
    allowedValues: z.array(z.string()).optional(),
    patternDescription: z.string(),
    provisionalAwaitingD18: z.boolean()
  }).strict()),
  conversations: z.array(ConversationViewSchema)
}).strict();
export type MemorySnapshot = z.infer<typeof MemorySnapshotSchema>;

