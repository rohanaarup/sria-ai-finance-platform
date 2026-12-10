# Agent Runtime Architecture & Operations (G2-05)

## Overview
Phase G2-05 introduces the bounded, persisted **Plan–Act–Observe–Replan** runtime (`apps/cap/srv/agent/`) alongside the **Run Inspector v1** UI (`apps/web/src/components/agent/`).

```
User Prompt ─▶ AgentService.StartRun (rate + concurrency + idempotency checks)
                    │
                    ▼
           [GoalService.understand] ──missing info──▶ AWAITING_USER ──(ProvideClarification)──┐
                    │                                                                          │
                    ▼◄─────────────────────────────────────────────────────────────────────────┘
        [Planner: Template / LLM] ─▶ [PlanValidator (schema, tool, authz, DAG, policy)]
                    │
                    ▼
        ┌──▶ [StepExecutor] (1 step, AbortSignal timeout, idempotency key, budget)
        │           │
        │           ▼
        │     [Observer] ─▶ CONTINUE | RETRY (backoff+jitter) | REPLAN (<=2) | ASK_USER | FINISH | FAIL
        │           │
        └───────────┘
                    │
                    ▼
        [Responder + create_dashboard skill] (numeric grounding verify + 1 regen + deterministic fallback)
                    │
                    ▼
               COMPLETED / FAILED / CANCELLED  ──▶ SSE /api/agent/runs/:runId/events (+ GetRun polling fallback)
```

## Persistence & Privacy Model (`apps/cap/db/agent.cds`)
- `AgentRuns`: state machine state, prompt digest (redacted + hash preview), serialized `AgentGoal`, active `AgentPlan`, budget limits, budget usage, failure code/reason, completion quality, grounded `finalAnswer`, compiled `dashboardSpecJson`, `traceId`.
- `AgentSteps`: per-step metadata (`stepId`, `stepNumber`, `revision`, `tool`, redacted `argsJson`, `idempotencyKey`, `status`, `attempt`, `durationMs`, `errorCode`, `outputDigestJson`, `verdict`).
- `AgentEvents`: append-only ordered event log (`seq`, `ts`, `type`, `stepId`, `status`, redacted `summary`/`purpose`/`payloadJson`, `visibility`).
- `PlanRevisions`: bounded replan snapshots (`revision <= maxReplans`, `reason`, JSON `diffJson`, validated `planJson`).

Raw SAP financial rows and chain-of-thought are **never** stored in any agent table or emitted on SSE.

## Feature Flags & Environment Controls
| Variable | Default | Purpose |
|---|---|---|
| `AGENT_RUNTIME` | `on` | `on`: routes `Orchestrator.executeRequest` through `RunEngine`; `off`: legacy executor fallback |
| `AGENT_INTERRUPTED_POLICY` | `resume` | Crash recovery (D-10): `resume` continues retry-safe steps at boundary; `fail` marks `FAILED(INTERRUPTED)` |
| `AGENT_MAX_CONCURRENT_PER_USER` | `2` | Server-side active run cap per `(tenantId, userId)` |
| `AGENT_RATE_LIMIT_PER_MIN` | `30` | Sliding-window per-user run creation rate limit |
| `AI_TOOL_CALLING` | `off` | G2-16: `on` lets the planner offer governed tools to a **live** model as native tool calls instead of asking for a JSON plan. Off until measured (D-30, ADR-027) |
| `AI_MAX_REPAIRS` | `1` | G2-16: structured-output repair attempts (0 to 2); each is counted and charged, never silent |

## Live model brain (G2-16)

The planner and goal understanding can run on a live model, but only behind the live gate (approved provider, complete `PROVIDER-APPROVAL.md`, key from the secret source; see `LLM-GATEWAY.md`). Everything below was proven against the mock, scripted doubles and a local stand-in HTTP server. **No real model has been run.**

**The model proposes; code decides.** In both modes the model's output is an untrusted proposal that goes through the same `PlanValidator` (schema, tool existence, the user's role allowlist, argument checks, DAG, entities and metrics), the policy decision point, human approval where required, and the budgets. The model never gets SQL, credentials or network access, and every number shown to a user comes from deterministic code.

- **JSON-plan mode (default).** The model returns an `AgentPlan` as structured JSON (v2 planning prompt, which also asks for a per-step `rationale`).
- **Native tool-calling mode (`AI_TOOL_CALLING=on`, live gateway only, default off).** The governed manifests are offered as tools (names and purposes only), `toolChoice` is `required`, and each returned call becomes one plan step (ids `step-1..n`, each step depending on the previous, `createdBy: 'llm'`, args from the call, purpose from the manifest). Unknown tools, tools outside the caller's role allowlist (for example `delete_dashboard` for a finance analyst gives `AUTHZ_DENIED`), malformed arguments and more than the step budget are all rejected by the same checks. A provider answer with no tool calls, an unoffered tool, bad arguments or more than 20 calls falls into safe mode.

**Safe mode.** If the model cannot be used for planning (any provider failure class, malformed or refused output, `SKILL_VALIDATION`, `NO_TOOL_CALLS`), the engine uses the deterministic `TemplatePlanner` plan. `plan.created` carries `planSource` (`llm` or `template_fallback`), `safeMode`, `fallbackReason`, `stepRationales` and `modelRepairs`, and its summary ends with "Safe mode: ...". `ABORTED` and `BUDGET_EXCEEDED` are never swallowed. In goal understanding a model failure is an explicit, honest decline (no rule-based parser exists), with `safeMode` and `fallbackReason` on `goal.understood`.

**Cost and token caps stop a run part-way.** A cap hit in goal understanding or planning fails the run with `BUDGET_TOKENS` (token caps) or `BUDGET_COST` (USD caps) and a readable reason naming the cap (`run.failed` and the audit record carry `budgetCap`). The telemetry `CostCapExceededError` also maps to `BUDGET_COST` (it was `BUDGET_TOKENS`). Caveat: USD estimates are zero until `AI_PRICE_IN_PER_MTOK` / `AI_PRICE_OUT_PER_MTOK` are set.

**Retry once, never silently.** A structured answer that fails validation is repaired at most `AI_MAX_REPAIRS` times (default 1); repairs are counted in the usage record and shown as `modelRepairs`; after that the call fails with a typed `MALFORMED` error and the planner falls back to safe mode.

**Rationale ("why").** Each step may carry a sanitised one-sentence `rationale` (max 200 characters) on `PlanStep`, `AgentEvent` (`step.started`, `tool.selected`) and `plan.created.stepRationales`. Display only: no validator, policy rule, observer, executor or budget reads it. No chain-of-thought is stored or shown.

**Model label.** `AgentRunView.modelInfo` = `mode` (mock / replay / live), `provider`, `goalModel`, `plannerModel`, `costUsd`, `tokens`, `safeMode`, `safeModeReason`, built from the usage meter by run id. The Run Inspector and timeline show a MOCK / REPLAY / LIVE badge, the safe-mode banner and the "why" lines. Non-admin views keep mode, provider and safe mode; model names are removed and cost and tokens are zero. Runs created before G2-16 have no `modelInfo` and show "MODEL NOT RECORDED".

**Audit.** Each model call writes one `ModelCalls` row (ids, hashes, tokens, latency, estimated cost, outcome; never text). The run's events and audit records tie the run to those rows by run id.

## Conversation path (G2-16b)

A finance assistant must also cope with "hello" and "how do I cook rice?". Two layers, both **outside** the plan/tool/SAP-data path:

1. **Fast path (no model).** `GoalService` runs `matchSmallTalk` after the input checks and the injection guard. A short, plainly social message (greeting, thanks, goodbye, "what can you do") gets a fixed template reply. No model call, no tokens, no plan. A message that also contains a request word ("hello, show revenue for 1000") is not small talk and goes to the normal flow.
2. **General conversation (live model only).** When the goal model says "not a finance request", nothing safety-related stopped it (the neutral safety refusal is never turned into a chat reply), the gateway is **live** and `AI_GENERAL_CHAT` allows it (default on for mock/local, off for pilot/production), `GoalService` makes ONE more model call with its own prompt (`general-chat.v1.md`): no tools, no catalog, no SAP data, redaction still applied. The model may answer `[[DECLINE]]` for anything about the company's own data, forecasts, rule changes or harmful content. A reply that is empty, declined, contains a redaction placeholder, leaks the prompt or looks like company figures is dropped. Any failure falls back to the ordinary honest decline, so the path is never worse than before.

The goal then has `taskType: general_chat` (set by code only; a model that proposes it is treated as "not finance"). The run finishes with `completionQuality: CONVERSATION`, no plan and no steps. The UI shows a plain reply labelled "General answer, not taken from your SAP data and not verified" when a model wrote it; a template reply shows no such note. Mock and replay modes never make the chat call (a keyword mock cannot chat). General answers never carry verified numbers: figures come only from the deterministic finance path.

## Observability (`AgentTracer`)
Every run opens hierarchical OpenTelemetry-compatible spans (`run -> step -> tool | model`) tracked in `apps/cap/srv/agent/runtime/telemetry.ts` alongside `AuditEvents` records (`AGENT_RUN_STARTED`, `AGENT_RUN_AWAITING_USER`, `AGENT_RUN_COMPLETED`, `AGENT_RUN_CANCELLED`, `AGENT_RUN_FAILED`, `AGENT_RUN_INTERRUPTED`, `AGENT_RUN_RESUMED`).

## Legacy Rollback & Parity
Setting `AGENT_RUNTIME=off` reverts `Orchestrator` cleanly to `_executeLegacy`. `tests/agent/parity.test.ts` asserts identical calculated metric values, formatting, currencies, and zero-denominator flags across both modes.

