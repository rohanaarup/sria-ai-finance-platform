# LLM gateway (G2-04, updated in G2-16)

Every model call in the platform goes through one component, `LLMGateway` (`apps/cap/srv/ai/gateway/`). Feature code never talks to a provider directly.

> **Honesty note (G2-16).** The live adapters, the retry-once rule, the hashes, the cost caps, the safe mode and the tool-calling mode described here were built and tested against the deterministic mock, scripted provider doubles and a **local stand-in HTTP server** that imitates the provider wire formats. **No real model, no real provider and no real key has been used.** Nothing here is evidence about real-model quality, accuracy, latency or cost. See `docs/ai/LIVE-MODEL-EVALUATION.md` for exactly what is and is not verified.

## What happens to one request

1. **Route**: pick the provider and model for the task (`AI_MODEL_GOAL` for goal understanding, `AI_MODEL_PLANNER` for planning; both fall back to `AI_RUNTIME_MODEL`).
2. **Redact**: replace amounts, long ids, e-mails, phone/card/IBAN numbers and secrets with placeholders such as `[AMOUNT_1]`. Fiscal years and allowed company codes pass through.
3. **Budget (before every call, repairs included)**: refuse when a token or a USD cap would be exceeded (see "Budgets and cost caps").
4. **Call** with a hard timeout (explicit AbortController, not `AbortSignal.timeout`).
5. **Retry** only on rate-limit and server errors, with backoff and jitter; a circuit breaker stops hammering a failing provider.
6. **Validate**: the answer must parse and fit the Zod schema plus business rules.
7. **Repair, at most once by default**: if validation fails the gateway asks the model again, up to `AI_MAX_REPAIRS` times (default **1**, allowed 0 to 2), then throws a typed `MALFORMED` error with a clear message ("The AI answer could not be read in the required format, even after N automatic correction attempt(s)."). A repair is **never silent**: it is counted in the usage record (`repairs`), its tokens are charged to the budgets, and the run shows it (`modelRepairs` in the `goal.understood` and `plan.created` event digests).
8. **Meter**: one `ModelCalls` row with prompt id/version/hash, **request hash and response hash**, token counts, latency, cost estimate, redaction counts and outcome. **No prompt text and no answer text are stored.**

## Request and response hashes

Every usage record, including failed calls, carries `requestHash` and `responseHash` (sha256 hex, stored in two additive `ModelCalls` columns, 64 characters each).

- `requestHash` is the replay input hash of the first request; when tools are offered it also covers the tool names.
- `responseHash` is the sha256 of the answer text, or of the text plus the tool calls.
- They let an auditor prove that a recorded call matches a stored artefact without keeping the content. They are hashes only: no prompt, no answer and no secret reaches the usage record, the sink, a thrown error or the console (checked by `apps/cap/test/g2-16-gateway.test.ts`).
- In the type (`UsageRecord`) both fields stay optional so older code compiles; the gateway always fills them.

## Providers

| Mode | Use | Network |
|---|---|---|
| mock | default test double | none |
| replay | recorded answers, deterministic tests | none |
| openai | any OpenAI-compatible chat-completions endpoint (hosted or a self-hosted server such as Ollama) | live |
| anthropic | Anthropic `/v1/messages` | live |
| azure-openai, gemini-api | accepted names, **no adapter**: configuration fails clearly | - |

`mode` in the usage record and in the run view is `mock`, `replay` or `live`. The production tier refuses `mock` and `replay`.

### Live gate

A live provider (`openai` or `anthropic`) starts only when **all** of these hold (checked by `loadConfig`, which fails closed):

1. `AI_PROVIDER_APPROVED=true` is set in the runtime environment (never in git).
2. `docs/ai/PROVIDER-APPROVAL.md` is complete: status line exactly `**Status: APPROVED.**`, every table field filled (no empty value, no `[placeholder]`), a named approver, and "Data processing terms signed" starting with `yes`. The code only **reads** this record (`apps/cap/srv/lib/config/ai-approval.ts`); people sign it. The path can be overridden with `AI_APPROVAL_RECORD` (used by tests).
3. A key is available from the secret source (see below) unless the endpoint is on this machine in the `mock`/`local` tiers.
4. A model is named (`AI_RUNTIME_MODEL` or `AI_MODEL_GOAL`); `AI_RUNTIME_ENDPOINT` is set for `openai`; in the `pilot` and `production` tiers the endpoint must be https.

`createProvider` checks approval again before it reads the key.

### The key never lives in configuration

The key is **not** in `AppConfig` and not in any environment schema field. `AppConfig` holds only the alias (`AI_RUNTIME_API_KEY_ALIAS`, default `AI_RUNTIME_API_KEY`). The key is resolved at the moment a provider is created, from the secret source:

- `SECRET_SOURCE=env` (default): the environment variable named by the alias. Developer machines only.
- `SECRET_SOURCE=file`: the file of that name inside `SECRET_FILE_DIR` (a managed secret store mount; re-read on every use, so a rotation needs no restart).
- `pilot` and `production` refuse a key from plain environment variables unless `SECRET_ENV_EXCEPTION=true` records an explicit exception.

The key does not appear in the serialised configuration, `/health`, config errors, `AUTH` errors, the smoke output or any adapter error (tests assert a distinctive fake key is absent from all of them).

### Self-hosted model on this machine

In the `mock` and `local` tiers an endpoint on `localhost`, `127.0.0.1` or `::1` needs **no key** (`cfg.aiKeyOptional`); the adapter then sends no `Authorization` or `x-api-key` header. A keyless adapter on any non-loopback host is refused with `AUTH`. Approval is still required. Setup: `docs/ai/LIVE-MODEL-SETUP.md`.

### Adapter behaviour (hardened in G2-16, proven against a stand-in only)

- Every response field is shape-checked. A non-JSON body, an oversized body or a wrong shape becomes a typed `SERVER_ERROR`.
- `redirect: 'error'`: a redirect is never followed, so the key cannot be sent to another host. Keys and response bodies never appear in error messages.
- Status mapping: 400/404/413/422 and other 4xx are `BAD_REQUEST` (not retried); 401/403 are `AUTH`; 408, 504 and a gateway timer abort are `TIMEOUT` (not retried, because a retry may double the cost); 429 is `RATE_LIMITED`; other 5xx, 529 and network failure are `SERVER_ERROR`. `Retry-After` is honoured (seconds or an HTTP date, capped at 60 s).
- Missing token counts: usage is **estimated** at about 4 characters per token (flag `usageEstimated` on the provider response). Exact counts are never invented. The flag is not yet carried into the usage record.
- Refusals: an OpenAI `message.refusal` or `finish_reason: content_filter`, or an Anthropic `stop_reason: refusal`, throws `REFUSED` without echoing the refusal text.
- Truncation: a structured-output or tool-call answer that hit the token limit throws `MALFORMED` with the call's usage attached, so the tokens are still metered. Half a JSON is never returned as success.

## Error classes (each is surfaced distinctly)

| Class | Meaning | Retried | Trips the circuit breaker |
|---|---|---|---|
| `TIMEOUT` | no answer in time | no | yes |
| `RATE_LIMITED` | provider 429 | yes | yes |
| `SERVER_ERROR` | provider 5xx / bad body / network | yes | yes |
| `AUTH` | missing or rejected credentials | no | no |
| `NOT_APPROVED` | provider not approved | no | no |
| `BAD_REQUEST` | provider rejected the request | no | no |
| `MALFORMED` | answer never fit the required shape (after any repair), or truncated, or bad tool call | no | no |
| `REFUSED` | the model declined to answer | no | no |
| `BUDGET_EXCEEDED` | a token or cost cap would be exceeded | no | no |
| `CIRCUIT_OPEN` | calls paused after repeated failures | no | - |
| `ABORTED` | caller cancelled | no | no |
| `REPLAY_MISS` | replay has no recording for this input | no | - |

## Budgets and cost caps

The check runs before **every** model call, including repairs and the planner's call, and it looks ahead: tokens/cost spent so far, plus what the same request already used, plus the worst case for the next call (input plus the full output allowance), must stay within the cap. A refused repair is not counted as a repair.

| Cap | Setting | Default | Run fails with |
|---|---|---|---|
| Tokens per run | `AI_MAX_TOKENS_PER_RUN` | 20000 | `BUDGET_TOKENS` |
| Tokens per organisation per day | `AI_MAX_TOKENS_PER_TENANT_DAY` | 500000 | `BUDGET_TOKENS` |
| USD per run | `COST_CAP_PER_RUN_USD` | 2.0 | `BUDGET_COST` |
| USD per organisation per day | `COST_CAP_TENANT_DAILY_USD` | 50.0 | `BUDGET_COST` |

A refusal is a `BudgetCapError` (code `BUDGET_EXCEEDED`) whose user-readable message names the cap. In the run engine a cap hit during goal understanding or planning **fails the run part-way** with that reason and the failure code above; the `run.failed` event and the audit record carry `budgetCap` (`run_tokens`, `tenant_day_tokens`, `run_cost`, `tenant_day_cost`). Before G2-16 budget exhaustion in goal understanding produced a polite declined completion; that gap is closed.

Limits to know about:

- **USD figures are estimates** from `AI_PRICE_IN_PER_MTOK` and `AI_PRICE_OUT_PER_MTOK` (USD per million tokens, default 0). With the default 0 price the estimated cost is always 0 and **the USD caps cannot fire**; only the token caps protect you. Set the prices from your provider's price list. The estimate is not a bill.
- The counters are held **in memory** by the running process (per run and per organisation per day). A restart resets them. The provider-side spending limit is the real ceiling: set it first (`LIVE-MODEL-SETUP.md`, step 4).
- The caps are always on with the defaults shown, because `createGateway` passes `cfg.telemetry.costCapPerRunUsd` and `costCapTenantDailyUsd` to the meter.

## Native tool calling (flag, off by default)

When a request offers `tools`, the provider may answer with tool calls. The gateway returns them in `LLMResult.toolCalls` as **untrusted proposals**; it executes nothing, there is no JSON-repair loop for them, and schema validation is skipped (the plan validator checks them later).

- The planner uses this only when `AI_TOOL_CALLING=on` **and** the gateway mode is `live`. Default `off` (decision D-30, ADR-027).
- Tools are built from governed manifest summaries: the model sees names and purposes only (and a permissive argument schema), no permissions, URLs or credentials.
- OpenAI wire format: `tools` as function specs, `tool_choice` `auto` or `required`. Anthropic: `tools` with `input_schema`, `tool_choice` `auto` or `any`.
- Arguments are parsed safely: invalid JSON, a non-object, oversized arguments or deep nesting are `MALFORMED`; `__proto__`, `constructor` and `prototype` keys are dropped. More than 20 calls in one answer is refused as `MALFORMED` (not truncated); a tool name that was not offered is `MALFORMED` and is not echoed.

## Goal understanding

`GoalService.understand()` turns text into an `AgentGoal` (`packages/contracts/src/agent-goal.ts`). Layers: input checks, injection guard, the semantic glossary decides metrics and unsupported terms, delimited data blocks, strict schema, `harden()` re-checks every field in code, and the model has no tools. Only `create_dashboard` and `answer_question` are executable today; other task types are understood but refused honestly.

**When the model fails.** There is no deterministic parser for free text, so goal understanding cannot fall back to a rule-based answer. It stays an honest decline, but it is now explicit and distinct: `REFUSED` ("the AI service declined"), `AUTH` / `NOT_APPROVED` / `BAD_REQUEST` ("not set up correctly, contact your administrator"), `MALFORMED` ("could not interpret reliably, please rephrase"), otherwise "temporarily unavailable". The `goal.understood` event carries `safeMode` and `fallbackReason`. A budget cap is different: it fails the run (see above).

## Safe mode (planner)

If the model cannot be used for **planning**, the planner returns the deterministic template plan (`TemplatePlanner`) with `source: 'template_fallback'`, `safeMode: true` and `fallbackReason` set to the error class (`TIMEOUT`, `RATE_LIMITED`, `SERVER_ERROR`, `AUTH`, `NOT_APPROVED`, `BAD_REQUEST`, `MALFORMED`, `REFUSED`, `CIRCUIT_OPEN`, `REPLAY_MISS`, and the planner's own `SKILL_VALIDATION`, `NO_TOOL_CALLS`, `UNEXPECTED`). `ABORTED` and `BUDGET_EXCEEDED` are **not** turned into safe mode: they stop the run with a clear reason. The template plan goes through the same plan validator, policy engine and budgets. Safe mode is shown to the user (banner in the run views) and recorded in `plan.created` and `modelInfo`.

## Rationale (display only)

The v2 planning prompt (`apps/cap/srv/ai/prompts/planning.v2.md`, id `agent-planning`, version 2.0.0; v1 is kept on disk and the registry selects the highest version) asks the model for a one-sentence `rationale` per step. The planner passes it through `sanitizeRationale` (strips control and bidi characters, markup, URLs, e-mails, secret-like tokens, money, percentages and any number with 3 or more digits or decimals; max 200 characters) before the plan reaches the validator. It appears on `step.started` and `tool.selected` events, in `plan.created.stepRationales` and in the UI as a "why" line. It is **display text only**: the plan validator, policy engine, observer, executor and budgets never read it (a source-guard test fails if they mention it), and tests prove identical outcomes whether it is absent, benign, hostile or maximal. It is not chain-of-thought and is not a security boundary.

## Run view: which brain answered

`AgentRunView.modelInfo` carries `mode` (mock / replay / live), `provider`, `goalModel`, `plannerModel`, `costUsd`, `tokens`, `safeMode` and `safeModeReason`, taken only from the deterministic usage meter. Non-admin viewers keep mode, provider and safe mode; model names are dropped and tokens and cost are zeroed. The UI shows a MOCK / REPLAY / LIVE badge so environments cannot be confused. Older runs have no `modelInfo` and show "MODEL NOT RECORDED".

## Live smoke check

`apps/cap/scripts/live-smoke.ts` sends one harmless prompt ("Reply with the single word OK.") through the normal gateway. See `docs/ai/LIVE-MODEL-SETUP.md`, step 7.

## Limits (honest)

- Live adapters were tested against local HTTP stand-ins only, not real providers. Real-provider quirks (strict `json_schema` rejecting the free-form step `args` object, some models rejecting `max_tokens` or `temperature`, real tool-call latency) are **untested**.
- Redaction is a safety net built on patterns; the real protection is that the model sees no data rows.
- Provider choice (D-08) and data terms/residency (D-09) are open. `PROVIDER-APPROVAL.md` is NOT APPROVED.
- The replay input hash does not include tools; irrelevant today because replay cannot make tool calls.
