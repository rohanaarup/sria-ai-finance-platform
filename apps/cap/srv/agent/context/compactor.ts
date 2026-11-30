/**
 * Conversation Compactor (G2-07, §10).
 *
 * Compacts older turns once uncompacted turn count or assembled history size
 * exceeds configured thresholds:
 *  - Keeps verbatim: system policy, active task state, last K recent turns, pinned facts.
 *  - Compacts older turns into a single schema-validated `StructuredSummary`.
 *  - Enforces deterministic allowlist & sensitive-value checks (`validateStructuredSummary`);
 *    model summaries violating the allowlist are rejected, regenerated via gateway repairs,
 *    or dropped in favour of deterministic safe extraction ("drop on doubt").
 */
import type { PinnedFact, StructuredSummary } from '@sria/contracts';
import type { LLMGateway } from '../../ai/gateway/llm-gateway.ts';
import { loadPrompt, renderPrompt, asData } from '../../ai/prompts/registry.ts';
import {
  StructuredSummarySchema,
  structuredSummaryJsonSchema,
  validateStructuredSummary,
  buildSafeStructuredSummary
} from './summary-schema.ts';
import type { SensitiveFilterOptions } from './sensitive-filter.ts';

export interface CompactableTurn {
  turnId: string;
  turnNumber: number;
  runId: string | null;
  userTextFiltered: string;
  assistantTextFiltered: string | null;
  goalSummary: {
    taskType?: string | null;
    rationale?: string | null;
    entities?: string[];
    metrics?: string[];
    fiscalYear?: number | null;
    periodFrom?: string | null;
    periodTo?: string | null;
    dimensions?: string[];
    currency?: string | null;
    openQuestion?: string | null;
    dashboardId?: string | null;
  } | null;
  pinnedFacts: PinnedFact[];
  compacted: boolean;
  tokenCount: number;
}

export interface CompactionOptions {
  /** Number of most recent turns always kept verbatim (default 3). */
  keepRecentTurns?: number;
  /** Minimum uncompacted turns needed before compaction triggers (default 4). */
  compactAfterTurns?: number;
  /** Token budget threshold triggering compaction (ratio of history budget, default 0.7). */
  historyTokenTrigger?: number;
  gateway?: LLMGateway;
  useModel?: boolean;
  tenantId: string;
  userId: string;
  runId?: string;
  filterOpts?: SensitiveFilterOptions;
  signal?: AbortSignal;
}

export interface CompactionResult {
  compacted: boolean;
  summary: StructuredSummary | null;
  compactedTurnIds: string[];
  compactedTurnCount: number;
  keptRecentTurnIds: string[];
  pinnedFactsRetained: PinnedFact[];
  droppedModelSummaryReasons: string[];
  sourceModel: string;
  repaired: boolean;
}

export function mergePinnedFacts(
  existing: readonly PinnedFact[],
  incoming: readonly PinnedFact[]
): PinnedFact[] {
  const map = new Map<string, PinnedFact>();
  for (const pf of existing) {
    map.set(`${pf.kind}:${pf.key}`, pf);
  }
  for (const pf of incoming) {
    map.set(`${pf.kind}:${pf.key}`, pf);
  }
  return [...map.values()];
}

export function shouldCompactTurns(
  turns: readonly CompactableTurn[],
  opts: { keepRecentTurns?: number; compactAfterTurns?: number; historyTokenTrigger?: number }
): boolean {
  const keepRecent = opts.keepRecentTurns ?? 3;
  const thresholdTurns = opts.compactAfterTurns ?? 4;
  const tokenTrigger = opts.historyTokenTrigger ?? 630; // ~70% of 900 recent_turns budget

  const uncompacted = turns.filter((t) => !t.compacted);
  if (uncompacted.length <= keepRecent) return false;

  if (uncompacted.length >= thresholdTurns + keepRecent - 1) return true;
  if (uncompacted.length >= thresholdTurns && uncompacted.length > keepRecent) return true;

  const totalTokens = uncompacted.reduce((acc, t) => acc + Math.max(1, t.tokenCount), 0);
  return totalTokens >= tokenTrigger;
}

export class Compactor {
  async compact(
    allTurns: readonly CompactableTurn[],
    priorSummary: StructuredSummary | null,
    existingPinnedFacts: readonly PinnedFact[],
    opts: CompactionOptions
  ): Promise<CompactionResult> {
    const keepRecent = Math.max(1, opts.keepRecentTurns ?? 3);
    const ordered = [...allTurns].sort((a, b) => a.turnNumber - b.turnNumber);

    if (ordered.length <= keepRecent) {
      return {
        compacted: false,
        summary: priorSummary,
        compactedTurnIds: [],
        compactedTurnCount: 0,
        keptRecentTurnIds: ordered.map((t) => t.turnId),
        pinnedFactsRetained: [...existingPinnedFacts],
        droppedModelSummaryReasons: [],
        sourceModel: 'none',
        repaired: false
      };
    }

    const recentTurns = ordered.slice(-keepRecent);
    const recentIds = new Set(recentTurns.map((t) => t.turnId));
    const olderUncompacted = ordered.filter((t) => !t.compacted && !recentIds.has(t.turnId));

    if (olderUncompacted.length === 0) {
      return {
        compacted: false,
        summary: priorSummary,
        compactedTurnIds: [],
        compactedTurnCount: 0,
        keptRecentTurnIds: recentTurns.map((t) => t.turnId),
        pinnedFactsRetained: [...existingPinnedFacts],
        droppedModelSummaryReasons: [],
        sourceModel: 'none',
        repaired: false
      };
    }

    // Collect all pinned facts verbatim across prior summary, existing state, and compacted turns
    let allPinned = mergePinnedFacts(priorSummary?.pinnedFacts ?? [], existingPinnedFacts);
    for (const t of olderUncompacted) {
      allPinned = mergePinnedFacts(allPinned, t.pinnedFacts);
    }

    const fromTurn = olderUncompacted[0]!.turnNumber;
    const toTurn = olderUncompacted[olderUncompacted.length - 1]!.turnNumber;

    const filterOpts: SensitiveFilterOptions = {
      tenantId: opts.tenantId,
      userId: opts.userId,
      allowedIdentifiers: opts.filterOpts?.allowedIdentifiers ?? [],
      allowedNumbers: opts.filterOpts?.allowedNumbers ?? [],
      scrubDecimals: true
    };

    const deterministicSummary = buildSafeStructuredSummary({
      fromTurn,
      toTurn,
      priorSummary,
      turnGoals: olderUncompacted.map((t) => ({
        turnNumber: t.turnNumber,
        taskType: t.goalSummary?.taskType ?? null,
        rationale: t.goalSummary?.rationale ?? t.userTextFiltered,
        entities: t.goalSummary?.entities ?? [],
        metrics: t.goalSummary?.metrics ?? [],
        fiscalYear: t.goalSummary?.fiscalYear ?? null,
        periodLabel:
          t.goalSummary?.periodFrom && t.goalSummary?.periodTo
            ? `P${t.goalSummary.periodFrom}-P${t.goalSummary.periodTo}`
            : t.goalSummary?.periodFrom
              ? `P${t.goalSummary.periodFrom}`
              : null,
        dimensions: t.goalSummary?.dimensions ?? [],
        currency: t.goalSummary?.currency ?? null,
        openQuestion: t.goalSummary?.openQuestion ?? null,
        runId: t.runId,
        dashboardId: t.goalSummary?.dashboardId ?? null
      })),
      pinnedFacts: allPinned,
      filterOpts
    });

    const droppedReasons: string[] = [];
    let finalSummary: StructuredSummary = deterministicSummary;
    let sourceModel = 'deterministic-compactor-v1';
    let repaired = false;

    if (opts.useModel && opts.gateway) {
      try {
        const prompt = loadPrompt('context-compaction');
        const system = renderPrompt(prompt, {
          allowed_entities_json: asData(filterOpts.allowedIdentifiers ?? [])
        });
        const payload = {
          priorSummary,
          olderTurns: olderUncompacted.map((t) => ({
            turnNumber: t.turnNumber,
            runId: t.runId,
            userTextFiltered: t.userTextFiltered,
            goalSummary: t.goalSummary,
            pinnedFacts: t.pinnedFacts
          })),
          pinnedFacts: allPinned
        };
        const res = await opts.gateway.complete<StructuredSummary>(
          {
            task: 'context_compaction',
            system,
            promptId: prompt.id,
            promptVersion: prompt.version,
            promptHash: prompt.hash,
            messages: [{ role: 'user', content: `<data type="turns">\n${JSON.stringify(payload)}\n</data>` }],
            schema: {
              name: 'StructuredSummary',
              jsonSchema: structuredSummaryJsonSchema(),
              zod: StructuredSummarySchema,
              validate: (candidate) => validateStructuredSummary(candidate, filterOpts).violations
            },
            temperature: 0,
            maxOutputTokens: 1100,
            context: {
              tenant: opts.tenantId,
              userId: opts.userId,
              runId: opts.runId
            },
            redaction: {
              allowedIdentifiers: [...(filterOpts.allowedIdentifiers ?? [])]
            }
          },
          { signal: opts.signal }
        );

        const verified = validateStructuredSummary(res.data, filterOpts);
        if (verified.valid && verified.summary) {
          // Ensure ALL pinned facts remain preserved verbatim even after model summary
          finalSummary = {
            ...verified.summary,
            pinnedFacts: mergePinnedFacts(allPinned, verified.summary.pinnedFacts)
          };
          sourceModel = res.usage.model;
          repaired = res.usage.repairs > 0;
        } else {
          droppedReasons.push(...verified.violations);
        }
      } catch (err) {
        droppedReasons.push((err as Error).message || 'Model compaction rejected; dropped on doubt.');
      }
    }

    // Final deterministic barrier: validate again and fall back safely if anything slipped through
    const finalCheck = validateStructuredSummary(finalSummary, filterOpts);
    if (!finalCheck.valid || !finalCheck.summary) {
      droppedReasons.push(...finalCheck.violations);
      finalSummary = deterministicSummary;
      sourceModel = 'deterministic-fallback-safe';
    }

    return {
      compacted: true,
      summary: finalSummary,
      compactedTurnIds: olderUncompacted.map((t) => t.turnId),
      compactedTurnCount: olderUncompacted.length,
      keptRecentTurnIds: recentTurns.map((t) => t.turnId),
      pinnedFactsRetained: finalSummary.pinnedFacts,
      droppedModelSummaryReasons: droppedReasons,
      sourceModel,
      repaired
    };
  }
}

