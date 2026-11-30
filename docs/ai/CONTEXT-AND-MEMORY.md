# Context, Memory & Compaction Architecture (`G2-07`)

**Status:** Implemented (`CONTEXT_MEMORY=on` default; `CONTEXT_MEMORY=off` rollback switch)  
**Architectural Principle:** *"Carry what matters, compact what doesn't, persist almost nothing sensitive."*  
**Pending Human Sign-Offs:**
- **Decision D-13** (Privacy / Security owner): Retention periods (`CONTEXT_RETENTION_DAYS=30`, `CONTEXT_SUMMARY_RETENTION_DAYS=30`, `PREFERENCE_RETENTION_DAYS=0` until deleted) and sensitive-data definition.
- **Decision D-18** (Finance): Final confirmation of the remembered preference whitelist (`defaultCompanyCode`, `defaultFiscalYear`, `preferredChartStyle`, `preferredLanguage`).

---

## 1. Memory Tiers & Data Governance

| Tier | Contents | Persistence | Retention (D-13) | Ownership Key | UI Surface |
|---|---|---|---|---|---|
| **Working memory (run)** | Goal, plan revisions, step digests, observations, budgets | Metadata & digests in `AgentRuns` / `AgentSteps` | Audit retention | `(tenantId, userId)` | Run Inspector |
| **Conversation context** | Last `K=3` filtered turns + structured `StructuredSummary` | `Conversations`, `Turns`, `ConversationSummaries` | 30 days (configurable TTL) | `(tenantId, userId)` | Thread selector / Memory panel |
| **Task state** | Confirmed entities, period, comparisonPeriod, metrics, dimensions, currency, active dashboard/run IDs, pinned facts | `Conversations.taskStateJson` | With conversation (30d) | `(tenantId, userId)` | Elliptical resolution |
| **User preferences** | D-18 whitelist (`defaultCompanyCode`, `defaultFiscalYear`, `preferredChartStyle`, `preferredLanguage`) | `UserPreferences` (only with `confirmed=true`) | Until deleted (`0` = no auto-expiry) | `(tenantId, userId)` | "What SRIA remembers" |
| **Workspace context** | Env tier, data source mode, `permittedEntities` (`EntityAccess`) | Derived per request (never persisted) | Transient | XSUAA / CAP token | Badges |
| **Tool-result digests** | `digestFields` allowlist + run/dashboard ref IDs | `Turns.toolDigestsJson` | With turn | `(tenantId, userId)` | Evidence / ContextUsed |

**Strictly Never Stored:** Raw SAP journal lines, GL accounts (`GLAccount`), accounting document IDs (`AccountingDocument`), posting dates (`PostingDate`), full tool outputs (`rows`, `records`), chain-of-thought, PII, or credentials.

---

## 2. Section-Budgeted Context Assembly

Implemented in `apps/cap/srv/agent/context/context-manager.ts`:

| Section | Default Cap (tokens) | Priority | Notes |
|---|---|---|---|
| `system_policy` | 1,200 | 1 | Immutable policy & security rules |
| `user_role` | 300 | 1 | Authenticated user ID & roles |
| `workspace` | 400 | 1 | Tenant tier & live `EntityAccess` set |
| `active_task_state` | 600 | 2 | Confirmed slots, `pinnedFacts`, enabled preferences |
| `compacted_summary` | 1,100 | 3 | Latest validated `StructuredSummary` |
| `recent_turns` | 900 | 4 | Up to `CONTEXT_RECENT_TURNS` (3) packed newest-first |
| `retrieved_definitions` | 700 | 5 | Executable semantic catalog definitions |
| `tool_result_digests` | 1,500 | 6 | Reference digests only |
| **Total Ceiling** | **6,700** | — | Configured via `CONTEXT_MAX_TOKENS` |

When raw candidate inputs exceed `totalBudgetTokens`, lower-priority sections are scaled/truncated cleanly so `totalTokensUsed <= totalBudgetTokens` is guaranteed unconditionally.

---

## 3. Compaction & Sensitive-Data Validation

1. **Trigger (`shouldCompactTurns`):** Fires when uncompacted turn count reaches `CONTEXT_COMPACT_AFTER_TURNS` (4) or uncompacted token volume reaches the threshold (~70% of `recent_turns` budget).
2. **Verbatim Keep:** Policy, `TaskState`, last 3 turns, and all `pinnedFacts` (`entity`, `period`, `metric`, `currency`, `dimension`, `approval`, `preference`, `decision`).
3. **Structured Compression (`StructuredSummary`):** Older turns fold into one versioned JSON summary containing `goals`, `confirmedParameters`, `decisions`, `openQuestions`, `artifactRefs`, `pinnedFacts`, and `fromTurn..toTurn`.
4. **Deterministic Sensitive Barrier (`validateStructuredSummary` & `sanitizeObjectForMemory`):** Rejects any summary containing monetary amounts (`$`, `€`, `USD`, decimals), unallowlisted numbers, banned SAP ledger keys, PII/secrets, or cross-tenant references. Model-proposed summaries that fail validation undergo bounded gateway repair (`maxRepairs = 2`) and fall back to deterministic `buildSafeStructuredSummary` ("drop on doubt").

---

## 4. Reference Resolution & Re-Fetching

- **Elliptical & Anaphoric Follow-Ups (`ReferenceResolver`):** Resolves `"and for 2000?"`, `"same period"`, `"compare it with 2000"`, `"why did it change?"`, `"actually, company 3000 instead"`, and `"Forget that, what is profit margin?"` using `TaskState` + `UserPreferences` (only after passing injection and glossary guards).
- **By-Reference Retrieval (`MemoryService.ResolveReference`):** Given a `runId` or `dashboardId`, re-verifies `(tenantId, userId)` ownership and `EntityAccess`, extracts saved query parameters only, and re-fetches live figures through `getPerformance(...)`.

---

## 5. Retention, Deletion & Rollback

- **Retention Cleanup (`retention-job.ts`):** Purges `Turns`, `ConversationSummaries`, `Conversations`, and optional expiring `UserPreferences` where `expiresAt <= asOf`, logging metadata-only counts to `AuditEvents`.
- **Verified Deletion (`DeleteConversation`, `DeletePreference`, `ForgetMemory`):** Deletes records scoped strictly to `(tenantId, userId)` and performs post-delete DB verification (`verifiedAbsent: true`).
- **Rollback Switch:** Setting `CONTEXT_MEMORY=off` disables persistence and multi-turn injection while leaving additive CDS tables untouched.

