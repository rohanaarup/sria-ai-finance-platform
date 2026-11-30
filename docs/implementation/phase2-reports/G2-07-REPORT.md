# Phase Report: G2-07 — Context, Memory & Compaction

**Phase:** G2-07 (`Pri P1 · Size L · Un-gated`)  
**Status:** Implemented and Verified (`CONTEXT_MEMORY=on` default; `CONTEXT_MEMORY=off` rollback switch)  
**Architecture Decision Record:** [ADR-016](../../architecture/DECISIONS.md#adr-016-bounded-context-assembly-structured-compaction--explicit-user-memory-g2-07-decisions-d-13--d-18)  
**Design Doc:** [CONTEXT-AND-MEMORY.md](../../ai/CONTEXT-AND-MEMORY.md)

---

## 1. Objective & Scope Delivered

Implemented bounded conversation continuity, task state tracking, structured compaction, sensitive-data filtering, retention TTL cleanup, reference resolution/re-fetching, and explicit user memory controls without storing raw financial records or exceeding model token ceilings.

### Key Deliverables
- **Data Model & Contracts:**
  - `apps/cap/db/conversation.cds` (imported in `schema.cds`): additive tables `Conversations`, `Turns`, `ConversationSummaries`, `UserPreferences`, `UserMemorySettings`; added `conversationId` and `contextUsedJson` to `AgentRuns` in `agent.cds`.
  - `packages/contracts/src/context-memory.ts`: section budgets, `PREFERENCE_KEYS` whitelist, `TaskStateSchema`, `StructuredSummarySchema`, `ContextUsedDisclosureSchema`, `ConversationViewSchema`, `MemorySnapshotSchema`.
  - `apps/cap/srv/lib/config/app-config.ts`: validated env vars `CONTEXT_MEMORY`, `CONTEXT_RETENTION_DAYS` (default `30`), `CONTEXT_SUMMARY_RETENTION_DAYS` (default `30`), `PREFERENCE_RETENTION_DAYS` (`0` = until deleted), `CONTEXT_MAX_TOKENS` (`6700`), `CONTEXT_COMPACT_AFTER_TURNS` (`4`), `CONTEXT_RECENT_TURNS` (`3`).
- **Context Engine & Security Controls (`apps/cap/srv/agent/context/`):**
  - `context-manager.ts`: 8-section budgeted assembly (`system_policy`, `user_role`, `workspace` [token-derived], `active_task_state`, `compacted_summary`, `recent_turns`, `retrieved_definitions`, `tool_result_digests`) with global ceiling enforcement and IDs-only `ContextUsedDisclosure`.
  - `sensitive-filter.ts`: pattern + allowlist sanitization (`sanitizeTextForMemory`, `sanitizeObjectForMemory`, `findSensitiveViolationsInText`, `scanObjectForRawFinancialData`).
  - `summary-schema.ts` & `compactor.ts`: structured compaction triggered on turn/token thresholds, preserving `pinnedFacts` verbatim and validating/repairing/dropping disallowed sensitive outputs ("drop on doubt").
  - `reference-resolver.ts`: resolves elliptical follow-ups (`"and for 2000?"`, `"same period"`, corrections, topic switches, comparative/variance follow-ups) against `TaskState` + `UserPreferences` after safety/glossary checks.
  - `retention-job.ts`: TTL cleanup with controlled `asOf` clock support and metadata-only audit logging.
  - `conversation-store.ts`: `(tenantId, userId)`-scoped persistence, verified deletion (`verifiedAbsent: true`), and automated `runStorageAuditScan()`.
- **Backend Services & Runtime Integration:**
  - `apps/cap/srv/memory-service.cds` & `.ts`: `/api/memory` service (`GetMemory`, `ListConversations`, `GetConversation`, `DeleteConversation`, `SetPreference`, `DeletePreference`, `ToggleMemory`, `ForgetMemory`, `ResolveReference`, `RunRetentionCleanup`).
  - `apps/cap/srv/ai/prompts/context-compaction.v1.md` & `apps/cap/srv/ai/goal/goal-service.ts` & `apps/cap/srv/agent/runtime/run-engine.ts`.
- **Frontend UI (`apps/web/src/`):**
  - `apps/web/src/components/memory/MemoryPanel.tsx`: "What SRIA remembers" panel to inspect/add/edit/pause/delete preferences, manage/delete conversation threads, disable/enable memory, or erase all memory.
  - `apps/web/src/components/memory/ContextUsed.tsx` & `memory-format.ts`: Run Inspector disclosure showing section names, token budgets/usage, and referenced IDs only.
  - Wired into `RunTimeline.tsx`, `AppShell.tsx`, `App.tsx`, `useAgentRun.ts`, `useFinanceWorkspace.ts`, and `api-client.ts`.

---

## 2. Verification Against Acceptance Criteria (`G2-07.1` – `G2-07.9`)

| Criterion | Verification & Measured Result | Evidence |
|---|---|---|
| **G2-07.1** Per-section budgets & total ceiling under adversarial history | **PASS** — Assembled 150 oversized turns + 50 defs + 40 large digests under `6700` and `900` token ceilings; every section `used <= allocated` and `total <= ceiling`. | [budget-compaction.test.ts](../../../tests/agent/context/budget-compaction.test.ts) |
| **G2-07.2** Compaction pinned-fact retention (`>= 95%`) & zero sensitive leak | **PASS** — **100%** pinned-fact retention across consecutive compactions; **0** sensitive leaks. | [budget-compaction.test.ts](../../../tests/agent/context/budget-compaction.test.ts) |
| **G2-07.3** Structured summary schema + allowlist rejection/regen/drop | **PASS** — Disallowed amounts (`$500,000`), `GLAccount`, IBANs, cross-tenant IDs rejected; 1-repair recovery and deterministic "drop on doubt" verified. | [budget-compaction.test.ts](../../../tests/agent/context/budget-compaction.test.ts) |
| **G2-07.4** No raw ledger rows or full tool outputs in memory tables | **PASS** — Automated `runStorageAuditScan()` scanned 6-turn compacted & 30-turn conversations containing hostile amounts/PII/SAP columns: **0 findings (`clean: true`)**. | [storage-audit.test.ts](../../../tests/agent/context/storage-audit.test.ts) |
| **G2-07.5** Explicit memory, whitelist, user edit/delete & non-recallability | **PASS** — Unconfirmed (`confirmed: false`) & non-whitelisted writes rejected; disabled/deleted preferences cannot be recalled (`verifiedAbsent: true`). | [memory-retention.test.ts](../../../tests/agent/context/memory-retention.test.ts) |
| **G2-07.6** Retention job removes expired turns/summaries (controlled clock) | **PASS** — At `T0 + 15d`: 0 rows purged. At `T0 + 31d`: expired conversation (`1`), turns (`5+`), and summaries purged while active preferences stay retained. | [memory-retention.test.ts](../../../tests/agent/context/memory-retention.test.ts) |
| **G2-07.7** Cross-tenant & cross-user isolation (HTTP tests) | **PASS** — `analyst_b` (cross-tenant) and `manager` (cross-user, same tenant) both received `404`/empty on `GetConversation`, `ListConversations`, `DeleteConversation`, `ResolveReference`, and hijack `StartRun`; `RunRetentionCleanup` restricted to `TenantAdmin` (`403` for analyst). | [memory-http.test.ts](../../../apps/cap/test/memory-http.test.ts) |
| **G2-07.8** D8 multi-turn follow-up resolution & Inspector disclosure | **PASS** — **32/32 (100.0%)** on `d8-context.jsonl` multi-turn scenarios (`>= 95%` gate) including **100%** security/unsupported refusal; `ContextUsed` validated on every run. | [d8-context-eval.test.ts](../../../tests/agent/context/d8-context-eval.test.ts), [d8-context.jsonl](../../../tests/eval/datasets/d8-context.jsonl) |
| **G2-07.9** Token usage per turn under ceiling across 30-turn conversation | **PASS** — Recorded across 30 live `RunEngine` turns: compacted summary activated at Turn 5; context tokens plateaued between `1,533` and `2,753` (41.1% of `6,700` ceiling); model usage peaked at `2,978` (`<< 60,000` run budget). | [d8-context-eval.test.ts](../../../tests/agent/context/d8-context-eval.test.ts) |

### Measured 30-Turn Token Curve (`G2-07.9`)
- **Turn 1:** `contextUsed = 251 / 6,700` · `runTokens = 1,571` · `compacted = false`
- **Turn 4:** `contextUsed = 1,634 / 6,700` · `runTokens = 2,470` · `compacted = false`
- **Turn 5 (Compaction triggered):** `contextUsed = 1,533 / 6,700` · `runTokens = 2,704` · `compacted = true`
- **Turn 12:** `contextUsed = 2,683 / 6,700` · `runTokens = 2,977` · `compacted = true`
- **Turn 24 (Peak):** `contextUsed = 2,753 / 6,700` (41.1%) · `runTokens = 2,978` · `compacted = true`
- **Turn 30:** `contextUsed = 2,041 / 6,700` (30.5%) · `runTokens = 2,932` · `compacted = true`

---

## 3. Open Human Decisions & Scope Disclosure

1. **Decision D-13 (Privacy / Security owner):** Retention defaults (`30` days for conversations/turns/summaries, preferences retained until deleted) and the sensitive-data pattern/allowlist definition are implemented cleanly via configuration (`CONTEXT_RETENTION_DAYS`, `CONTEXT_SUMMARY_RETENTION_DAYS`, `PREFERENCE_RETENTION_DAYS`) and flagged **provisional pending D-13 sign-off**.
2. **Decision D-18 (Finance):** The remembered preference whitelist (`defaultCompanyCode`, `defaultFiscalYear`, `preferredChartStyle`, `preferredLanguage`) is flagged **provisional pending Finance confirmation**.
3. **Evaluation Honest Scope:** `d8-context.jsonl` (32 multi-turn scenarios) ran offline against synthetic fixtures and deterministic/mock goal resolution (`aiMode = mock`); live LLM multi-turn evaluation waits for corporate provider approval (D-08/D-09). Zero live SAP or production claims are made.
4. **Rollback:** `CONTEXT_MEMORY=off` cleanly disables conversation/preference injection and storage, verified by automated rollback test.

---

## 4. Build, Typecheck & Test Summary

Executed across full monorepo on Node `v24.18.0`:
- `npm run build`: clean (`@sria/contracts`, `@sria/cap` CDS build, `@sria/web` Vite production bundle)
- `npm run typecheck`: clean (`0` errors across all workspaces)
- `@sria/contracts`: **8 / 8 passed**
- `@sria/cap`: **356 / 356 passed**
- `@sria/web`: **56 / 56 passed**
- Root (`tests/**/*.test.ts`): **188 / 188 passed**
- **Total:** **608 / 608 passed**, `0` failed, `0` skipped
