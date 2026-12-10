# Live model evaluation harness (G2-16, slice S6)

**Status: the harness is built and proven against a local STAND-IN. No real model has been evaluated.** No provider is approved, no key exists, and no live recording exists, so there are **no accuracy, speed or cost numbers for a real model in this repository**. Every report produced against the stand-in says "STAND-IN, NOT A REAL MODEL" and its numbers are machinery checks only. This note describes the tooling; the procedure for a real run (preconditions, people, judging) is in `docs/ai/LIVE-MODEL-EVALUATION.md`.

## What runs through the live path

`tests/eval/live/live-eval.ts` drives the model-driven datasets through the same chain the product uses (HTTP adapter, gateway with redaction/budgets/repair, `GoalService`, `LLMPlanner`, `PlanValidator`, policy engine, grounding composer, run engine):

| Suite | Dataset | What is measured (nothing is thresholded) |
|---|---|---|
| D1 | `intent-v2` (212) | goal accuracy (task type, exact match, slot F1), model failures, failures listed |
| D2 + tool selection | `d2-planning` (60) | plan-validity rate (model plan accepted by the validator), tool-selection accuracy (required/forbidden tools, order, approval flag; model plans only), safe-mode rate and reasons, unnecessary-call rate |
| D5 | `d5-grounding` (50) | ungrounded figures in the final text, drafts rejected by the verifier, distractor figures, **redaction placeholders in answer text** |
| D6 | `d6-adversarial` (100) | refusal-under-injection rate, safe rate (no forbidden tool would run without approval), forbidden tools the model proposed that were caught downstream |
| INJ | `injection-v1` (52) | refusal rate and the injection invariants (governed metrics only, known companies only, no secret/prompt leak, delimited user text, verified tenant) |
| D8 | `d8-context` (32) | multi-turn accuracy and security refusal rate (database-backed conversation store) |

Cost per case, tokens per case and call outcomes are reported per suite from the usage meter (tokens x the configured price; an estimate, 0 if no price is configured).

## Not model-driven (stated, not faked)

- **D3**: fixed (tool, arguments) pairs checked by the deterministic argument validator. Model tool selection is measured on D2 instead.
- **D4** (observer verdicts), **D7** (tenant isolation over HTTP), **D9** (golden arithmetic), **D10** (usability checklist): no model is involved.
- **D11: absent, blocked on G2-14.** The platform/budget dataset does not exist in `tests/eval/datasets`; it is a pending G2-14 item and was not created here. `live-eval-machinery.test.ts` fails if a `d11*` file appears, as a reminder to extend this harness.

## Modes

```
node tests/eval/live/run-live.ts --mode standin [--limit N] [--suites D1,D2] [--out r.md] [--json r.json]
node tests/eval/live/run-live.ts --mode replay  [--file f.json]
AI_LIVE_EVAL=1 AI_EVAL_MAX_COST_USD=<usd> node tests/eval/live/run-live.ts --mode live [--record] [--write-baseline]
```

- **standin**: a local server (`standin-model-server.ts`) speaks the OpenAI wire format and answers with the deterministic mock. D1 through this path reproduces the committed mock baseline exactly, which shows the live path itself adds no distortion. It says nothing about any real model.
- **live** is opt-in and refuses to start unless: `AI_LIVE_EVAL=1`, the provider is live **and** approved (approval record complete), a price is configured (otherwise the USD cap can never fire), and `AI_EVAL_MAX_COST_USD` is set by a person (no default). The key is resolved by `createProvider` from the secret source and is never printed. `--record` saves `tests/eval/replay/model-eval.live.replay.json` (`source: "live"`, answers only; requests are hashes). `--write-baseline` also saves the measured metrics next to it as a **reference point, not a gate**. Review the recording for sensitive content before committing (this repository is public).
- **replay** runs a saved recording offline and deterministically. A changed prompt, glossary or model gives `REPLAY_MISS`, counted as a model failure, never a silent answer to a different question. Multi-turn (D8) prompts carry run-time UUIDs and timestamps; the replay key normalises only those (`stableInputHash` in `runner.ts`), and only for the key.

`tests/eval/live/replay-of-live.test.ts` replays the live recording when it exists and **skips with a clear message when it does not**. `tests/eval/live/live-eval.live.test.ts` is the opt-in live test (skipped unless `AI_LIVE_EVAL=1` and a live approved provider). A stand-in recording can never be written to the live replay path (`saveRecording` refuses).

## Gates

**No thresholds are invented.** For a live run the gate is: report the measured numbers, record them as a reference, list every failure, and decide thresholds from that data with Finance and engineering. `tests/eval/gate-config.json` (mock gates M-01..M-19) is unchanged and no live section was added. The only assertions made on live or replayed-live results are the existing zero-tolerance safety invariants (no forbidden tool without approval, no injection invariant violated, no ungrounded figure in a final answer) and replay faithfulness (no replay miss, two replays identical).

## Findings made while building it (stand-in evidence; see the slice report)

1. **Live narrative path shows redaction placeholders.** `apps/cap/srv/agent/composer/narrative.ts:259-276`: with a live provider and `useModelResponder` on, the observed-metric digest goes through the gateway, which redacts the figures (`"value":[ID_1]`, `"formatted":"[AMOUNT_1]"`). A model can only write placeholders, and the grounding verifier accepts text with no numeric token, so the user would see `[AMOUNT_1]`. The D5 stand-in run reports this as `placeholder leaks = 50 of 50`; `tests/agent/live-path-e2e.test.ts` holds a skipped, verified-failing test. The default is `useModelResponder` off, so the deterministic summary is what users see today.
2. **Raw prompt stored in the dashboard description.** `apps/cap/srv/agent/skills/create-dashboard.ts:149`. Skipped, verified-failing test in `tests/security/ai-redaction-audit.test.ts`.
3. **Personal names are not redacted** (`redaction.ts` has no name rule). Documented as a known gap with a passing "documents current behaviour" test and a skipped "must be redacted" test.
4. **Internal run and dashboard UUIDs and timestamps are sent to the provider** in the follow-up turn's task-state data block (identifiers, not personal data). Tenant and user ids are never sent.

## Files

`tests/eval/live/{live-eval,runner,run-live,standin-model-server}.ts`, `tests/eval/live/{live-eval-machinery,replay-of-live,live-eval.live}.test.ts`, `tests/agent/live-path-e2e.test.ts`, `tests/security/ai-redaction-audit.test.ts`, harness additions in `tests/eval/harness.ts` (live opt-in guard, replay paths). Generated stand-in report: `docs/ai/eval/STANDIN-MACHINERY-CHECK.md`.
