/**
 * Governed Conversation, Task State & User Memory Store (G2-07, §10).
 *
 * Security & privacy invariants:
 *  - Every read, list, update, and delete is strictly keyed by BOTH `(tenantId, userId)`.
 *  - Everything persisted passes `sanitizeTextForMemory` and `scanObjectForRawFinancialData`.
 *  - Memory writes occur ONLY via explicit user action (`confirmedByUser === true`)
 *    and strictly within `PreferenceKeyEnum` whitelist (Decision D-18).
 *  - Deletion hard-deletes rows and performs post-delete DB verification (`verifiedAbsent`).
 */
import { randomUUID } from 'node:crypto';
import {
  PREFERENCE_KEYS,
  PREFERENCE_WHITELIST_META,
  PreferenceKeyEnum,
  StructuredSummarySchema,
  TaskStateSchema,
  validatePreferenceValue,
  type AgentGoal,
  type ConversationView,
  type MemorySnapshot,
  type PinnedFact,
  type PreferenceKey,
  type StructuredSummary,
  type TaskState,
  type TurnView,
  type UserPreferenceView
} from '@sria/contracts';
import { loadConfig } from '../../lib/config/app-config.ts';
import { runDb } from '../runtime/db-helper.ts';
import type { LLMGateway } from '../../ai/gateway/llm-gateway.ts';
import {
  sanitizeObjectForMemory,
  sanitizeTextForMemory,
  scanObjectForRawFinancialData,
  type SensitiveFilterOptions
} from './sensitive-filter.ts';
import {
  Compactor,
  mergePinnedFacts,
  shouldCompactTurns,
  type CompactableTurn
} from './compactor.ts';
import { estimateTokens } from './context-manager.ts';

export interface OwnerScope {
  tenantId: string;
  userId: string;
  allowedEntities?: readonly string[];
  now?: Date;
}

export interface StorageAuditFinding {
  table: string;
  rowId: string;
  issue: string;
}

export interface StorageAuditReport {
  clean: boolean;
  scannedRows: number;
  findings: StorageAuditFinding[];
}

function addDaysIso(base: Date, days: number): string | null {
  if (days <= 0) return null;
  const d = new Date(base.getTime() + days * 24 * 60 * 60 * 1000);
  return d.toISOString();
}

export function emptyTaskState(conversationId?: string, nowIso = new Date().toISOString()): TaskState {
  return TaskStateSchema.parse({
    ...(conversationId ? { conversationId } : {}),
    lastTaskType: null,
    entities: [],
    period: { fiscalYear: null, periodFrom: null, periodTo: null },
    comparisonPeriod: null,
    metrics: [],
    dimensions: [],
    currency: null,
    pendingClarifications: [],
    activeDashboardId: null,
    activeRunId: null,
    pinnedFacts: [],
    updatedAt: nowIso
  });
}

export function extractPinnedFactsFromGoal(
  goal: AgentGoal,
  extras: { currency?: string | null; nowIso?: string } = {}
): PinnedFact[] {
  const pinnedAt = extras.nowIso ?? new Date().toISOString();
  const facts: PinnedFact[] = [];
  if (goal.taskType === 'unsupported') return facts;

  if (goal.entities.length > 0) {
    facts.push({
      kind: 'entity',
      key: 'active_entities',
      value: goal.entities.join(','),
      pinnedAt
    });
  }
  if (goal.period.fiscalYear !== null) {
    const range =
      goal.period.periodFrom && goal.period.periodTo
        ? `FY${goal.period.fiscalYear} P${goal.period.periodFrom}-P${goal.period.periodTo}`
        : goal.period.periodFrom
          ? `FY${goal.period.fiscalYear} P${goal.period.periodFrom}`
          : `FY${goal.period.fiscalYear}`;
    facts.push({
      kind: 'period',
      key: 'active_period',
      value: range,
      pinnedAt
    });
  }
  if (goal.metrics.length > 0) {
    facts.push({
      kind: 'metric',
      key: 'active_metrics',
      value: goal.metrics.join(','),
      pinnedAt
    });
  }
  if (extras.currency) {
    facts.push({
      kind: 'currency',
      key: 'active_currency',
      value: extras.currency,
      pinnedAt
    });
  }
  if (goal.dimensions.length > 0) {
    facts.push({
      kind: 'dimension',
      key: 'active_dimensions',
      value: goal.dimensions.join(','),
      pinnedAt
    });
  }
  return facts;
}

export class ConversationStore {
  private readonly compactor = new Compactor();

  async isMemoryEnabled(scope: OwnerScope): Promise<boolean> {
    const cfg = loadConfig();
    if (!cfg.contextMemory) return false;
    const row = await runDb(async (db) => {
      const rows = await db.run(
        SELECT.from('sria.finance.UserMemorySettings')
          .columns('memoryEnabled')
          .where({ tenantId: scope.tenantId, userId: scope.userId })
          .limit(1)
      );
      return rows?.[0] ?? null;
    });
    if (!row) return true; // default on when CONTEXT_MEMORY=on
    return Boolean(row.memoryEnabled);
  }

  async setMemoryEnabled(scope: OwnerScope, enabled: boolean): Promise<boolean> {
    await runDb(async (db) => {
      const existing = await db.run(
        SELECT.from('sria.finance.UserMemorySettings')
          .columns('ID')
          .where({ tenantId: scope.tenantId, userId: scope.userId })
          .limit(1)
      );
      if (existing && existing.length > 0) {
        await db.run(
          UPDATE('sria.finance.UserMemorySettings')
            .set({ memoryEnabled: Boolean(enabled) })
            .where({ ID: existing[0].ID, tenantId: scope.tenantId, userId: scope.userId })
        );
      } else {
        await db.run(
          INSERT.into('sria.finance.UserMemorySettings').entries({
            ID: randomUUID(),
            tenantId: scope.tenantId,
            userId: scope.userId,
            memoryEnabled: Boolean(enabled)
          })
        );
      }
      await db.run(
        INSERT.into('sria.finance.AuditEvents').entries({
          ID: randomUUID(),
          organizationId: scope.tenantId,
          workspaceId: 'user-memory',
          userId: scope.userId,
          action: enabled ? 'MEMORY_ENABLED' : 'MEMORY_DISABLED',
          targetId: scope.userId,
          sourceSystem: 'MemoryService',
          metricVersion: 'g2-07',
          details: JSON.stringify({ memoryEnabled: Boolean(enabled) })
        })
      );
    });
    return Boolean(enabled);
  }

  async ensureConversation(
    scope: OwnerScope,
    conversationId?: string | null,
    titleHint?: string
  ): Promise<ConversationView> {
    const now = scope.now ?? new Date();
    const nowIso = now.toISOString();
    const cfg = loadConfig();
    const filterOpts: SensitiveFilterOptions = {
      tenantId: scope.tenantId,
      userId: scope.userId,
      allowedIdentifiers: scope.allowedEntities ?? [],
      scrubDecimals: true
    };

    if (conversationId) {
      const existing = await this.getConversation(scope, conversationId, false);
      if (existing) return existing;
    }

    const id = conversationId || randomUUID();
    const cleanTitle =
      sanitizeTextForMemory(titleHint || 'Finance session', filterOpts).text.slice(0, 180) ||
      'Finance session';
    const initialState = emptyTaskState(id, nowIso);
    const expiresAt = addDaysIso(now, cfg.context.retentionDays);

    await runDb(async (db) => {
      await db.run(
        INSERT.into('sria.finance.Conversations').entries({
          ID: id,
          tenantId: scope.tenantId,
          userId: scope.userId,
          title: cleanTitle,
          status: 'ACTIVE',
          taskStateJson: JSON.stringify(initialState),
          pinnedFactsJson: JSON.stringify([]),
          lastTurnNumber: 0,
          lastCompactedTurn: 0,
          lastActiveAt: nowIso,
          expiresAt
        })
      );
    });

    return {
      conversationId: id,
      title: cleanTitle,
      status: 'ACTIVE',
      lastTurnNumber: 0,
      lastCompactedTurn: 0,
      lastActiveAt: nowIso,
      expiresAt,
      taskState: initialState,
      pinnedFacts: [],
      turns: [],
      latestSummary: null
    };
  }

  async listConversations(scope: OwnerScope, limit = 25): Promise<ConversationView[]> {
    const nowIso = (scope.now ?? new Date()).toISOString();
    const cap = Math.max(1, Math.min(100, limit));
    const rows = await runDb(async (db) => {
      return db.run(
        SELECT.from('sria.finance.Conversations')
          .where({ tenantId: scope.tenantId, userId: scope.userId })
          .orderBy('lastActiveAt desc')
          .limit(cap)
      );
    });
    if (!rows) return [];
    const results: ConversationView[] = [];
    for (const r of rows) {
      // Do not serve expired rows even before cleanup job runs
      if (r.expiresAt && String(r.expiresAt) <= nowIso) continue;
      results.push(this._rowToConversationView(r));
    }
    return results;
  }

  async getConversation(
    scope: OwnerScope,
    conversationId: string,
    includeTurns = true
  ): Promise<ConversationView | null> {
    const nowIso = (scope.now ?? new Date()).toISOString();
    const convRow = await runDb(async (db) => {
      const rows = await db.run(
        SELECT.from('sria.finance.Conversations')
          .where({ ID: conversationId, tenantId: scope.tenantId, userId: scope.userId })
          .limit(1)
      );
      return rows?.[0] ?? null;
    });
    if (!convRow) return null;
    if (convRow.expiresAt && String(convRow.expiresAt) <= nowIso) return null;

    const view = this._rowToConversationView(convRow);

    const summaryRow = await runDb(async (db) => {
      const rows = await db.run(
        SELECT.from('sria.finance.ConversationSummaries')
          .where({ conversation_ID: conversationId, tenantId: scope.tenantId, userId: scope.userId })
          .orderBy('version desc')
          .limit(1)
      );
      return rows?.[0] ?? null;
    });
    if (summaryRow && (!summaryRow.expiresAt || String(summaryRow.expiresAt) > nowIso)) {
      try {
        view.latestSummary = StructuredSummarySchema.parse(JSON.parse(summaryRow.summaryJson));
      } catch {
        view.latestSummary = null;
      }
    } else {
      view.latestSummary = null;
    }

    if (includeTurns) {
      const turnRows = await runDb(async (db) => {
        return db.run(
          SELECT.from('sria.finance.Turns')
            .where({ conversation_ID: conversationId, tenantId: scope.tenantId, userId: scope.userId })
            .orderBy('turnNumber asc')
        );
      });
      view.turns = (turnRows ?? [])
        .filter((t: any) => !t.expiresAt || String(t.expiresAt) > nowIso)
        .map((t: any) => this._rowToTurnView(t));
    }

    return view;
  }

  async getLatestSummaryRow(
    scope: OwnerScope,
    conversationId: string
  ): Promise<{ id: string; version: number; summary: StructuredSummary } | null> {
    const nowIso = (scope.now ?? new Date()).toISOString();
    const row = await runDb(async (db) => {
      const rows = await db.run(
        SELECT.from('sria.finance.ConversationSummaries')
          .where({ conversation_ID: conversationId, tenantId: scope.tenantId, userId: scope.userId })
          .orderBy('version desc')
          .limit(1)
      );
      return rows?.[0] ?? null;
    });
    if (!row) return null;
    if (row.expiresAt && String(row.expiresAt) <= nowIso) return null;
    try {
      return {
        id: String(row.ID),
        version: Number(row.version),
        summary: StructuredSummarySchema.parse(JSON.parse(row.summaryJson))
      };
    } catch {
      return null;
    }
  }

  async recordTurnAndMaybeCompact(input: {
    scope: OwnerScope;
    conversationId: string;
    runId: string;
    userPrompt: string;
    assistantSummary: string | null;
    goal: AgentGoal | null;
    toolDigests: Array<Record<string, unknown>>;
    activeDashboardId?: string | null;
    currency?: string | null;
    gateway?: LLMGateway;
    useModelCompaction?: boolean;
  }): Promise<{
    turnNumber: number;
    taskState: TaskState;
    compacted: boolean;
    summary: StructuredSummary | null;
  }> {
    const { scope, conversationId } = input;
    const cfg = loadConfig();
    const now = scope.now ?? new Date();
    const nowIso = now.toISOString();
    const expiresAt = addDaysIso(now, cfg.context.retentionDays);
    const summaryExpiresAt = addDaysIso(now, cfg.context.summaryRetentionDays);

    const filterOpts: SensitiveFilterOptions = {
      tenantId: scope.tenantId,
      userId: scope.userId,
      allowedIdentifiers: scope.allowedEntities ?? [],
      scrubDecimals: true
    };

    const conv = await this.ensureConversation(scope, conversationId, input.userPrompt);
    const nextTurnNumber = conv.lastTurnNumber + 1;

    const userFiltered = sanitizeTextForMemory(input.userPrompt, filterOpts).text.slice(0, 950);
    const assistantFiltered = input.assistantSummary
      ? sanitizeTextForMemory(input.assistantSummary, filterOpts).text.slice(0, 1200)
      : null;

    const safeDigests = input.toolDigests.slice(0, 12).map((d) => {
      const scan = scanObjectForRawFinancialData(d, 'digest');
      if (scan.length > 0) {
        return { tool: String(d.tool ?? 'unknown'), sanitized: true };
      }
      return sanitizeObjectForMemory(d, filterOpts) as Record<string, unknown>;
    });

    const newPinnedFacts = input.goal
      ? extractPinnedFactsFromGoal(input.goal, { currency: input.currency, nowIso })
      : [];

    const mergedTaskState = this._advanceTaskState(conv.taskState, {
      conversationId,
      runId: input.runId,
      goal: input.goal,
      activeDashboardId: input.activeDashboardId,
      currency: input.currency,
      pinnedFacts: newPinnedFacts,
      nowIso
    });

    const goalSummary = input.goal
      ? {
          taskType: input.goal.taskType,
          rationale: sanitizeTextForMemory(input.goal.rationale, filterOpts).text.slice(0, 200),
          entities: input.goal.entities,
          metrics: input.goal.metrics,
          fiscalYear: input.goal.period.fiscalYear,
          periodFrom: input.goal.period.periodFrom,
          periodTo: input.goal.period.periodTo,
          dimensions: input.goal.dimensions,
          currency: input.currency ?? null,
          openQuestion: input.goal.missingInformation[0]?.question
            ? sanitizeTextForMemory(input.goal.missingInformation[0].question, filterOpts).text.slice(0, 160)
            : null,
          dashboardId: input.activeDashboardId ?? null
        }
      : null;

    const turnId = randomUUID();
    const tokenCount =
      estimateTokens(userFiltered) +
      estimateTokens(assistantFiltered ?? '') +
      estimateTokens(JSON.stringify(safeDigests));

    await runDb(async (db) => {
      await db.run(
        INSERT.into('sria.finance.Turns').entries({
          ID: turnId,
          conversation_ID: conversationId,
          tenantId: scope.tenantId,
          userId: scope.userId,
          turnNumber: nextTurnNumber,
          runId: input.runId,
          userTextFiltered: userFiltered,
          assistantTextFiltered: assistantFiltered,
          goalSummaryJson: goalSummary ? JSON.stringify(goalSummary) : null,
          toolDigestsJson: JSON.stringify(safeDigests),
          pinnedFactsJson: JSON.stringify(newPinnedFacts),
          compacted: false,
          tokenCount,
          expiresAt
        })
      );

      await db.run(
        UPDATE('sria.finance.Conversations')
          .set({
            lastTurnNumber: nextTurnNumber,
            lastActiveAt: nowIso,
            taskStateJson: JSON.stringify(mergedTaskState),
            pinnedFactsJson: JSON.stringify(mergedTaskState.pinnedFacts),
            expiresAt
          })
          .where({ ID: conversationId, tenantId: scope.tenantId, userId: scope.userId })
      );
    });

    // Check compaction trigger
    let compacted = false;
    let compactedSummary: StructuredSummary | null = null;
    const allTurnRows = await runDb(async (db) => {
      return db.run(
        SELECT.from('sria.finance.Turns')
          .where({ conversation_ID: conversationId, tenantId: scope.tenantId, userId: scope.userId })
          .orderBy('turnNumber asc')
      );
    });

    const compactables: CompactableTurn[] = (allTurnRows ?? []).map((r: any) => ({
      turnId: String(r.ID),
      turnNumber: Number(r.turnNumber),
      runId: r.runId ?? null,
      userTextFiltered: String(r.userTextFiltered),
      assistantTextFiltered: r.assistantTextFiltered ?? null,
      goalSummary: r.goalSummaryJson ? JSON.parse(r.goalSummaryJson) : null,
      pinnedFacts: r.pinnedFactsJson ? JSON.parse(r.pinnedFactsJson) : [],
      compacted: Boolean(r.compacted),
      tokenCount: Number(r.tokenCount ?? 0)
    }));

    if (
      shouldCompactTurns(compactables, {
        keepRecentTurns: cfg.context.recentTurns,
        compactAfterTurns: cfg.context.compactAfterTurns
      })
    ) {
      const latestSum = await this.getLatestSummaryRow(scope, conversationId);
      const compRes = await this.compactor.compact(
        compactables,
        latestSum?.summary ?? null,
        mergedTaskState.pinnedFacts,
        {
          keepRecentTurns: cfg.context.recentTurns,
          compactAfterTurns: cfg.context.compactAfterTurns,
          tenantId: scope.tenantId,
          userId: scope.userId,
          runId: input.runId,
          gateway: input.gateway,
          useModel: input.useModelCompaction,
          filterOpts
        }
      );

      if (compRes.compacted && compRes.summary) {
        compacted = true;
        compactedSummary = compRes.summary;
        const nextVersion = (latestSum?.version ?? 0) + 1;
        await runDb(async (db) => {
          await db.run(
            INSERT.into('sria.finance.ConversationSummaries').entries({
              ID: randomUUID(),
              conversation_ID: conversationId,
              tenantId: scope.tenantId,
              userId: scope.userId,
              version: nextVersion,
              fromTurn: compRes.summary!.fromTurn,
              toTurn: compRes.summary!.toTurn,
              summaryJson: JSON.stringify(compRes.summary),
              pinnedFactsJson: JSON.stringify(compRes.pinnedFactsRetained),
              tokenCount: estimateTokens(JSON.stringify(compRes.summary)),
              sourceModel: compRes.sourceModel,
              expiresAt: summaryExpiresAt
            })
          );
          if (compRes.compactedTurnIds.length > 0) {
            await db.run(
              UPDATE('sria.finance.Turns')
                .set({ compacted: true })
                .where({
                  ID: { in: compRes.compactedTurnIds },
                  tenantId: scope.tenantId,
                  userId: scope.userId
                })
            );
          }
          await db.run(
            UPDATE('sria.finance.Conversations')
              .set({
                lastCompactedTurn: compRes.summary!.toTurn,
                pinnedFactsJson: JSON.stringify(compRes.pinnedFactsRetained)
              })
              .where({ ID: conversationId, tenantId: scope.tenantId, userId: scope.userId })
          );
        });
      }
    }

    return {
      turnNumber: nextTurnNumber,
      taskState: mergedTaskState,
      compacted,
      summary: compactedSummary
    };
  }

  async deleteConversation(
    scope: OwnerScope,
    conversationId: string
  ): Promise<{ deleted: boolean; verifiedAbsent: boolean }> {
    const existing = await this.getConversation(scope, conversationId, false);
    if (!existing) {
      return { deleted: false, verifiedAbsent: true };
    }

    await runDb(async (db) => {
      await db.run(
        DELETE.from('sria.finance.Turns').where({
          conversation_ID: conversationId,
          tenantId: scope.tenantId,
          userId: scope.userId
        })
      );
      await db.run(
        DELETE.from('sria.finance.ConversationSummaries').where({
          conversation_ID: conversationId,
          tenantId: scope.tenantId,
          userId: scope.userId
        })
      );
      await db.run(
        DELETE.from('sria.finance.Conversations').where({
          ID: conversationId,
          tenantId: scope.tenantId,
          userId: scope.userId
        })
      );
      await db.run(
        INSERT.into('sria.finance.AuditEvents').entries({
          ID: randomUUID(),
          organizationId: scope.tenantId,
          workspaceId: 'user-memory',
          userId: scope.userId,
          action: 'CONVERSATION_DELETED',
          targetId: conversationId,
          sourceSystem: 'MemoryService',
          metricVersion: 'g2-07',
          details: JSON.stringify({ conversationId })
        })
      );
    });

    const after = await runDb(async (db) => {
      const rows = await db.run(
        SELECT.from('sria.finance.Conversations').columns('ID').where({ ID: conversationId })
      );
      const turns = await db.run(
        SELECT.from('sria.finance.Turns').columns('ID').where({ conversation_ID: conversationId })
      );
      const sums = await db.run(
        SELECT.from('sria.finance.ConversationSummaries')
          .columns('ID')
          .where({ conversation_ID: conversationId })
      );
      return (rows?.length ?? 0) + (turns?.length ?? 0) + (sums?.length ?? 0);
    });

    return { deleted: true, verifiedAbsent: after === 0 };
  }

  // ─── User Preferences (Explicit Whitelist, Decision D-18) ───────────────────

  async listPreferences(scope: OwnerScope): Promise<UserPreferenceView[]> {
    const nowIso = (scope.now ?? new Date()).toISOString();
    const rows = await runDb(async (db) => {
      return db.run(
        SELECT.from('sria.finance.UserPreferences')
          .where({ tenantId: scope.tenantId, userId: scope.userId })
          .orderBy('prefKey asc')
      );
    });
    if (!rows) return [];
    const out: UserPreferenceView[] = [];
    for (const r of rows) {
      if (r.expiresAt && String(r.expiresAt) <= nowIso) continue;
      const parsedKey = PreferenceKeyEnum.safeParse(r.prefKey);
      if (!parsedKey.success) continue;
      out.push({
        id: String(r.ID),
        key: parsedKey.data,
        value: String(r.prefValue),
        enabled: Boolean(r.enabled),
        confirmedByUser: Boolean(r.confirmedByUser),
        source: r.source === 'explicit_user' ? 'explicit_user' : 'ui_panel',
        updatedAt: r.modifiedAt ? new Date(r.modifiedAt).toISOString() : nowIso,
        expiresAt: r.expiresAt ? new Date(r.expiresAt).toISOString() : null
      });
    }
    return out;
  }

  async getEnabledPreferencesMap(scope: OwnerScope): Promise<Partial<Record<PreferenceKey, string>>> {
    const enabled = await this.isMemoryEnabled(scope);
    if (!enabled) return {};
    const prefs = await this.listPreferences(scope);
    const map: Partial<Record<PreferenceKey, string>> = {};
    for (const p of prefs) {
      if (p.enabled && p.confirmedByUser) {
        map[p.key] = p.value;
      }
    }
    return map;
  }

  async setPreference(input: {
    scope: OwnerScope;
    key: string;
    value: string;
    confirmed: boolean;
    enabled?: boolean;
    source?: 'explicit_user' | 'ui_panel';
  }): Promise<UserPreferenceView> {
    if (!input.confirmed) {
      throw new Error(
        'Memory writes require explicit user confirmation (confirmed=true) per G2-07 policy.'
      );
    }

    const parsedKey = PreferenceKeyEnum.safeParse(input.key);
    if (!parsedKey.success) {
      throw new Error(
        `Preference key '${input.key}' is not in the D-18 whitelist (${PREFERENCE_KEYS.join(', ')}).`
      );
    }

    const valCheck = validatePreferenceValue(parsedKey.data, input.value);
    if (!valCheck.valid || !valCheck.normalized) {
      throw new Error(valCheck.error || `Invalid value for preference '${parsedKey.data}'.`);
    }

    const cfg = loadConfig();
    const now = input.scope.now ?? new Date();
    const expiresAt = addDaysIso(now, cfg.context.preferenceRetentionDays);
    const normalizedVal = sanitizeTextForMemory(valCheck.normalized, {
      tenantId: input.scope.tenantId,
      userId: input.scope.userId,
      allowedIdentifiers: [valCheck.normalized],
      scrubDecimals: true
    }).text;

    let id = '';
    await runDb(async (db) => {
      const existing = await db.run(
        SELECT.from('sria.finance.UserPreferences')
          .columns('ID')
          .where({
            tenantId: input.scope.tenantId,
            userId: input.scope.userId,
            prefKey: parsedKey.data
          })
          .limit(1)
      );

      if (existing && existing.length > 0) {
        id = String(existing[0].ID);
        await db.run(
          UPDATE('sria.finance.UserPreferences')
            .set({
              prefValue: normalizedVal,
              enabled: input.enabled ?? true,
              confirmedByUser: true,
              source: input.source ?? 'ui_panel',
              expiresAt
            })
            .where({ ID: id, tenantId: input.scope.tenantId, userId: input.scope.userId })
        );
      } else {
        id = randomUUID();
        await db.run(
          INSERT.into('sria.finance.UserPreferences').entries({
            ID: id,
            tenantId: input.scope.tenantId,
            userId: input.scope.userId,
            prefKey: parsedKey.data,
            prefValue: normalizedVal,
            enabled: input.enabled ?? true,
            confirmedByUser: true,
            source: input.source ?? 'ui_panel',
            expiresAt
          })
        );
      }

      await db.run(
        INSERT.into('sria.finance.AuditEvents').entries({
          ID: randomUUID(),
          organizationId: input.scope.tenantId,
          workspaceId: 'user-memory',
          userId: input.scope.userId,
          action: 'PREFERENCE_SAVED',
          targetId: parsedKey.data,
          sourceSystem: 'MemoryService',
          metricVersion: 'g2-07',
          details: JSON.stringify({ key: parsedKey.data, enabled: input.enabled ?? true })
        })
      );
    });

    return {
      id,
      key: parsedKey.data,
      value: normalizedVal,
      enabled: input.enabled ?? true,
      confirmedByUser: true,
      source: input.source ?? 'ui_panel',
      updatedAt: now.toISOString(),
      expiresAt
    };
  }

  async deletePreference(
    scope: OwnerScope,
    key: string
  ): Promise<{ deleted: boolean; verifiedAbsent: boolean }> {
    const parsedKey = PreferenceKeyEnum.safeParse(key);
    if (!parsedKey.success) {
      return { deleted: false, verifiedAbsent: true };
    }

    let deletedCount = 0;
    await runDb(async (db) => {
      const existing = await db.run(
        SELECT.from('sria.finance.UserPreferences')
          .columns('ID')
          .where({ tenantId: scope.tenantId, userId: scope.userId, prefKey: parsedKey.data })
      );
      deletedCount = existing?.length ?? 0;
      if (deletedCount > 0) {
        await db.run(
          DELETE.from('sria.finance.UserPreferences').where({
            tenantId: scope.tenantId,
            userId: scope.userId,
            prefKey: parsedKey.data
          })
        );
        await db.run(
          INSERT.into('sria.finance.AuditEvents').entries({
            ID: randomUUID(),
            organizationId: scope.tenantId,
            workspaceId: 'user-memory',
            userId: scope.userId,
            action: 'PREFERENCE_DELETED',
            targetId: parsedKey.data,
            sourceSystem: 'MemoryService',
            metricVersion: 'g2-07',
            details: JSON.stringify({ key: parsedKey.data })
          })
        );
      }
    });

    const left = await runDb(async (db) => {
      const rows = await db.run(
        SELECT.from('sria.finance.UserPreferences')
          .columns('ID')
          .where({ tenantId: scope.tenantId, userId: scope.userId, prefKey: parsedKey.data })
      );
      return rows?.length ?? 0;
    });

    return { deleted: deletedCount > 0, verifiedAbsent: left === 0 };
  }

  async forgetAllMemory(scope: OwnerScope): Promise<{
    deletedPreferences: number;
    deletedConversations: number;
    verifiedAbsent: boolean;
  }> {
    const convs = await this.listConversations(scope, 100);
    for (const c of convs) {
      await this.deleteConversation(scope, c.conversationId);
    }
    const prefs = await this.listPreferences(scope);
    for (const p of prefs) {
      await this.deletePreference(scope, p.key);
    }

    const remaining = await runDb(async (db) => {
      const pCount = (
        await db.run(
          SELECT.from('sria.finance.UserPreferences')
            .columns('ID')
            .where({ tenantId: scope.tenantId, userId: scope.userId })
        )
      )?.length ?? 0;
      const cCount = (
        await db.run(
          SELECT.from('sria.finance.Conversations')
            .columns('ID')
            .where({ tenantId: scope.tenantId, userId: scope.userId })
        )
      )?.length ?? 0;
      return pCount + cCount;
    });

    return {
      deletedPreferences: prefs.length,
      deletedConversations: convs.length,
      verifiedAbsent: remaining === 0
    };
  }

  async getMemorySnapshot(scope: OwnerScope): Promise<MemorySnapshot> {
    const cfg = loadConfig();
    const [memoryEnabled, preferences, conversations] = await Promise.all([
      this.isMemoryEnabled(scope),
      this.listPreferences(scope),
      this.listConversations(scope, 20)
    ]);

    return {
      memoryEnabled,
      retentionPolicy: {
        conversationRetentionDays: cfg.context.retentionDays,
        summaryRetentionDays: cfg.context.summaryRetentionDays,
        preferenceRetentionDays: cfg.context.preferenceRetentionDays,
        provisionalAwaitingD13: true,
        provisionalAwaitingD18: true
      },
      preferences,
      whitelist: PREFERENCE_KEYS.map((k) => {
        const meta = PREFERENCE_WHITELIST_META[k];
        return {
          key: meta.key,
          label: meta.label,
          description: meta.description,
          ...(meta.allowedValues ? { allowedValues: [...meta.allowedValues] } : {}),
          patternDescription: meta.patternDescription,
          provisionalAwaitingD18: meta.provisionalAwaitingD18
        };
      }),
      conversations
    };
  }

  /**
   * Automated Storage Audit Scan (G2-07.4).
   * Inspects ALL rows in Conversations, Turns, ConversationSummaries, and UserPreferences
   * and verifies zero raw SAP ledger columns, raw tool output arrays, or sensitive leaks exist.
   */
  async runStorageAuditScan(allowedIdentifiers: readonly string[] = []): Promise<StorageAuditReport> {
    const findings: StorageAuditFinding[] = [];
    let scannedRows = 0;

    await runDb(async (db) => {
      const convRows = await db.run(SELECT.from('sria.finance.Conversations'));
      for (const r of convRows ?? []) {
        scannedRows += 1;
        for (const field of ['taskStateJson', 'pinnedFactsJson']) {
          if (r[field]) {
            try {
              const parsed = JSON.parse(r[field]);
              for (const iss of scanObjectForRawFinancialData(parsed, field)) {
                findings.push({ table: 'Conversations', rowId: String(r.ID), issue: iss });
              }
            } catch {
              findings.push({ table: 'Conversations', rowId: String(r.ID), issue: `${field}:invalid_json` });
            }
          }
        }
      }

      const turnRows = await db.run(SELECT.from('sria.finance.Turns'));
      for (const r of turnRows ?? []) {
        scannedRows += 1;
        for (const field of ['goalSummaryJson', 'toolDigestsJson', 'pinnedFactsJson']) {
          if (r[field]) {
            try {
              const parsed = JSON.parse(r[field]);
              for (const iss of scanObjectForRawFinancialData(parsed, field)) {
                findings.push({ table: 'Turns', rowId: String(r.ID), issue: iss });
              }
            } catch {
              findings.push({ table: 'Turns', rowId: String(r.ID), issue: `${field}:invalid_json` });
            }
          }
        }
        for (const textField of ['userTextFiltered', 'assistantTextFiltered']) {
          const val = r[textField];
          if (typeof val === 'string' && /GLAccount|AccountingDocument|rawRecords|journalEntries/i.test(val)) {
            findings.push({ table: 'Turns', rowId: String(r.ID), issue: `${textField}:raw_ledger_term` });
          }
          if (typeof val === 'string' && /(?:[$€£¥₹]\s?\d|\bsk-[A-Za-z0-9]{12,}\b|\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]{4}){2,})/.test(val)) {
            findings.push({ table: 'Turns', rowId: String(r.ID), issue: `${textField}:unredacted_sensitive_value` });
          }
        }
      }

      const sumRows = await db.run(SELECT.from('sria.finance.ConversationSummaries'));
      for (const r of sumRows ?? []) {
        scannedRows += 1;
        try {
          const parsed = JSON.parse(r.summaryJson);
          for (const iss of scanObjectForRawFinancialData(parsed, 'summaryJson')) {
            findings.push({ table: 'ConversationSummaries', rowId: String(r.ID), issue: iss });
          }
        } catch {
          findings.push({ table: 'ConversationSummaries', rowId: String(r.ID), issue: 'summaryJson:invalid_json' });
        }
      }

      const prefRows = await db.run(SELECT.from('sria.finance.UserPreferences'));
      for (const r of prefRows ?? []) {
        scannedRows += 1;
        if (!PreferenceKeyEnum.safeParse(r.prefKey).success) {
          findings.push({ table: 'UserPreferences', rowId: String(r.ID), issue: `non_whitelisted_key:${r.prefKey}` });
        }
        if (!r.confirmedByUser) {
          findings.push({ table: 'UserPreferences', rowId: String(r.ID), issue: 'unconfirmed_preference' });
        }
      }
      void allowedIdentifiers;
    });

    return {
      clean: findings.length === 0,
      scannedRows,
      findings
    };
  }

  private _advanceTaskState(
    prev: TaskState,
    update: {
      conversationId: string;
      runId: string;
      goal: AgentGoal | null;
      activeDashboardId?: string | null;
      currency?: string | null;
      pinnedFacts: PinnedFact[];
      nowIso: string;
    }
  ): TaskState {
    const g = update.goal;
    const pinned = mergePinnedFacts(prev.pinnedFacts, update.pinnedFacts);

    if (!g || g.taskType === 'unsupported') {
      return {
        ...prev,
        conversationId: update.conversationId,
        activeRunId: update.runId,
        ...(update.activeDashboardId ? { activeDashboardId: update.activeDashboardId } : {}),
        pinnedFacts: pinned,
        updatedAt: update.nowIso
      };
    }

    const entities = g.entities.length > 0 ? [...g.entities] : prev.entities;
    const metrics = g.metrics.length > 0 ? [...g.metrics] : prev.metrics;
    const period =
      g.period.fiscalYear !== null
        ? { ...g.period }
        : prev.period;
    const comparisonPeriod = g.comparisonPeriod ?? prev.comparisonPeriod;
    const dimensions = g.dimensions.length > 0 ? [...g.dimensions] : prev.dimensions;

    return {
      conversationId: update.conversationId,
      lastTaskType: g.taskType,
      entities,
      period,
      comparisonPeriod,
      metrics,
      dimensions,
      currency: update.currency ?? prev.currency,
      pendingClarifications: g.missingInformation.map((m) => ({
        parameter: m.parameter,
        question: m.question.slice(0, 240)
      })),
      activeDashboardId: update.activeDashboardId ?? prev.activeDashboardId,
      activeRunId: update.runId,
      pinnedFacts: pinned,
      updatedAt: update.nowIso
    };
  }

  private _rowToConversationView(r: any): ConversationView {
    const fallbackState = emptyTaskState(String(r.ID));
    let taskState: TaskState = fallbackState;
    try {
      taskState = TaskStateSchema.parse(JSON.parse(r.taskStateJson));
    } catch {
      taskState = fallbackState;
    }
    let pinnedFacts: PinnedFact[] = [];
    try {
      pinnedFacts = JSON.parse(r.pinnedFactsJson || '[]');
    } catch {
      pinnedFacts = [];
    }
    return {
      conversationId: String(r.ID),
      title: String(r.title),
      status: r.status === 'ARCHIVED' ? 'ARCHIVED' : 'ACTIVE',
      lastTurnNumber: Number(r.lastTurnNumber ?? 0),
      lastCompactedTurn: Number(r.lastCompactedTurn ?? 0),
      lastActiveAt: r.lastActiveAt ? new Date(r.lastActiveAt).toISOString() : new Date().toISOString(),
      expiresAt: r.expiresAt ? new Date(r.expiresAt).toISOString() : null,
      taskState,
      pinnedFacts
    };
  }

  private _rowToTurnView(r: any): TurnView {
    return {
      turnId: String(r.ID),
      turnNumber: Number(r.turnNumber),
      runId: r.runId ?? null,
      userText: String(r.userTextFiltered),
      assistantText: r.assistantTextFiltered ?? null,
      goalSummary: r.goalSummaryJson ? JSON.parse(r.goalSummaryJson) : null,
      toolDigests: r.toolDigestsJson ? JSON.parse(r.toolDigestsJson) : [],
      compacted: Boolean(r.compacted),
      tokenCount: Number(r.tokenCount ?? 0),
      createdAt: r.createdAt ? new Date(r.createdAt).toISOString() : new Date().toISOString(),
      expiresAt: r.expiresAt ? new Date(r.expiresAt).toISOString() : null
    };
  }
}

let sharedConversationStore: ConversationStore | undefined;

export function getConversationStore(): ConversationStore {
  if (!sharedConversationStore) {
    sharedConversationStore = new ConversationStore();
  }
  return sharedConversationStore;
}
