# Architecture Decision Log (ADR)
## Sria Info Tech AI Finance Dashboard Generator

### Summary of Decisions
- **ADR-001**: Monorepo Architecture with Modular Monolith Backend (CAP) & React Frontend
- **ADR-002**: On-Demand Transient OData Retrieval vs. Bulk Data Replication
- **ADR-003**: Deterministic Financial Calculations vs. LLM Arithmetic
- **ADR-004**: Decoupling Development Coding Agent from Runtime LLM Provider
- **ADR-005**: Dual Data Provider Strategy (Mock-First Development & Gated Live SAP)
- **ADR-006**: Tiered Application Persistence (Local SQLite & Conditional SAP HANA Cloud)
- **ADR-007**: Schema-Constrained `DashboardSpec` vs. Dynamic Code/HTML Generation
- **ADR-011**: Finance semantic layer as versioned data (G2-01)
- **ADR-012**: FinancialPerformance data product between tools and sources (G2-02)
- **ADR-019**: Read-only S/4HANA adapter over OData via BTP Destination (G2-03)
- **ADR-013**: Decimal arithmetic for money (G2-01)

---

### ADR-001: Monorepo Architecture with Modular Monolith Backend & React Frontend
- **Status**: Approved
- **Context**: The project requires tight coordination between frontend UI components, backend CAP services, shared contract types, and domain documentation.
- **Decision**: Adopt a lightweight npm/pnpm workspaces monorepo containing `apps/web` (React + TypeScript + Vite), `apps/cap` (SAP CAP Node.js), and `packages/contracts` (shared domain and schema contracts). Avoid microservices, Kubernetes, or multi-repo overhead.
- **Consequences**:
  - *Positive*: Single repository, shared type contracts, simplified local development and CI/CD pipelines.
  - *Negative*: Workspace dependencies must be kept strictly bounded to prevent frontend code leaking into backend runtime.

---

### ADR-002: On-Demand Transient OData Retrieval vs. Bulk Data Replication
- **Status**: Approved
- **Context**: Financial stakeholders often ask if SAP accounting data should be synced or replicated into the custom application database.
- **Decision**: Financial transaction data will **NOT** be replicated or ingested into the Sria Info Tech database. All financial figures are queried on-demand from S/4HANA via OData APIs and transiently processed in memory.
- **Consequences**:
  - *Positive*: Guarantees SAP S/4HANA remains the single source of truth; zero data synchronization lag; eliminates compliance, data duplication, and storage liabilities.
  - *Negative*: Dashboard query latency depends on S/4HANA OData API response times. Large time horizons require server-side pagination and bounded query filters.

---

### ADR-003: Deterministic Financial Calculations vs. LLM Arithmetic
- **Status**: Approved
- **Context**: LLMs are probabilistic text predictors susceptible to subtle arithmetic errors, currency confusion, and rounding hallucinations.
- **Decision**: The runtime LLM is strictly prohibited from computing numbers, sums, ratios, or variances. All metric calculations are executed by deterministic, unit-tested TypeScript functions using approved accounting formulas from the Finance Metric Registry.
- **Consequences**:
  - *Positive*: 100% mathematical auditability, reproducible results, zero financial hallucinations.
  - *Negative*: Supported metrics must be explicitly registered and implemented in code; ad-hoc undefined metrics trigger clarification rather than instant output.

---

### ADR-004: Decoupling Development Coding Agent from Runtime LLM Provider
- **Status**: Approved
- **Context**: Gemini Flash is utilized during development as the coding assistant. There is a risk of conflating the developer's coding tool with the enterprise runtime AI service.
- **Decision**: Maintain strict architectural separation between the coding agent (Gemini Flash) and the application's runtime LLM provider. The runtime LLM client will be abstracted behind an `LLMProvider` interface, and provider selection will be finalized based on company governance, data-privacy approval, and deployment region.
- **Consequences**:
  - *Positive*: Prevents architectural lock-in; ensures enterprise governance compliance for customer data.
  - *Negative*: Requires mock LLM adapter implementation during local development until corporate provider approval is granted.

---

### ADR-005: Dual Data Provider Strategy (Mock-First Development & Gated Live SAP)
- **Status**: Approved
- **Context**: Access to live SAP S/4HANA systems and BTP destinations often incurs administrative and credential provisioning delays.
- **Decision**: Implement a `FinanceDataProvider` interface backed by two distinct implementations:
  1. `MockFinanceDataProvider`: Serves deterministic synthetic fixtures with identical schema signatures.
  2. `S4HanaODataFinanceDataProvider`: Connects to SAP via BTP Destination Service.
  Live SAP integration is a hard gated milestone requiring verified credentials and reconciliation sign-off.
- **Consequences**:
  - *Positive*: Development and testing proceed unblocked; UI and orchestration logic can be verified end-to-end immediately.
  - *Negative*: Developers must ensure synthetic fixtures strictly mirror real SAP payload edge cases (currency, dates, signs).

---

### ADR-006: Tiered Application Persistence (Local SQLite & Conditional SAP HANA Cloud)
- **Status**: Approved
- **Context**: Developers need rapid, zero-cost local execution without cloud service dependencies, while production requires enterprise persistence.
- **Decision**: Use CAP's native database abstraction to run SQLite for local development and tests. Configure SAP HANA Cloud as a deployment profile target, activated only when the BTP administrator verifies instance provisioning and entitlements.
- **Consequences**:
  - *Positive*: Fast developer onboarding; zero cloud cost for local testing; clean CDS portability.
  - *Negative*: Any database-specific native SQL features are disallowed (standard CDS query syntax must be maintained).

---

### ADR-007: Schema-Constrained `DashboardSpec` vs. Dynamic Code/HTML Generation
- **Status**: Approved
- **Context**: Allowing an LLM to generate raw HTML, JSX, or script code introduces severe Cross-Site Scripting (XSS) and stability vulnerabilities.
- **Decision**: The AI output compiler generates a strictly validated JSON structure (`DashboardSpec`). The React frontend renders this specification using pre-built, allowlisted React/Recharts widgets (cards, line charts, bar charts, tables).
- **Consequences**:
  - *Positive*: Complete XSS immunity from model output; uniform enterprise styling; robust error boundary protection.
  - *Negative*: Visual layouts are constrained to the pre-built widget catalog.


---

### ADR-011: Finance semantic layer as versioned data (G2-01)
- **Status:** Accepted (2026-11-27)
- **Context:** Metric meaning lived in four hard-coded objects and in prompt text; the approval gate was not enforced (F-03) and unused entities existed (F-13).
- **Decision:** Metric definitions, immutable versions with approval status and effective date, formula dependencies (DAG, cycle-checked at write time), dimensions and hierarchies, fiscal calendars, glossary aliases and source lineage are relational CDS tables (`apps/cap/db/semantic.cds`). The planner, the `get_finance_metrics` tool, the intent service and the calculator all read the same `SemanticCatalog` snapshot. Changes go through `SemanticService.proposeMetricVersion` → `approveMetricVersion` (MetricApprover scope, four-eyes). Glossary resolution runs before any model call. `SEMANTIC_LAYER=off` restores the legacy catalog as a rollback switch.
- **Consequences:** Results carry the metric version used. Tenant-specific metrics can be defined and approved, but executing new metric ids through the dashboard pipeline still requires widening `MetricIdEnum` (planned with the tool platform, G2-06).
- **Revisit when:** more than ~20 metrics or a BI semantic layer (Datasphere) becomes the source of meaning.

### ADR-013: Decimal arithmetic for money (G2-01, decision D-03)
- **Status:** Accepted (2026-11-27)
- **Decision:** decimal.js (arbitrary-precision decimal) instead of integer minor units, because ratios and percentages need division. Provider amounts are converted through their string form. Rounding is ROUND_HALF_UP to each metric's declared decimals, once per metric; derived metrics use their dependencies' rounded values.
- **Enforcement:** a test scans calculation code for binary floating-point money operations (`Math.round`, `parseFloat`, arithmetic on `.amount`).
- **Revisit when:** a Finance policy requires banker's rounding or currency-specific minor units.

### ADR-012: FinancialPerformance data product between tools and sources (G2-02)
- **Status:** Accepted (2026-11-27)
- **Context:** Tools called the single-entity provider interface directly (no multi-entity queries, paging, cancellation, freshness or quality flags), and nothing stopped a handler from reading any company.
- **Decision:** A domain-level data product (`getPerformance`) is the only path to figures. It validates business queries against the semantic layer, enforces bounds (rejecting rather than truncating), applies entity-level authorization from the `EntityAccess` table (D-17), reads through a v2 source adapter (paged, abortable, capability-described), checks quality, reports per currency without FX conversion, and returns provenance v2. An import-boundary test forbids tools and handlers from importing providers; an adapter conformance suite gates every adapter.
- **Consequences:** SAP names stay inside adapters; S/4HANA (G2-03) must pass the conformance suite. Duplicate posting keys are flagged, not silently removed.
- **Revisit when:** an approved FX rate source exists (then converted views can be added alongside per-currency ones) or result sizes need push-down aggregation instead of row retrieval.

### ADR-019: Read-only S/4HANA adapter over OData via a BTP Destination (G2-03)
- **Status:** Proposed — built and tested against a simulator; **not accepted** until verified against a real system and signed by Finance (see `docs/sap/RECONCILIATION-LOG.md`).
- **Context:** The S/4HANA provider threw unconditionally. No verified service, field list, sign convention or connection existed.
- **Decision:** An adapter implementing the v2 adapter contract reads journal-entry lines with OData GET requests only. The connection is a BTP Destination resolved by name through the SAP Cloud SDK (credentials, token exchange and the Cloud Connector path stay in the platform). Before the first data call the service `$metadata` is read and every selected field must exist in it. Failures are typed (AUTH, NOT_FOUND, BAD_QUERY, THROTTLED, TIMEOUT, UNAVAILABLE, SOURCE_ERROR, MALFORMED); only transient ones are retried (exponential backoff with jitter, honouring Retry-After) behind a circuit breaker. Rows are validated with Zod before mapping, and a mismatch fails the whole page rather than dropping money. Revenue/expense classification, ledger and amount convention are configuration (`S4_*`), because they depend on the customer's system and are confirmed by reconciliation. Every call is audited without values. An outage is an error, never a fall back to synthetic data.
- **Consequences:** Reaching a real system needs people (BTP admin, SAP owner, Finance, security) and cannot be completed by a coding agent. The simulator proves the adapter's behaviour, not SAP's.
- **Revisit when:** the real `$metadata` differs from the candidate (D-07), or principal propagation (D-05) replaces the technical user.

### ADR-015: One LLM gateway; the model only proposes (G2-04)
- **Status:** Accepted (2026-11-27) for the gateway design; the live provider choice (D-08) is still open.
- **Context:** Model calls were made directly from feature code with no budget, redaction, retry policy, versioned prompts or usage record.
- **Decision:** Every model call goes through `LLMGateway`: route, redact, budget check, hard timeout, retry only on 429/5xx, circuit breaker, strict schema validation with at most two repairs, and a metadata-only usage record. Providers are adapters (mock, replay, OpenAI-compatible, Anthropic). Live providers refuse to start without a recorded approval.
- **Consequences:** The model returns an `AgentGoal` and nothing else; ordinary code validates it. No tools or data rows are given to the model in this step.
- **Revisit when:** a provider is approved (D-08/D-09) or streaming/multi-turn use is needed.

### ADR-018: Evaluation before trust (G2-04)
- **Status:** Accepted (2026-11-27) as a method. Datasets are AI-drafted and **pending Finance review**.
- **Decision:** 212 intent cases and 52 injection cases, kept independent of the mock model, scored by a harness (accuracy, slot F1, clarification accuracy, refusal recall, adversarial safety). A recorded baseline is a regression gate in replay mode; injection tests also run against a deliberately compromised model.
- **Consequences:** Baseline numbers are measured on the mock (SIMULATED), not a real model. Real-model numbers need an approved provider and the opt-in live run.
- **Revisit when:** Finance reviews the datasets or a live model is evaluated.

---

### ADR-008: Bounded Plan–Act–Observe Agent Runtime with Server-Side Budgets & Step Idempotency (G2-05, Decision D-10)
- **Status:** Accepted (2026-11-30)
- **Context:** The Phase 7 linear orchestrator executed a single plan open-loop with no crash recovery, no per-step idempotency, no abortable tool cancellation, no deterministic result observation, and no bounded replanning.
- **Decision:** All agentic execution runs through a persisted 13-state finite state machine (`CREATED` → `UNDERSTANDING` → `PLANNING` → `ACTING` ⇄ `OBSERVING` → `REPLANNING` → `RESPONDING` → `COMPLETED` | `FAILED` | `CANCELLED`, plus `AWAITING_USER` and `AWAITING_APPROVAL`), guarded by server-side budgets (`maxSteps`, `maxToolCalls`, `maxReplans`, `toolTimeoutMs`, `runTimeoutMs`, `maxModelCalls`, `maxTokens`), per-call `AbortController`, exponential backoff with jitter on transient errors for retry-safe tools only, canonical `sha256(runId, stepId, tool, canonicalArgs)` idempotency keys, and backend `PlanValidator` checks before any proposed or revised step executes. Under Decision D-10 (`AGENT_INTERRUPTED_POLICY=resume` default), interrupted runs resume from their last completed step boundary for retry-safe tools; `fail` marks them `FAILED(INTERRUPTED)`.
- **Consequences:** Bounded cost and latency; replay-safe crash recovery without duplicate external calls; raw SAP ledger rows and chain-of-thought are never persisted into `AgentRuns`, `AgentSteps`, `AgentEvents`, or `PlanRevisions`. Legacy `Orchestrator` delegates when `AGENT_RUNTIME=on` and stays available behind `AGENT_RUNTIME=off` with verified metric parity.
- **Revisit when:** Stateful write tools or parallel DAG step execution arrive in G2-06 / G2-08.

### ADR-009: Redacted Append-Only Event Stream (`AgentEvents`), SSE with `Last-Event-ID` Resume, and Polling Fallback (G2-05)
- **Status:** Accepted (2026-11-30)
- **Context:** The frontend showed a client-simulated progress indicator that could drift from actual backend execution.
- **Decision:** The runtime emits strictly monotonic (`seq = 1, 2, ...`) structured `AgentEvent` records persisted in `AgentEvents` and streamed over `GET /api/agent/runs/:runId/events` (`text/event-stream`) with CAP authentication + strict `tenantId` AND `userId` ownership enforcement, `Last-Event-ID` / `lastEventId` gapless replay, periodic keepalives, and automatic client polling fallback via `AgentService.GetRun`. All event summaries, purposes, and tool arguments pass redaction before persistence or transmission.
- **Consequences:** The Run Inspector v1 UI is strictly server-driven; reconnections never miss or duplicate events. BTP AppRouter/Cloud Foundry chunked SSE buffer flushing in production remains to be confirmed by operations.
- **Revisit when:** Multi-instance horizontal scaling requires a shared pub/sub broker (Redis/Event Mesh) behind `RunEventBus`.

### ADR-017: Deterministic Observer & Numeric Grounding Verification Before Response Release (G2-05)
- **Status:** Accepted (2026-11-30)
- **Context:** Tool outputs can be empty, partial, permission-denied, timed out, or carry quality warnings, and natural-language summaries generated by models can hallucinate figures.
- **Decision:** Every tool attempt passes through a deterministic `Observer` emitting `CONTINUE | RETRY | REPLAN | ASK_USER | FINISH | FAIL` before advancing or terminating the run. Final prose answers from `Responder` undergo deterministic numeric extraction and grounding verification against observed figures (with at most 1 model regeneration on mismatch, then deterministic templated fallback with `0` ungrounded numbers).
- **Consequences:** Next actions demonstrably depend on observations (`>= 8` scenarios tested), empty periods automatically trigger bounded replanning, and zero ungrounded numerical claims reach users.
- **Revisit when:** Qualitative/explanatory metrics (G2-06) introduce derived percentages computed inside controlled skills.

### ADR-010: Governed Tool Platform, §11 Manifests, Skill Constraints & Digest-Only Context (G2-06)
- **Status:** Accepted (2026-11-30); Decision **D-11** (Finance approval of anomaly/variance methodology) and Decision **D-12** (Product Owner confirmation of P0/P1 list and export formats) open for human sign-off.
- **Context:** Phase 7 registered a single tool (`get_finance_metrics`) without a complete manifest contract, client follow-ups routed through an ad-hoc keyword classifier (`ApiClient.processFollowUp` / `FollowUpRouter`), and comparative/variance/reporting skills were stubbed out.
- **Decision:**
  1. **ToolRegistry v2 & §11 Manifests:** Every tool must declare all 19 §11 manifest fields (`name`, `version`, `family`, `priority`, `purpose`, `input`, `output`, `permissions`, `risk`, `approval`, `idempotency`, `timeoutMs`, `retry`, `dataClass`, `digestFields`, `audit`, `failure`, `outputDigest`, `execute`); registration fails immediately if any field is missing. Outward-facing tools (`share_dashboard`, `send_email`, `post_webhook`, `external_export`) are explicitly blocked from registration until G2-08 approval workflows exist.
  2. **Defense-in-Depth Argument & Digest Controls:** Registry validates argument byte size (`<= 16 KB`), nesting depth (`<= 6`), prototype pollution keys (`__proto__`, `constructor`, `prototype`), null bytes, role permissions, and strict Zod schemas before execution. Model-bound tool results pass strictly through `digestFields` allowlists and neutralized `<data type="tool_output">` delimiters.
  3. **Skill Templates & Decimal Analytics:** `create_dashboard`, `answer_question`, `compare`, `explain_variance`, `explain_metric`, and `modify_dashboard` constrain planner proposals while all financial deltas, contribution shares, trends, and variances execute in `decimal.js` (`ROUND_HALF_UP`) without implicit FX conversion. `detect_anomalies` is marked `PROVISIONAL_AWAITING_D11`.
  4. **Follow-Up Classifier Retirement:** Client follow-up keyword routing is removed from `apps/web` (`handleFollowUp` sends `currentSpecJson` to `AgentService.StartRun`), and server `FollowUpRouter` delegates through `RunEngine`. Presentation edits (`set_chart_type`, `rename`, `add_widget`, `remove_widget`) execute with zero data-provider calls.
- **Consequences:** All 18 P0/P1/P2 tools share uniform authorization, timeouts, idempotency, provenance v2 citations, and metadata-only audit logging; the Run Inspector renders structured comparison, variance, and report viewers plus an "Explain how this was produced" drawer.
- **Revisit when:** Approval gates and `share_dashboard` are introduced in G2-08 (and when D-11 / D-12 human decisions are recorded).

---

### ADR-016: Bounded Context Assembly, Structured Compaction & Explicit User Memory (G2-07, Decisions D-13 & D-18)
- **Status:** Accepted (2026-11-30); Decision **D-13** (retention periods & sensitive-data definition) and Decision **D-18** (preference key whitelist) carry provisional engineering defaults pending Privacy/Security & Finance sign-off.
- **Context:** Requests prior to G2-07 were stateless across runs, forcing follow-up continuity to rely on client-side `DashboardSpec` payloads without persistent conversation threads, bounded token budgets, structured compaction, retention TTLs, or explicit user memory controls.
- **Decision:**
  1. **Tenant+User-Scoped Additive Schema (`apps/cap/db/conversation.cds`):** Persist `Conversations`, `Turns`, `ConversationSummaries`, `UserPreferences`, and `UserMemorySettings` keyed strictly by `(tenantId, userId)` behind rollback flag `CONTEXT_MEMORY=on|off`.
  2. **Budgeted Assembly (`ContextManager`):** Assemble 8 prioritized sections (`system_policy`, `user_role`, `workspace` [token-derived, never stored], `active_task_state`, `compacted_summary`, `recent_turns`, `retrieved_definitions`, `tool_result_digests`) under configurable ceilings (`CONTEXT_MAX_TOKENS=6700`). Expose a IDs-and-tokens-only `ContextUsedDisclosure` in `AgentRunView` and Run Inspector (`ContextUsed.tsx`).
  3. **Structured Compaction & Sensitive Filter:** Once uncompacted turns pass `CONTEXT_COMPACT_AFTER_TURNS` (4), fold older turns into schema-validated `StructuredSummary` records while retaining `TaskState`, last `K=3` turns, and `pinnedFacts` verbatim. All persisted strings/objects pass `sanitizeTextForMemory` / `sanitizeObjectForMemory`; any summary containing disallowed amounts, ledger columns, PII/secrets, or cross-tenant references is rejected, repaired, or replaced deterministically ("drop on doubt").
  4. **Explicit Memory & Reference Re-Fetch (`MemoryService`):** Preference writes require `confirmed=true` and membership in the D-18 whitelist (`defaultCompanyCode`, `defaultFiscalYear`, `preferredChartStyle`, `preferredLanguage`). Elliptical follow-ups (`ReferenceResolver`) bind against `TaskState`; reference retrieval (`ResolveReference`) re-verifies ownership + `EntityAccess` and re-fetches live numbers via `FinancialPerformance`.
  5. **Retention & Verified Forgetting:** `runRetentionCleanup` purges expired conversations/turns/summaries (provisional 30d TTL) while preserving confirmed preferences until explicitly deleted (`verifiedAbsent` checked on delete).
- **Consequences:** Token growth plateaus well below ceiling across 30+ turn conversations while preserving follow-up accuracy (`D8`) and storing zero raw ledger rows or monetary figures in memory tables.
- **Revisit when:** D-13 (Privacy/Security) or D-18 (Finance) changes default retention periods or preference keys, or when G2-09 introduces consolidated workspace task rails.

---

### ADR-019: Typed Policy Decision Point, Bound Approvals & Human-in-the-Loop Controls (G2-08, Decisions D-14 & D-15)
- **Status:** Accepted (2026-12-01); Decision **D-14** (approval thresholds & sensitive-tool classification) and Decision **D-15** (second-person separation for org-wide sharing/deletion vs. single-user private scope) carry provisional engineering defaults pending Security/Product sign-off.
- **Context:** G2-06 blocked outward-facing `share_dashboard` and G2-05/G2-07 left `AWAITING_APPROVAL` and `PAUSED` control surfaces without a formal Policy Decision Point, cryptographic approval binding, Plan Preview, or step-level pause/resume/edit controls.
- **Decision:**
  1. **Typed Policy Decision Point (`PolicyDecisionPoint` & `POLICY_RULES`):** Evaluate step & plan execution deterministically using only trusted metadata (`tool`, §11 manifest `risk`/`approval`/`dataClass`, verified `userRoles`, environment `tier`, permitted entities, scope expansion, cost estimate). Free-text user prompts and LLM prose can never alter a policy decision. Every `ALLOW`, `REQUIRE_APPROVAL`, and `DENY` is persisted with its catalogued `reasonCode` in `PolicyAuditLogs` and `AuditEvents`.
  2. **Permanently Blocked Write-Back & Approval-Gated Registration:** Register `share_dashboard` (`on-share`, `high`), `delete_dashboard` (`always`, `high`), and `export_report` (`always`, `medium`) behind mandatory bound approvals; permanently prohibit SAP write-back and external exfiltration tools in `ToolRegistry` and policy rules (`DENY_SAP_WRITE_BACK`, `DENY_EXTERNAL_EXFILTRATION`).
  3. **Cryptographically Bound `ApprovalRequests` & Fail-Safe Expiry:** Bind every `ApprovalRequests` row (`apps/cap/db/approval.cds`) to `(tenantId, runId, stepId, tool, sha256(canonicalArgs), requesterId, expiresAt)`. Tampered arguments (`ARGS_HASH_MISMATCH`), cross-run/cross-step/cross-user replays, and expired approvals all fail closed (`EXPIRED` never auto-approves). Organization-wide sharing/deletion enforces Decision D-15 (`decidedBy !== requesterId`) across `RunApprover`/`FinanceManager`/`TenantAdmin`.
  4. **Plan Preview, Pause/Resume & Scope-Expanding Replans:** Plans exceeding D-14 thresholds (`>3` steps or `>2` distinct entities) halt at `AWAITING_APPROVAL` with a structured `PlanPreview`. `EditPlan` invalidates affected bound approvals and re-validates through `PlanValidator`. `PauseRun`/`ResumeRun`/`RetryStep` pause cleanly at step boundaries and carry forward completed unchanged steps across replans; scope-expanding replans (`detectScopeExpansion`) re-enter `PolicyDecisionPoint` and request fresh approval before executing new entities/tools.
- **Consequences:** Sensitive actions cannot bypass bound approvals even on direct `StepExecutor` calls; UI Plan Preview, Approval Inbox, and ARIA-live `RunControls` keep human operators in control. `POLICY_ENGINE=off` acts as an explicit configuration rollback toggle.
- **Revisit when:** Security/Product finalizes D-14/D-15 thresholds or G2-09/G2-11 adds production observability and multi-approver quorum workflows.

---

### ADR-020: End-to-End OpenTelemetry Runtime, Cost Guardrails & Ratcheting §16 Evaluation Gate (G2-10, Decisions D-19 & D-20)
- **Status:** Accepted (2026-12-01); Decision **D-19** (SAP BTP Cloud Logging entitlement & collector endpoint) and Decision **D-20** (production SLO & USD cost thresholds) carry explicit provisional defaults and fail-closed startup checks pending Operations & Finance sign-off.
- **Context:** Before G2-10, agent telemetry existed primarily per-run without unified structured correlation logging, cross-run percentile SLO tracking, enforced per-run/per-tenant USD cost caps, audit completeness verification, HTTP cross-tenant matrix probes, SBOM/secret CI checks, or a unified D1–D10 ratcheting evaluation gate.
- **Decision:**
  1. **Typed Telemetry & Audit Completeness (`apps/cap/srv/lib/telemetry/*`, `@sria/contracts`):** Introduce `TelemetryRuntime` coordinating `StructuredLogger` (secret/email/amount redacted JSON logs with `X-Correlation-Id`), `MetricsCollector` (p50/p95 latency, tool error rate, cost per completed task, per-run & per-tenant daily USD caps throwing `CostCapExceededError`), 6 operational alert rules (`alerts.ts`), and `runAuditCompletenessCheck()` (`audit-checker.ts`) requiring 100% run->event->trace completeness.
  2. **Unified §16 Evaluation Suite & Ratcheting Gate (`tests/eval/`):** Maintain datasets D1–D10 (`659` total evaluation cases across intent, planning, tool arguments, observer recovery, grounding, OWASP/agent adversarial attacks, cross-tenant HTTP probes, bounded context, golden finance arithmetic, and usability). Commit non-regressing thresholds in `tests/eval/gate-config.json` enforced in CI (`.github/workflows/ci.yml` & `.github/workflows/eval.yml`). Auxiliary LLM-as-judge scoring is permanently banned as a sole CI gate (`soleGateForbidden: true`) and calibrated strictly against human-labeled anchors.
  3. **Admin-Only Quality & Telemetry View (`QualityPage.tsx`, `GetQualityMetrics`, `CheckAuditCompleteness`):** Surface read-only TenantAdmin telemetry, SLO compliance, operational alert indicators, audit completeness results, and §16 gate status gated strictly on `TenantAdmin` role on the CAP backend and `maxVisibility === 'admin'` in React.
  4. **CI Dependency Audit, Secret Scan & CycloneDX SBOM (`scripts/security-sbom.mjs`):** Run regex secret scanning across tracked source files, `npm audit --audit-level=high`, and deterministic CycloneDX 1.5 SBOM emission on every CI build and nightly evaluation workflow.
- **Consequences:** Regressions below committed baselines, cross-tenant HTTP leaks, approval bypasses, ungrounded numbers, cost runaways, or secret leaks fail CI deterministically before reaching pilot environments. Emergency rollback switches: `TELEMETRY_ENABLED=off` and `EVAL_GATE_MODE=report_only`.
- **Revisit when:** Operations provides verified BTP Cloud Logging entitlement/endpoint (D-19) or Finance adjusts production SLO/USD caps (D-20).

---

### ADR-023: Platform adapters behind the existing contract; plan → template → validator, never free SQL (G2-12, Decisions D-22 & D-23)
- **Status:** **Proposed** (2026-12-03). The design is built and proven against a **simulator**; it has not been run against a real Fabric tenant and Finance has not reviewed the gold-layer contract. It becomes Accepted when `docs/data/FABRIC-FIELD-EVIDENCE.md` holds live evidence and the Finance owner has reviewed `docs/data/GOLD-LAYER-CONTRACT.md`. **D-22** (first platform: proposed default Fabric lakehouse) is not confirmed by the sponsor; **D-23** (SAP route and entitlement) is **open** (`docs/data/SAP-TO-GOLD-ROUTE.md`).
- **Context:** The platform could read one real kind of source (S/4HANA OData, simulator-tested only) and one synthetic source. The target architecture assumes governed access to enterprise data platforms. Nothing existed for a platform source: no registry, no query-plan layer, no platform data contract, no way to stop a model or a user from influencing a query.
- **Decision:**
  1. **Each platform is a `FinanceSourceAdapter`** (the G2-02 contract and conformance suite). `FabricLakehouseAdapter` reads one allowlisted gold view over the lakehouse SQL analytics endpoint; the Datasphere adapter is a **fixture-only slot, flagged off and labelled not live**. The data product, tools and dashboards do not learn which platform answered.
  2. **No free-form SQL, ever.** The adapter hands the transport a statement built only from **fixed templates** (`query-builder.ts`) from a **strict typed `QueryPlan`** that has no field for SQL text, table or column names. Values are bound parameters; the tenant predicate and the company-code predicate are mandatory; a row window is mandatory. An **independent validator** re-checks the final statement (read-only single SELECT, one allowlisted source directly followed by the tenant predicate, parameters, columns, limits) and requires it to equal a fresh rebuild from the plan. The tenant comes only from the verified request; every returned row is checked to carry it.
  3. **References only.** `DataSourceReferences` is extended additively (CDS `extend`) with endpoint/credential **aliases**, capability flags, owner, classification, status and a verified flag. The contracts reject any value shaped like a URL, connection string, token or key. Secrets are read at connect time from a secret source (`FABRIC_CRED__<ALIAS>` now, a managed store in G2-15) and never stored, logged or audited. Hosts are reachable only if listed in an egress allowlist.
  4. **Quality rules surface as provenance flags.** Three additive codes (`UNBALANCED_DOCUMENT`, `MISSING_CURRENCY`, `INVALID_PERIOD`) join the existing ones. Currency-less postings are reported under the placeholder currency **`XNA`** (not `XXX`, which existing tools treat as a wildcard).
  5. **Unverified platforms are refused in pilot and production**, at startup (configuration) and at run time (registry rows). A tenant with several ACTIVE connections is refused rather than guessed.
  6. **The SQL driver (`tedious`) is an optional, lazily loaded dependency**, installed at the live-connect step (about 49 packages including Azure identity libraries), so no supply-chain surface is added before a tenant exists.
- **Alternatives considered:** letting a model write SQL (rejected: prompt-injection and data-leak path, no way to prove tenant isolation); a generic query layer (rejected: no use case); reading SAP tables directly from the platform adapter (rejected: SAP names stay upstream of the gold layer); installing the driver by default (rejected: unverifiable now and heavy).
- **Consequences:** Every future platform passes the same conformance suite and the same query policy. Template maintenance grows with the gold contract. Live behaviour (token audience, driver error numbers, role needed, real column types) is **unproven** and is a named checkpoint, not an assumption.
- **Revisit when:** a platform needs query shapes the templates cannot express (with an approved reviewer), live evidence contradicts a candidate setting, or D-23 selects a route that changes the gold contract.

### ADR-024: Data versions, variance, and the semantic layer as the single source of KPI meaning for BI (G2-13, Decisions D-25 and D-28; D-24, embedding, is G2-14's)
- **Status:** **Proposed** (2026-12-05). Built and proven on synthetic data and a simulator. No Power BI model exists, no budget source has been chosen (D-28), and Finance has not signed any golden example. It becomes Accepted when a live parity run against a real model passes with **Finance-signed** examples.
- **Context:** Finance questions are rarely "what happened" alone: they are "against budget". The platform could only read actuals. Separately, once Power BI exists, the same KPI would be defined twice (in the engine and in the BI model), and the two would drift.
- **Decision:**
  1. **A data version is part of every query, cache key, audit hash and provenance record.** Values: `actual` (default, so existing callers are unchanged), `budget`, `forecast`, `scenario`. A source that cannot serve a version **refuses**; it never answers with actuals instead. Plan reads use a separate fixed template over a separate plan view carrying a bound `data_version` predicate; the validator checks it independently. Plan versions are **off by default** per connection.
  2. **Variance is computed by the backend, exactly.** Two separate governed reads (actual and plan) are joined by group **and currency**. `variance = actual − plan`; `variance % = variance ÷ |plan| × 100` for currency metrics only, null when the plan is zero; percent metrics report percentage points. A group present on one side only is reported as missing, never invented. Nothing is converted between currencies.
  3. **The semantic layer is the only place a KPI is defined.** Power BI implements approved definitions; it does not define them. `bi-export.ts` generates the DAX measures and a machine-readable definition from the approved metrics, and hashes the result, so a changed metric version changes the export hash. Pilot and production exports contain only Finance-approved metrics.
  4. **Parity is proven three ways:** Finance-owned golden examples ↔ engine ↔ BI model, within a stated tolerance. Golden examples marked `SYNTHETIC_PROVISIONAL` cannot support a sign-off, and a simulated BI side is labelled SIMULATED and is never evidence about Power BI.
  5. **The Power BI client is a test/script path only**, never product runtime, built to Microsoft's documented request shape and limits (one query per call, 120 requests per minute), with every interpolated value pattern-checked and the token and response bodies kept out of errors.
- **Alternatives considered:** letting Power BI own the definitions (rejected: two truths, no audit trail); computing variance in DAX or in the model (rejected: not testable here and not exact in our rounding rule); defaulting plan data on (rejected: no budget source is decided); returning actuals when a plan is missing (rejected: a silently wrong answer is worse than a refusal).
- **Consequences:** Every number a user sees names its version. Adding a metric means approving it in the semantic layer and regenerating the BI specification. Behaviour of a real model for empty groups (blank versus zero), row-level security under a service principal, and the token audience are **unproven** and are named checkpoints.
- **Revisit when:** D-28 selects a budget source (its shape may change the plan-view contract), a live parity run disagrees with the engine, or the BI tool changes.

---

### ADR-025: BI-aware agent tools, link-first reports, and an embed-token service that is off by default (G2-14, Decision D-24 prepared, not taken)
- **Status:** **Proposed** (2026-12-05). Built and tested on synthetic data and stand-ins. No BI tenant, embedding capacity or real embed provider exists. **D-24** (Power BI embedding model) is **open** and **D-25** (SAC) is unverified, so neither is decided here. It becomes Accepted when a real report link has been opened by a signed-in user in a pilot tenant, and, if embedding is chosen, when a real provider passes the same controls with a live token.
- **Context:** Users ask for numbers "against budget" and want to open the matching BI report. The agent could do neither, and the interface labelled every number "Live SAP" regardless of where it came from.
- **Decision:**
  1. **Three read-only tools.** `list_data_sources`, `get_variance_vs_plan`, `open_bi_report`; `get_finance_metrics` gains optional `dataVersion` and `source` (v2.1.0). All pass the §11 manifest rules and are covered by existing policy rules (no new approval).
  2. **Link first, embed later.** A report is a registered, validated https link. Embedding is behind `BI_EMBED` (default off) and a provider interface. The only provider is a development **stub** that is refused in pilot and production. The page never requests a token, so none can reach it until a real embedded view exists.
  3. **The model never sees a URL, token, endpoint or credential.** Digest allowlists drop them; tokens exist only in the embed-token service, which is not a model tool and audits only the report alias and expiry.
  4. **A source choice is validated against the caller's tenant** and refused with one message whether the source is missing or belongs to someone else.
  5. **Honest labels.** The platform label is derived from the source type and synthetic flag (a lakehouse is never SAP; a fixture slot is labelled not live; a synthetic source says so). The hard-coded "Live SAP" label was removed.
  6. **Provenance stays on version 2 with additive fields** (`dataVersion`, plan view name). A literal provenance v3 bump was deliberately **not** made: nothing consumed it and it would break stored records for no benefit. Recorded as a deviation.
  7. **The agent goal does not yet carry a data version.** Changing the AI path needs its own evaluation set and a live-model gate; shipping the change without them would break the G2-10 rule that quality gates move together with the behaviour. So "compare to budget" works through tools, not yet through natural language.
- **Alternatives considered:** embedding by default (rejected: needs paid capacity and an undecided model, and the stub can mislead); letting the model pass a URL (rejected: prompt-injection and exfiltration path); a version control in the UI that the goal ignores (rejected: implies influence it lacks); a provenance v3 bump (rejected, see 6).
- **Consequences:** Users get an honest, working link-out experience and exact variance through tools before any BI platform exists. The natural-language route, the D11 evaluation and any real embedding remain explicit gaps. Adding a platform adds a label rule and a conformance run, nothing else.
- **Revisit when:** D-24 is decided (real provider and capacity), the goal slot and D11 evaluation are built, or SAC (D-25) is verified.

---

### ADR-026: Secret sources, bounded log export, drilled recovery and an approval-gated pipeline, proven without accounts (G2-15, Decisions D-26, D-27, D-19/D-20 and D-29 still open)
- **Status:** **Proposed** (2026-12-05). The mechanisms are built and proven on a simulator, a loopback collector and the SQLite development database. Nothing is deployed and none of the decisions it depends on is taken: **D-26** (identity model), **D-27** (production persistence), **D-19/D-20** (telemetry sink, SLOs, alert routing) and **D-29** (go-live authority). It becomes Accepted only when a real deployment through the pipeline, a real secret rotation, a restore on the production store and a signed go-live checklist exist.
- **Context:** G2-12 to G2-14 added platform credentials, a telemetry sink setting without an exporter, and no way to deploy or recover. Production readiness needs those to be operable, but the accounts they need do not exist.
- **Decision:**
  1. **Secrets come from a source chosen by configuration.** `env` is for developer machines; `file` reads a directory that a managed store mounts, **re-read on every use** so a rotation needs no restart. Pilot and production **refuse `env` when a lakehouse endpoint or authenticated telemetry exists**, unless an explicit, visible exception is recorded (`SECRET_ENV_EXCEPTION`). No client for a specific managed service is built, because it cannot be verified without an instance.
  2. **Telemetry export is OTLP/HTTP logs, bounded and never blocking.** Redaction happens before queueing; the queue is bounded; one attempt per batch with a timeout; errors are fixed phrases; https is required outside loopback; the token is read per flush. Metrics and traces are not exported; BTP Cloud Logging (mutual TLS) is not implemented.
  3. **Recovery is proven by drilling, with checks that can fail.** Snapshot, restore into an empty directory, compare integrity, table set, row counts and content hashes per table and run states; report hashes only. Done on the development database; the production store is a separate, unperformed step.
  4. **The pipeline is manual, approval-gated and honest about being unfinished.** Verification runs on the exact commit; the deploy job targets a GitHub environment with human reviewers (configured by an admin); a preflight stops while credentials are missing; the Cloud Foundry steps are deliberately not written until a real subaccount exists. Actions are pinned to commit SHAs.
  5. **Faults end in clear typed errors, never in mock, stale or partial numbers**, including in the production tier; a read that fails halfway fails whole; a variance whose plan read fails fails whole.
- **Alternatives considered:** a Credential Store client written from documentation (rejected: unverifiable, would read as done); refusing environment secrets in every pilot (rejected: the current pilot descriptor holds no platform credential and would stop starting); exporting through the OpenTelemetry SDK (rejected for now: a large dependency for a feature with no collector to verify against); writing the deploy commands from memory (rejected: a guess presented as a pipeline).
- **Consequences:** The code and procedures are ready to be exercised the day accounts exist, and each missing account is a named gap with an owner. Until then the system must not be described as production-ready.
- **Revisit when:** D-26/D-27/D-29 are decided, a collector or BTP Cloud Logging is available, a real rotation or restore has been performed, or the pilot descriptor starts holding platform credentials.

---

### ADR-027: The model proposes; code decides, in JSON-plan mode and in native tool-calling mode (G2-16, Decisions D-08/D-09 still open, D-30 recorded as a default)
- **Status:** **Proposed** (2026-12-09). Built and proven against the deterministic mock, scripted provider doubles and a **local stand-in HTTP server** that imitates the provider wire formats. **No real model, no approved provider and no key exist; `docs/ai/PROVIDER-APPROVAL.md` is NOT APPROVED and nothing has been measured on a real model.** It becomes Accepted only when a live evaluation (`docs/ai/LIVE-MODEL-EVALUATION.md`, currently all tables NOT RUN) has been run on an approved provider by people who then judge a sample of answers. *Numbering note:* the roadmap proposed this decision as ADR-027; the repository decision log is authoritative for numbering, and ADR-027 is the next free number here, so no other ADR was renumbered.
- **Context:** The agent had only ever run on the mock. Live HTTP adapters existed but had never made a real call, there were no cost caps in the planner path, a model failure in planning was not visibly different from a normal plan, and a model could be given a second interface (native tool calling) that, if trusted, would bypass the checks written for JSON plans.
- **Decision:**
  1. **One safety path for both interfaces.** Whether the model returns an `AgentPlan` as JSON (default) or proposes native tool calls, its output is an **untrusted proposal**. Every proposed step goes through the same plan validator (tool existence, the caller's role allowlist, argument checks, DAG, entities, metrics), the policy decision point, human approval where the manifest requires it, and the budgets. Tool-call arguments never bypass backend validation. The model never receives SQL, credentials or open network access, and every number shown to a user comes from deterministic code.
  2. **D-30 default: JSON plans stay the default; native tool calling is behind a flag and is off.** `AI_TOOL_CALLING=off` by default; when `on` it applies only to a live gateway (mock and replay never use it outside tests). It is adopted as a default only if a live evaluation shows parity or better with equal safety. D-30 is recorded here as the **engineering default**, owned by the engineering lead and Security; it is not a signed decision.
  3. **Retry once, never silently.** A structured answer that fails validation is repaired at most `AI_MAX_REPAIRS` times (default 1, range 0 to 2), counted in the usage record and shown to the user, then refused with a typed `MALFORMED` error and a clear message. Truncated output is never accepted as success.
  4. **Hashes, not text.** Every model call is recorded with a request hash and a response hash and never with prompt or answer text. Per-run and per-organisation token and USD caps are checked before every call (repairs included, looking ahead at the worst case) and stop a run part-way with a readable reason (`BUDGET_TOKENS`, `BUDGET_COST`).
  5. **Safe mode is visible.** Any provider failure in planning falls back to the deterministic template plan, labelled `template_fallback` with the reason, in the event log, the run view and the UI. Goal understanding has no deterministic parser, so a model failure there is an explicit, distinct decline, not a silent one. Abort and budget errors are never converted to safe mode. Refusals (`REFUSED`) and every other error class stay distinct.
  6. **Rationale is display text.** A short sanitised "why" per step is stored and shown; no validator, policy rule, observer, executor or budget reads it (a source-guard test enforces this), and no chain-of-thought is stored or shown.
  7. **Mode is always labelled and keys stay out of the system.** Every run view says mock, replay or live; production refuses mock and replay. The provider key is read from the secret source at provider-creation time, never held in configuration, never logged. A live provider needs `AI_PROVIDER_APPROVED=true` **and** a complete, human-signed approval record; code reads that record and never signs it.
- **Alternatives considered:** native tool calling as the only mode (rejected: ties the platform to one provider feature before it is measured, and gives a second path that must be proven safe separately); letting the provider decide what runs (rejected: breaks "code decides"); silent automatic repair loops (rejected: hidden cost and hidden quality loss); a rule-based goal parser as safe mode for goal understanding (rejected for now: no such parser exists and inventing one would be a guess presented as a fallback); using the rationale to help the validator (rejected: model prose must never influence a decision).
- **Consequences:** One safety path to maintain for two interfaces, at the price of two adapters and two planner modes. Cost caps depend on a configured price (with the default price 0 the USD estimate is 0 and only the token caps can fire) and their counters are held in process memory, so the provider-side spending limit remains the real ceiling. Unproven on a real provider and named as checkpoints: strict `json_schema` handling of the free-form step `args` object, models that reject `max_tokens` or `temperature`, real tool-call latency, real token counts and prices, and real answer quality.
- **Revisit when:** a provider is approved (D-08/D-09) and the live evaluation has run, native tool calling shows measured parity or better, or the free-form `args` contract has to change for strict structured output.

---

### ADR-028: Conversation path: a fixed fast path for greetings and a guarded model reply for general questions (G2-16b)
- **Status:** **Proposed** (2026-12-10). Built and tested against scripted provider doubles. Checked once on a local `qwen2.5:7b` (see the G2-16 report addendum); no quality measurement exists.
- **Context:** Every message went to the goal model, whose only exits were a finance goal or "unsupported". A greeting or a harmless general question therefore showed a red "Declined Outside Scope" and, on a slow model, cost 20-30 seconds.
- **Decision:**
  1. A deterministic small-talk router answers plain greetings, thanks, goodbyes and "what can you do" from fixed templates before any model call, after the injection guard.
  2. With a live model, a message the goal model calls "not a finance request" may get one general-conversation reply from a separate prompt with no tools and no SAP data; it can refuse with `[[DECLINE]]`, is post-checked, and falls back to the ordinary decline on any problem. Safety refusals never become chat replies.
  3. `general_chat` is a task type set by code only; the run completes as `CONVERSATION` (no plan, no steps) and the UI labels it as not from SAP data. `AI_GENERAL_CHAT` controls it: default on for mock/local, off for pilot/production.
- **Alternatives considered:** fixed greetings only (rejected: the product owner wants a ChatGPT-like feel for other topics); letting the finance goal prompt also write chat replies (rejected: changes a measured prompt and mixes two jobs); a general reply from the mock (rejected: a keyword matcher cannot converse).
- **Consequences:** Greetings are instant and free. General replies are unverified model text and cost tokens on topics unrelated to finance (token caps still apply). A finance-adjacent but unsupported request (a forecast) costs one extra model call before it is declined. The path widens what the product will talk about; a pilot or production tenant must opt in.
- **Revisit when:** a live evaluation shows how often the model wrongly answers or declines, a pilot owner wants this off or narrower, or the personal-name redaction gap is closed.

### ADR-029: Extra capabilities are policy classes that default to off; retrieval starts lexical (G2-17, Decisions D-31, D-32, D-33 still open)
- **Status:** **Proposed** (2026-12-11). *Numbering note:* the roadmap proposed this as ADR-028, but ADR-028 is already the conversation-path decision in this log, so it is recorded here as ADR-029.
- **Decision:** Research, document questions, scheduled runs and draft actions are four policy classes (`external-network`, `document-read`, `scheduled-run`, `external-write`). Each is DENY until a TenantAdmin switches it on for a tenant, and each change is audited. Document search starts as lexical BM25 over approved documents; embeddings only if evaluation shows lexical search is not enough. Independent read steps may run in parallel but are merged in plan order and admitted against the budget in plan order, so the result equals a sequential run. Drafts are never sent; approval is bound to a hash of the exact content. Nothing writes to SAP.
- **Built (slices 1-2):** switches (enforced in the policy decision point), egress guard, document index, six governed tools, parallel prefetch in the run engine (flag, default off), drafts with approval bound to the exact content, scheduler plus engine runner, admin API and page, citation chips, datasets D12-D14 on replay. **Not yet:** persistence, document intake, allowlist admin, host timer, skill pack, multi-task planning, any live-model measurement.
- **Consequence:** safe by default and measurable; abilities arrive one family at a time. **Revisit if** lexical search proves insufficient on real documents.


### ADR-030: Make the repository teach itself: document first, split along safe seams, guard with a golden trace (G2-19, Decision D-34 not yet taken by the owner)
- **Status:** **Proposed** (2026-12-11). *Numbering note:* the roadmap proposed this as ADR-029; ADR-029 is the G2-17 capability decision here.
- **Decision:** Follow the roadmap's recommended D-34 default: document first, then only safe, test-proven moves. Every source folder has a README (system, read first, careful here); `docs/learning/CODE-MAP.md` is checked by `scripts/check-folder-readmes.mjs` and a test. No folder was moved (`srv/ai` and `srv/agent` keep their paths; their roles are documented). `run-engine.ts` had its types/helpers and its step/record helper functions moved to `run-engine-types.ts` and `run-engine-steps.ts` (import-only for callers; `run-engine.ts` re-exports the public names). Five recorded runs (`tests/fixtures/traces`) are a golden-trace test and feed the trace viewer. `HOW-THE-AGENT-RUNS.md` tables are drift-tested against the run states and tool manifests.
- **Not done:** the step loop, approval wait, replan and finish seams are still inside the `RunEngine` class (about 3,000 lines remain); no `srv/ai`/`srv/agent` layout move; no learn-mode toggle inside the live run timeline; the walkthrough by the owner (G-LRN-1) has not happened.
- **Consequence:** reorganisation risk is covered by tests that fail if the ordered run events change. **Revisit if** the owner chooses D-34 "also move folders".
