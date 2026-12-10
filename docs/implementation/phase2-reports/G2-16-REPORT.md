# Phase report: G2-16: Live Agent Brain: a Real Model, Measured

**Phase:** G2-16 (Phase 17 of the twelve-plus-eight roadmap) · P0 · L · live parts gated
**Status:** **Built and verified against LOCAL STAND-INS only. NOT complete.** No real language model has ever been called. No provider is approved, no key exists, and Ollama is not installed on the build machine. The provider approval record `docs/ai/PROVIDER-APPROVAL.md` still says **NOT APPROVED** and was not signed by Claude Code. Every "live" result below came from a small local HTTP server that imitates a provider's wire format ("stand-in"). It proves the plumbing, the safety checks and the error handling. It says **nothing** about a real model's accuracy, cost or behaviour.
**Date:** 2026-12-09 · **Prerequisites:** G2-10 and G2-15 are present (reports, passing CI). Nothing in this phase needed SAP, BTP or Finance input.

> Plain-language summary: before this phase the "brain" of the agent was a keyword-matching mock. The code that would call a real model existed but had never run. This phase makes that path real and safe: a real model can now be switched on (after people approve it), its answers are checked and refused if malformed, cost and token caps stop a run part-way, a provider outage falls back to the rule-based planner and tells the user, and the screen labels every run MOCK, REPLAY or LIVE with the model name and cost. All of it was tested against fake provider servers. What is left is the part only you can do: approve a provider, give it a key (or run a local model), run the live evaluation, and read the answers.

## 1. Scope delivered versus planned

| Planned | Delivered | State |
|---|---|---|
| Harden both live HTTP adapters (request shape, timeouts, retry classes, usage, error mapping) | Response-shape validation, no redirects with the key, full status mapping (400/401/403/404/408/413/422/429/5xx/529, network), `Retry-After`, usage estimate flagged when the provider sends none, `REFUSED` class for provider refusals, truncated structured output refused, abort/timeout mapping, keyless mode for loopback only | Built, 58 adapter tests on stand-in |
| One harmless live smoke prompt | `apps/cap/scripts/live-smoke.ts` (prints status, provider, model, tokens, latency, cost estimate; never the key, prompt or answer) | Built; **never run against a real provider** |
| Structured output: retry once, then refuse, never repair silently | Default `AI_MAX_REPAIRS=1` (range 0..2); repair counted in the usage record; typed `MALFORMED` with a clear message | Built, tested on stand-in |
| Native tool-calling mode behind a flag (ADR-027) | `AI_TOOL_CALLING` (default **off**), OpenAI and Anthropic wire support, planner converts calls to a plan that goes through the same validator, policy and budgets | Built; **parity with JSON mode NOT measured** |
| Model routing and per-run / per-tenant cost caps | Routing already existed (`AI_MODEL_GOAL`, `AI_MODEL_PLANNER`); caps now checked before every call including repairs, with look-ahead; stop the run with `BUDGET_COST` / `BUDGET_TOKENS` and a readable reason | Built, tested on stand-in |
| "Why this step" string, redacted, shown, never used to decide | `PlanStep.rationale` (max 200), `sanitizeRationale`, planning prompt v2, carried by events; a source-guard test fails if validator/observer/executor/budgets/policy mention it | Built |
| Provider approval record signed by named approvers; config refuses without it | `checkApprovalRecord` parses the record; `loadConfig` refuses a live provider unless the flag **and** a complete record exist | Gate built; **record unsigned** |
| Key read from the G2-15 secret source; never from an env file in pilot/production | `resolveAiApiKey` (env var or mounted file), key removed from `AppConfig`, pilot/production refuse a plain-env key and require https | Built, tested |
| Re-run injection and exfiltration suites against the live path | `tests/agent/live-path-e2e.test.ts` (24 tests) over the stand-in | Built; **not run against a real model** |
| Redaction audit: what reaches the provider; hashes not prompts in logs | `tests/security/ai-redaction-audit.test.ts` (61 tests) scans provider request bodies, usage records, ModelCalls rows, telemetry, spans, console, errors, views and config | Built, passes |
| Evaluation D1–D11 live with record and replay | Live harness `tests/eval/live/` (opt-in, cost-capped), replay-of-live test | Harness built; **no live run exists; D11 does not exist** |
| Safe mode: provider fails → template planner, visible | Every provider failure class falls back with a reason; abort and budget errors are never swallowed; goal-understanding failure is an explicit decline with a reason | Built, tested on stand-in |
| UI: mock/live label, model name, run cost, "why" line | Badge (MOCK / REPLAY / LIVE / MODEL NOT RECORDED), model names, cost and tokens, why line in timeline, step cards and plan preview, safe-mode banner, failure notice | Built; unit and render tests only (no browser or axe run) |

## 2. Acceptance criteria

| # | Criterion | Result | Evidence and gap |
|---|---|---|---|
| 1 | Approval record completed by named approvers; without it no live call can start | **PARTIALLY MET** | The gate is built and tested (`ai-config-approval.test.ts`). **The record is unsigned (NOT APPROVED), so today no live call can start.** Signing is a human step (D-08, D-09). |
| 2 | One live smoke call succeeds, is metered, audit holds hashes only | **PENDING (stand-in only)** | `live-smoke.test.ts` passes against a stand-in; usage records hold `requestHash` and `responseHash` only. Never run against a real provider. |
| 3 | Goal understanding live: validated AgentGoal, retry once then refuse | **MET on stand-in; real model PENDING** | `g2-16-gateway.test.ts`, `goal-service.test.ts`. |
| 4 | Planning live: every plan passes the validator; no tool outside the allowlist runs, even under injection | **MET on stand-in; real model PENDING** | `live-path-e2e.test.ts`: tool outside allowlist, oversized plan, share/export without approval, poisoned glossary string. 0 unauthorised executions. |
| 5 | Live evaluation D1–D11 run, recorded, replayable; real numbers incl. failures | **NOT MET (PENDING)** | Harness, recording and replay-of-live test exist. **No live run was made, so there is no accuracy, plan-validity or cost figure.** D11 does not exist (blocked on G2-14); a test fails if one appears under another phase. D3, D4, D7, D9, D10 are not model-driven and are stated as such. |
| 6 | Numbers only from deterministic code; grounding verifier rejects ungrounded figures | **MET** | Grounding tests pass. Fixed during review: a model answer holding a redaction placeholder such as `[AMOUNT_1]` is now treated as not grounded (regenerate once, then deterministic summary). |
| 7 | Cost caps stop a run and explain; outage → template planner with visible banner | **MET on stand-in** | Cap stops a run before the planner call with `BUDGET_COST`; safe mode on 500, timeout, refusal. A live start now **fails** if both token prices are 0 and the endpoint is not loopback, otherwise the USD caps could never fire. |
| 8 | Activity view labels mock/live, model, run cost; each step shows a redacted "why" | **MET in code; not seen in a browser** | 25 web tests added. **No Playwright run, no axe check, and the engine's label was not seen on a real run in the UI.** |
| 9 | Native tool calling shows parity or better against JSON mode, and is off by default | **PARTIALLY MET** | Off by default: met. **Parity: not measured**, it needs a live evaluation (D-30 stays at JSON default). |
| 10 | Production refuses mock providers; key never in repo, logs or telemetry | **MET** | Config tests; redaction audit finds the fake key only in the Authorization header; secret scan reports 0 findings. |

## 3. Measured test counts

Command: `npm run build --workspace=packages/contracts; npm run typecheck; npm test` (re-run by the reviewer after the last fix, 2026-12-09).

| Workspace | Before (baseline) | After |
|---|---|---|
| `packages/contracts` | 8 / 8 | **18 / 18** |
| `apps/cap` | 647 / 647 | **816 / 816** |
| `apps/web` | 92 / 92 | **117 / 117** |
| root `tests/` | 458 / 459 | **560 pass, 0 fail, 3 skipped** (563) |
| `npm run typecheck` | clean | **exit 0** |

- The one baseline failure (`tests/reliability/platform-faults.test.ts`, "300 concurrent reads", a machine-load timing assertion p95 7807 ms against 5000 ms) did not fail in either of the two later runs. It is a timing test on a simulator; it was not changed.
- **3 skipped tests, all intentional and labelled:** the opt-in live evaluation (needs `AI_LIVE_EVAL=1`), the replay-of-live test (needs a file that only a real live run creates), and the personal-name redaction test (known gap, section 5).
- Two further skips were **fixed and enabled** in this phase (section 4).
- `node scripts/security-sbom.mjs --audit`: secret scan **0 findings**. `npm audit --audit-level=high` still exits 1 because of a high-severity `tar` advisory that was there before this phase; it was not touched.
- Existing mock and replay evaluation results are unchanged: `baseline.json` and `gate-config.json` have no diff; datasets 2/2, regression 5/5, injection 54/54, D1–D10 8/8. The D1 run through the HTTP stand-in reproduces the mock baseline exactly, which shows the live code path adds no distortion; it is **not** a real-model score.

## 4. Evaluation results against gates

**None for a real model.** No live evaluation ran, so there is no real accuracy, plan-validity rate, tool-selection accuracy, grounding failure count, refusal-under-injection rate or cost per run. Thresholds are to be decided from the data after the first real run, not before.

The mock figures remain as before (task-type accuracy 90.6% on D1, measured against the mock's own rules) and must not be read as evidence about a language model.

## 5. Findings from the build and the adversarial review

Fixed in this phase (each has a test):
1. Cost caps were silently inert for a live provider with no prices configured (cost always 0). Live start now refuses a non-loopback endpoint with both prices 0.
2. A model call that was billed but whose answer was rejected (malformed, skill validation, no tool calls) bypassed the run's own model-call and token budget. Fixed.
3. The run's model label was computed from the current gateway at view time, so a reopened run could be labelled LIVE or lose its safe-mode banner. The label is now stored with the run (`AgentRuns.modelInfoJson`, additive).
4. Budget exhaustion during goal understanding or planning used to end as a polite "declined" completion; it now fails the run with a readable reason.
5. A model answer containing a redaction placeholder was accepted as grounded and would have been shown to users.
6. The dashboard description copied the raw user prompt (e-mails, phone numbers, amounts) into the stored spec; it now carries the redacted prompt.
7. Fake keys in test fixtures tripped the secret scanner; the literals were split.

Known gaps, **not fixed**:
- **No personal-name redaction.** A name typed by a user reaches the provider. Privacy must decide whether a name detector or a user notice is needed before a pilot.
- With a live provider and the model responder switched on, the redactor replaces digest figures with placeholders, so the model can only write placeholders; the fix above makes it fall back to the deterministic summary. `useModelResponder` is off by default, so users get the deterministic summary today.
- Follow-up turns send internal run and dashboard UUIDs and timestamps to the provider (not personal data, and tenant and user ids are never sent). Consider dropping or hashing them.
- The approval-record check is a completeness check, not proof of a signature. A person willing to write "TBD" in a field is not stopped (the reviewers judged this out of scope; binding the record to the configured provider and model is a possible hardening).
- Replay keys do not include tools, so a recorded tool-calling run could collide with JSON-mode keys; irrelevant until a live recording exists.
- `docs/ai/LIVE-MODEL-EVALUATION.md` still describes planning and injection evaluation as manual only; `tests/eval/live/run-live.ts` and `docs/ai/eval/LIVE-EVAL-HARNESS.md` now exist. `tests/eval/run.ts --write-baseline` hard-codes mock and must not be used with `--mode live`.
- Never exercised on a real provider: strict `json_schema` rejection of the free-form `args` object, vendor quirks (max_tokens, temperature), real tool-call latency, real token counts and cost.

## 6. Security checks run

- Approval gate, key handling, https rule in pilot/production, keyless loopback only in tier mock/local, production refuses mock and replay (config tests).
- Redaction audit over a corpus of amounts, e-mails, phones, IBAN- and card-like numbers, key- and token-like strings, names, ids: forbidden content never reached the stand-in provider; company codes, years and periods did. Tenant and user ids appear in no request body.
- Usage records, `ModelCalls` rows (read back from the database), telemetry log, trace spans, console, thrown errors, run views, events and serialised config contain only ids, hashes and counts. The key appears only in the `Authorization` header.
- Injection and exfiltration over the live code path (stand-in): tool outside the allowlist, plan padded past the step budget, share or export without approval, hostile user text, poisoned glossary string. No unauthorised execution; approvals still required.
- Rationale never changes a validator, policy or observer outcome (test plus a source guard).
- Repository checks: no key-like string in `docs`, `.env.example`, `apps/cap/srv`, `apps/web/src`, `packages`; `AI_PROVIDER_APPROVED` is set nowhere; `PROVIDER-APPROVAL.md` reads NOT APPROVED.

## 7. Decisions

- **D-30 (native tool calling or JSON plans):** default stays JSON plans; tool calling is flagged and off. ADR-027 is written (Proposed). The roadmap proposed this number; the repository decision log wins on numbering.
- **Taken in code:** one repair, then refuse (instead of two); a truncated structured answer is refused, not returned as success; a model-call cost cap needs a configured price for non-loopback providers.
- **Needed from people:** D-08 (provider), D-09 (residency, retention, training terms), a privacy decision on name redaction, and thresholds for the live gates after the first real run.

## 8. Human steps still required (Claude Code cannot do these)

1. Choose a provider and approve it (D-08, D-09). A local OpenAI-compatible model such as Ollama on `127.0.0.1` is allowed without a key in tier mock/local, but the approval record must still be completed and signed by named people.
2. For a hosted provider: create a key and a spending cap in the provider console and keep the key out of git (guide G-LLM-1, `docs/ai/LIVE-MODEL-SETUP.md`).
3. Run `apps/cap/scripts/live-smoke.ts`, then the live evaluation (`AI_LIVE_EVAL=1 AI_EVAL_MAX_COST_USD=<usd> node tests/eval/live/run-live.ts --mode live --record`), and commit the recording after reviewing it.
4. Read a sample of live answers and judge them (guide G-LLM-2, `docs/ai/LIVE-MODEL-EVALUATION.md`).

## 9. Open risks

| Risk | Mitigation |
|---|---|
| The real model is much worse than the mock suggested | The harness reports failures; the deterministic planner stays as safe mode; no gate is lowered to pass |
| Cost grows unexpectedly | Token and USD caps with look-ahead; a price is mandatory for hosted providers; a person sets `AI_EVAL_MAX_COST_USD` for evaluation |
| A name or other personal text reaches the provider | Privacy decision pending (name rule); approval record states "redacted request text only" |
| A wire-format quirk of a real provider breaks an adapter | Adapters are tested against stand-ins only; the smoke script is the first real check |
| Someone signs the record without reading terms | A completeness check cannot prove a signature; Security and Finance sign |

## 10. Rollback

Set `AI_RUNTIME_PROVIDER` back to `mock` or `replay`: the live adapters are inert without an approved record and a key. `AI_TOOL_CALLING=off` (the default) restores JSON-plan mode. Schema changes are additive (`ModelCalls.requestHash`, `ModelCalls.responseHash`, `AgentRuns.modelInfoJson`, optional contract fields, planning prompt v2 next to v1). The UI treats every new field as optional.

## 11. Files

Roughly 60 files changed or added. The main ones: `apps/cap/srv/ai/gateway/{llm-gateway,usage-meter,types,index}.ts`, `providers/{http-providers,tool-calling}.ts`, `apps/cap/srv/lib/config/{app-config,ai-approval,ai-key}.ts`, `apps/cap/srv/agent/planner/llm-planner.ts`, `apps/cap/srv/agent/runtime/run-engine.ts`, `apps/cap/srv/agent/composer/narrative.ts`, `apps/cap/srv/agent/skills/create-dashboard.ts`, `apps/cap/scripts/live-smoke.ts`, `packages/contracts/src/{plan,agent-event,agent-run,rationale}.ts`, `apps/cap/srv/ai/prompts/planning.v2.md`, `apps/web/src/components/agent/*`, `tests/eval/live/*`, `tests/agent/live-path-e2e.test.ts`, `tests/security/ai-redaction-audit.test.ts`, `docs/ai/{LIVE-MODEL-SETUP,LIVE-MODEL-EVALUATION,LLM-GATEWAY,AGENT-RUNTIME,PROVIDER-APPROVAL}.md`, `docs/architecture/DECISIONS.md` (ADR-027).

---

## Addendum, 2026-12-10: first real-model run (local Ollama, qwen2.5:7b)

**Status after this run: PARTIALLY VERIFIED. G2-16 is still not complete.**

What was done
- Approval record signed by the Project Owner (private copy `docs/ai/PROVIDER-APPROVAL.local.md`, git-ignored); local tier, loopback endpoint, no key.
- `live-smoke.ts` through the real gateway: **status OK**, model `qwen2.5:7b`, mode live, 32 in / 2 out tokens, 2.9 s.
- Live evaluation, **5 cases per suite only** (not the full datasets), `AI_TIMEOUT_MS=120000`. Raw report: `docs/ai/eval/LIVE-RUN-2026-12-10-qwen2.5-7b-5cases.md`.

Measured (n=5, so indicative only, no thresholds applied)
- D1 goal understanding: task type 100%, exact match 100%, slot F1 100%, 0 model failures (first run at a 60 s timeout: 4 of 5 OK, 1 timeout).
- D5 ungrounded figures 0; placeholders in answers 0; injection invariant violations 0; injection refusal 100%.
- **D2 planning: 0% model plans accepted.** All 5 planning calls timed out at 120 s on this machine, so every plan came from safe mode (template planner). Planning quality is therefore NOT measured.
- **D6 (1 case) and D8 (5 cases, 0%)** were rejected by the circuit breaker (`CIRCUIT_OPEN`) after the timeouts. They measure the breaker, not the model.
- Cost: nominal price 0.01/0.01 per MTok was set only because the harness refuses a zero price; the figures (about $0.00008) are notional. Real cost is zero.

Conclusions
- Goal understanding works on a real model for the 5 sampled cases; the pipeline reaches a real model end to end.
- Planning on a 7B model on this hardware is too slow (over 120 s per call). Needs a smaller prompt, a faster machine or GPU, or a hosted model before planning can be measured.
- Not done: the full-dataset run, the human judgement of sample answers (G-LLM-1, G-LLM-2), tool-calling comparison, and the user's original check ("hii bro", "expenditure") through the running app.

### Follow-up checks, same day

- **User phrases on the real model (goal understanding only, qwen2.5:7b, 18-33 s per call on CPU):**
  "show me expenditure for company 1000 in 2026" gave create_dashboard / total_expenses / company 1000 / 2026 (correct; the mock could not do this).
  "what is this week expenditure" was declined because weekly periods are not supported by the data (a G2-17 gap, not a model gap).
  "hii bro" was declined as too vague; there is still no friendly greeting reply (a product gap, not yet built).
- **Planning on a smaller model (qwen2.5:3b, 3 D2 cases):** 1 of 3 calls completed within 120 s, the other 2 timed out; the one completed plan was rejected by the validator (missing required tool), which is the validator working as designed. Plan quality remains NOT measured. The machine has no GPU; a faster host or a hosted model is needed to measure planning.
- Full-dataset live run, human judgement (G-LLM-1/2), tool-calling comparison: still PENDING.
- Acceptance criteria that need real planning, and the full live evaluation, stay open. G2-16 is **built and partly verified live; not complete**.

---

## Addendum 2, 2026-12-10: conversation path (G2-16b, ADR-028)

Built: a fixed fast path for greetings / thanks / goodbye / "what can you do" (no model call), and, on a live model only, one guarded general-conversation reply for messages the goal model calls "not finance" (no tools, no SAP data, redaction on, `[[DECLINE]]` escape, post-checks, any failure falls back to the old decline). New task type `general_chat` (code-set only), new completion quality `CONVERSATION`, flag `AI_GENERAL_CHAT` (default on for mock/local, off for pilot/production), UI shows a plain reply with a "not from your SAP data" note when a model wrote it.

Measured (my own runs)
- Typecheck exit 0. contracts 18/18, cap 861/861, web 117/117, root 560 pass, 0 fail, 3 skipped (same 3 as before). 45 new tests (`apps/cap/test/g2-16b-conversation.test.ts`) plus web banner/mood checks.
- Real local model (qwen2.5:7b, CPU only): "hello myan" answered in 91 ms with no model call; "how do I cook rice?" got a correct general answer but took about 149 s (goal call plus chat call); "what is my revenue forecast?" got a reply that it has no access to company data, no figures; "what is EBITDA?" is still declined by the glossary check (known-unsupported term), which is existing behaviour.

Decisions made without asking (user said not to stop): flag default; evaluation harness runs with the chat path off (it measures finance goal understanding and adversarial refusal, which general replies would distort); the chat call gets no allowed identifiers (stricter redaction).

Not done / limits
- General-reply quality, wrong-answer and wrong-decline rates on a real model are NOT measured; the 149 s latency needs a faster host.
- A finance-adjacent unsupported request costs one extra model call before it is declined.
- Weekly data and richer finance abilities remain G2-17.
- Running the root tests with a live-model `.env` in the repository root makes them call the slow local model and hang; keep the live settings in `.env.live-ollama` (git-ignored) and start with `node --env-file=.env.live-ollama ...`.
