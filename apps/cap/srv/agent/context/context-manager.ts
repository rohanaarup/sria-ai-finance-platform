/**
 * Budgeted Context Manager (G2-07, §10).
 *
 * Assembles every model/planner/understanding request from budgeted sections:
 *  1. system_policy
 *  2. user_role
 *  3. workspace          (derived per-request from token & config — NEVER stored)
 *  4. active_task_state  (+ pinned facts + enabled whitelisted preferences)
 *  5. compacted_summary  (schema-validated StructuredSummary of older turns)
 *  6. recent_turns       (last K verbatim filtered turns, packed newest-first)
 *  7. retrieved_definitions (semantic layer metric/glossary context)
 *  8. tool_result_digests (digestFields + run/spec refs ONLY — never raw rows)
 *
 * Strict invariants:
 *  - Every section obeys its per-section token budget (`tokensUsed <= tokensAllocated`).
 *  - Combined total NEVER exceeds `totalBudgetTokens` (verified under adversarial inputs).
 *  - Emits `ContextUsedDisclosure` exposing ONLY section names, token usage, and IDs.
 */
import {
  DEFAULT_SECTION_BUDGETS,
  DEFAULT_TOTAL_CONTEXT_BUDGET,
  SectionBudgetSchema,
  type ContextSectionName,
  type ContextSectionUsed,
  type ContextUsedDisclosure,
  type PinnedFact,
  type PreferenceKey,
  type SectionBudgets,
  type StructuredSummary,
  type TaskState
} from '@sria/contracts';
import { sanitizeTextForMemory, type SensitiveFilterOptions } from './sensitive-filter.ts';

export interface ContextTurnItem {
  turnId: string;
  turnNumber: number;
  userText: string;
  assistantText: string | null;
  runId: string | null;
}

export interface ContextDigestItem {
  refId: string;
  tool: string;
  digest: Record<string, unknown>;
}

export interface ContextDefinitionItem {
  metricId: string;
  label: string;
  description: string;
  aliases?: string[];
}

export interface AssembleContextInput {
  conversationId: string | null;
  memoryEnabled: boolean;
  systemPolicyText: string;
  userId: string;
  userRoles: readonly string[];
  workspace: {
    organizationId: string;
    tier: string;
    financeProvider: string;
    permittedEntities: readonly string[];
  };
  taskState: TaskState | null;
  pinnedFacts?: readonly PinnedFact[];
  preferences?: Partial<Record<PreferenceKey, string>>;
  compactedSummary: StructuredSummary | null;
  compactedSummaryId?: string | null;
  recentTurns: readonly ContextTurnItem[];
  definitions?: readonly ContextDefinitionItem[];
  toolDigests?: readonly ContextDigestItem[];
  sectionBudgets?: Partial<SectionBudgets>;
  totalBudgetTokens?: number;
  filterOpts?: SensitiveFilterOptions;
}

export interface AssembledContextPack {
  sections: Record<ContextSectionName, string>;
  sectionTokens: Record<ContextSectionName, number>;
  totalTokensBudgeted: number;
  totalTokensUsed: number;
  disclosure: ContextUsedDisclosure;
  preferenceKeysApplied: PreferenceKey[];
}

export function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.ceil(text.length / 4);
}

export function fitToTokenBudget(text: string, maxTokens: number): { text: string; tokens: number; truncated: boolean } {
  if (maxTokens <= 0 || !text) {
    return { text: '', tokens: 0, truncated: Boolean(text && text.length > 0) };
  }
  const maxChars = maxTokens * 4;
  if (text.length <= maxChars) {
    return { text, tokens: estimateTokens(text), truncated: false };
  }
  if (maxChars <= 16) {
    const sliced = text.slice(0, maxChars);
    return { text: sliced, tokens: estimateTokens(sliced), truncated: true };
  }
  const clipped = `${text.slice(0, maxChars - 14)}...[truncated]`;
  return { text: clipped, tokens: estimateTokens(clipped), truncated: true };
}

/**
 * Priority order for budget reservation when `totalBudgetTokens` is tight.
 * Higher-priority sections are allocated first; lower-priority sections get residual capacity.
 */
const PRIORITY_ORDER: readonly ContextSectionName[] = [
  'system_policy',
  'user_role',
  'workspace',
  'active_task_state',
  'recent_turns',
  'compacted_summary',
  'retrieved_definitions',
  'tool_result_digests'
];

export class ContextManager {
  assemble(input: AssembleContextInput): AssembledContextPack {
    const requestedBudgets: SectionBudgets = SectionBudgetSchema.parse({
      ...DEFAULT_SECTION_BUDGETS,
      ...(input.sectionBudgets ?? {})
    });
    const totalBudget = Math.max(300, input.totalBudgetTokens ?? DEFAULT_TOTAL_CONTEXT_BUDGET);

    const filterOpts: SensitiveFilterOptions = {
      tenantId: input.workspace.organizationId,
      userId: input.userId,
      allowedIdentifiers: [
        ...(input.workspace.permittedEntities ?? []),
        ...(input.filterOpts?.allowedIdentifiers ?? [])
      ],
      scrubDecimals: true
    };

    // Allocate effective section caps so SUM(allocated) <= totalBudget.
    // Core sections keep proportionate budget even under ultra-tight budgets.
    const rawSum = PRIORITY_ORDER.reduce((acc, s) => acc + requestedBudgets[s], 0);
    const allocated: Record<ContextSectionName, number> = { ...requestedBudgets };
    if (rawSum > totalBudget) {
      const ratio = totalBudget / rawSum;
      let running = 0;
      for (const sec of PRIORITY_ORDER) {
        const scaled = Math.max(20, Math.floor(requestedBudgets[sec] * ratio));
        allocated[sec] = scaled;
        running += scaled;
      }
      // Trim down sequentially if floor rounding pushed slightly over totalBudget
      for (let i = PRIORITY_ORDER.length - 1; i >= 0 && running > totalBudget; i--) {
        const sec = PRIORITY_ORDER[i]!;
        const over = running - totalBudget;
        const cut = Math.min(allocated[sec], over);
        allocated[sec] -= cut;
        running -= cut;
      }
    }

    const prefKeys = Object.keys(input.preferences ?? {}).filter(Boolean) as PreferenceKey[];

    // 1. system_policy
    const rawPolicy = input.systemPolicyText.trim();

    // 2. user_role (never sensitive)
    const rawUserRole = JSON.stringify({
      userId: input.userId,
      roles: [...input.userRoles]
    });

    // 3. workspace (derived fresh per request — NOT persisted as memory)
    const rawWorkspace = JSON.stringify({
      organizationId: input.workspace.organizationId,
      tier: input.workspace.tier,
      financeProvider: input.workspace.financeProvider,
      permittedEntities: [...input.workspace.permittedEntities].slice(0, 20)
    });

    // 4. active_task_state (+ pinnedFacts + enabled preferences)
    const mergedPinned = [
      ...(input.taskState?.pinnedFacts ?? []),
      ...(input.pinnedFacts ?? [])
    ];
    const dedupPinnedMap = new Map<string, PinnedFact>();
    for (const pf of mergedPinned) {
      dedupPinnedMap.set(`${pf.kind}:${pf.key}`, pf);
    }

    const rawTaskState = input.memoryEnabled && (input.taskState || dedupPinnedMap.size > 0 || prefKeys.length > 0)
      ? JSON.stringify({
          taskState: input.taskState
            ? {
                lastTaskType: input.taskState.lastTaskType,
                entities: input.taskState.entities,
                period: input.taskState.period,
                comparisonPeriod: input.taskState.comparisonPeriod,
                metrics: input.taskState.metrics,
                dimensions: input.taskState.dimensions,
                currency: input.taskState.currency,
                pendingClarifications: input.taskState.pendingClarifications,
                activeDashboardId: input.taskState.activeDashboardId,
                activeRunId: input.taskState.activeRunId
              }
            : null,
          pinnedFacts: [...dedupPinnedMap.values()],
          preferences: input.preferences ?? {}
        })
      : '';

    // 5. compacted_summary
    const rawSummary =
      input.memoryEnabled && input.compactedSummary
        ? JSON.stringify(input.compactedSummary)
        : '';

    // 6. recent_turns (newest-first packing inside recent_turns budget so latest turns win)
    const turnItemIds: string[] = [];
    let recentTurnsTruncated = false;
    let recentTurnsText = '';
    if (input.memoryEnabled && input.recentTurns.length > 0) {
      const cap = allocated.recent_turns;
      const ordered = [...input.recentTurns].sort((a, b) => a.turnNumber - b.turnNumber);
      const selected: string[] = [];
      let used = 2; // framing tokens
      for (let i = ordered.length - 1; i >= 0; i--) {
        const t = ordered[i]!;
        const userSafe = sanitizeTextForMemory(t.userText, filterOpts).text.slice(0, 320);
        const asstSafe = t.assistantText
          ? sanitizeTextForMemory(t.assistantText, filterOpts).text.slice(0, 240)
          : null;
        const line = asstSafe
          ? `T${t.turnNumber} User: ${userSafe}\nT${t.turnNumber} Assistant: ${asstSafe}`
          : `T${t.turnNumber} User: ${userSafe}`;
        const lineTok = estimateTokens(line + '\n');
        if (used + lineTok > cap) {
          recentTurnsTruncated = true;
          if (selected.length === 0 && cap > 16) {
            const fitted = fitToTokenBudget(line, cap);
            selected.unshift(fitted.text);
            turnItemIds.unshift(t.turnId);
          }
          break;
        }
        selected.unshift(line);
        turnItemIds.unshift(t.turnId);
        used += lineTok;
      }
      recentTurnsText = selected.join('\n');
    }

    // 7. retrieved_definitions
    const defIds: string[] = [];
    let defsTruncated = false;
    let defsText = '';
    if (input.definitions && input.definitions.length > 0) {
      const cap = allocated.retrieved_definitions;
      const lines: string[] = [];
      let used = 0;
      for (const d of input.definitions) {
        const entry = `${d.metricId} (${d.label}): ${d.description.slice(0, 120)}`;
        const tok = estimateTokens(entry + '\n');
        if (used + tok > cap) {
          defsTruncated = true;
          break;
        }
        lines.push(entry);
        defIds.push(d.metricId);
        used += tok;
      }
      defsText = lines.join('\n');
    }

    // 8. tool_result_digests (strictly digestFields + refIds, bounded by section budget)
    const digestRefIds: string[] = [];
    let digestsTruncated = false;
    let digestsText = '';
    if (input.toolDigests && input.toolDigests.length > 0) {
      const cap = allocated.tool_result_digests;
      const lines: string[] = [];
      let used = 0;
      for (const td of input.toolDigests) {
        const serialized = JSON.stringify({ refId: td.refId, tool: td.tool, digest: td.digest });
        const tok = estimateTokens(serialized + '\n');
        if (used + tok > cap) {
          digestsTruncated = true;
          break;
        }
        lines.push(serialized);
        digestRefIds.push(td.refId);
        used += tok;
      }
      digestsText = lines.join('\n');
    }

    const rawMap: Record<ContextSectionName, string> = {
      system_policy: rawPolicy,
      user_role: rawUserRole,
      workspace: rawWorkspace,
      active_task_state: rawTaskState,
      compacted_summary: rawSummary,
      recent_turns: recentTurnsText,
      retrieved_definitions: defsText,
      tool_result_digests: digestsText
    };

    const itemIdsMap: Record<ContextSectionName, string[]> = {
      system_policy: ['policy:core'],
      user_role: [`user:${input.userId}`],
      workspace: [`tenant:${input.workspace.organizationId}`, `tier:${input.workspace.tier}`],
      active_task_state: [
        ...(input.taskState?.activeDashboardId ? [`dashboard:${input.taskState.activeDashboardId}`] : []),
        ...(input.taskState?.activeRunId ? [`run:${input.taskState.activeRunId}`] : []),
        ...prefKeys.map((k) => `pref:${k}`),
        ...[...dedupPinnedMap.keys()].map((k) => `pin:${k}`)
      ],
      compacted_summary: input.compactedSummary
        ? [input.compactedSummaryId ? `summary:${input.compactedSummaryId}` : `summary:turns_${input.compactedSummary.fromTurn}_${input.compactedSummary.toTurn}`]
        : [],
      recent_turns: turnItemIds,
      retrieved_definitions: defIds,
      tool_result_digests: digestRefIds
    };

    // Fit every section within BOTH its own allocated budget AND remaining global budget
    const sections = {} as Record<ContextSectionName, string>;
    const sectionTokens = {} as Record<ContextSectionName, number>;
    const disclosureSections: ContextSectionUsed[] = [];
    let remainingGlobal = totalBudget;
    let totalUsed = 0;

    for (const sec of PRIORITY_ORDER) {
      const cap = Math.min(allocated[sec], remainingGlobal);
      const fitted = fitToTokenBudget(rawMap[sec], cap);
      sections[sec] = fitted.text;
      sectionTokens[sec] = fitted.tokens;
      remainingGlobal = Math.max(0, remainingGlobal - fitted.tokens);
      totalUsed += fitted.tokens;

      const preTruncated =
        (sec === 'recent_turns' && recentTurnsTruncated) ||
        (sec === 'retrieved_definitions' && defsTruncated) ||
        (sec === 'tool_result_digests' && digestsTruncated);

      disclosureSections.push({
        section: sec,
        tokensAllocated: allocated[sec],
        tokensUsed: fitted.tokens,
        itemIds: itemIdsMap[sec].slice(0, 40),
        truncated: fitted.truncated || preTruncated
      });
    }

    const referenceIds = [
      ...new Set([
        ...digestRefIds,
        ...(input.taskState?.activeDashboardId ? [input.taskState.activeDashboardId] : []),
        ...(input.taskState?.activeRunId ? [input.taskState.activeRunId] : []),
        ...(input.compactedSummary?.artifactRefs.map((a) => a.id) ?? [])
      ])
    ];

    const disclosure: ContextUsedDisclosure = {
      conversationId: input.conversationId,
      memoryEnabled: input.memoryEnabled,
      compactedSummaryUsed: Boolean(input.memoryEnabled && sections.compacted_summary.length > 0),
      totalTokensAllocated: totalBudget,
      totalTokensUsed: totalUsed,
      sections: disclosureSections,
      preferenceKeysApplied: input.memoryEnabled ? prefKeys : [],
      referenceIds: referenceIds.slice(0, 40)
    };

    return {
      sections,
      sectionTokens,
      totalTokensBudgeted: totalBudget,
      totalTokensUsed: totalUsed,
      disclosure,
      preferenceKeysApplied: input.memoryEnabled ? prefKeys : []
    };
  }
}

