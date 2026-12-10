# Live model setup: a beginner runbook (G2-16, guides G-LLM-1 and G-LLM-2)

Purpose: switch the agent from the built-in mock to a real language model **safely**: approved first, key kept out of git, spending capped, checked with a smoke test, and always labelled MOCK / REPLAY / LIVE in the screen.

> **Status today.** No provider is approved, no key exists, and no real model has ever been run by this project. Everything in this guide was checked against the code as built and against **local stand-ins** (a small program that imitates a provider's web interface). Where a step says "people", a person must do it; the code never signs, approves or creates a key for you. `docs/ai/PROVIDER-APPROVAL.md` must stay **NOT APPROVED** until a named person signs it.

Words used here: a **provider** is a company or program that runs a model for you. A **key** is a secret password that proves a request is yours; anyone with it can spend your money. A **tier** is the environment (`mock`, `local`, `pilot`, `production`; set with `APP_ENV_TIER`, default `local`).

## The safety rules that never change

- The model never gets SQL, credentials or open network access. It only proposes; the plan validator, policy engine, budgets and human approvals decide.
- Numbers shown to users come from deterministic code, never from the model.
- The key never goes into git, logs, telemetry, error messages, screenshots or chat. If it leaks, revoke it at the provider and make a new one.
- A live provider starts only when configuration says it is approved **and** the approval record is complete. The server refuses to start otherwise.

## Step 0. Prerequisites

- Node 22.18 or newer (`node --version`), then from the repository root: `npm install` and `npm run build --workspace=packages/contracts`.
- The default setup (mock) must already work: `npm start` shows the app, runs are labelled MOCK.

## Step 1. Choose a provider (people; decisions D-08 and D-09)

Two paths exist in the code:

| Path | `AI_RUNTIME_PROVIDER` | Endpoint | Key |
|---|---|---|---|
| Hosted, OpenAI-compatible chat-completions API | `openai` | `AI_RUNTIME_ENDPOINT` required (the provider's base URL, usually ending in `/v1`) | required |
| Hosted, Anthropic Messages API | `anthropic` | optional (`https://api.anthropic.com` by default) | required |
| Local model server on your own machine (for example Ollama), OpenAI-compatible | `openai` | `http://127.0.0.1:<port>/v1` | **not needed** in the `mock`/`local` tiers |

`azure-openai` and `gemini-api` are accepted names but have **no adapter**; selecting them fails at startup with a clear message. Model names are never defaulted: you must name one (`AI_RUNTIME_MODEL`).

## Step 2. Approve the provider (people; guide G-LLM-1)

The approval record is `docs/ai/PROVIDER-APPROVAL.md`. The application reads it (`apps/cap/srv/lib/config/ai-approval.ts`); it never edits it.

1. The Security / Data Protection owner and the sponsor read the provider's terms: does the provider keep or train on prompts, where is data stored (residency), is a data-processing agreement signed.
2. Fill **every** row of the table in the record: provider and model, approver role, **approver name**, approval date, data-processing terms signed (must start with `yes`), data residency, retains or trains on prompts, budget limits, price per million tokens, and key storage (secret store name and alias, never the key). A value that is empty or still in `[square brackets]` counts as not filled in.
3. Attach the evidence listed in the record (terms excerpt, data-processing agreement reference, redaction golden-test result, injection-suite result for the chosen model).
4. Only then change the status line to exactly `**Status: APPROVED.**`.
5. Only after that set `AI_PROVIDER_APPROVED=true` in the **runtime environment** (never in a committed file).

What the data sent contains: redacted request text only (amounts, long ids, e-mails, phone and card numbers are replaced by placeholders), no ledger rows, no credentials. Redaction is a safety net; the real protection is that the model is never given data rows.

**A local model needs the same record**, because the gate does not know a model is harmless. For a personal experiment on your own machine the signer can write "local, self-hosted, no data leaves this machine" in the relevant fields, sign a **private copy** of the record outside the repository, and point `AI_APPROVAL_RECORD` at it (an absolute path or a path relative to the repository root). That private copy is not an approval for a pilot or production, and the committed record stays unsigned.

## Step 3. Create the key and keep it outside git (people; guide G-LLM-2)

1. In the provider's console create a **new key just for this project** (not a personal all-purpose key). Give it the least access the provider allows.
2. Copy it once. Never paste it into a file in the repository, a chat, an issue, a screenshot or a commit. `.env` is ignored by git (`.gitignore`), but still prefer not to write the key to disk on a shared machine.
3. Give it to the application through the **secret source** (`SECRET_SOURCE`):

   - **Developer machine (`env`, the default):** an environment variable named by the alias. The default alias is `AI_RUNTIME_API_KEY` (change it with `AI_RUNTIME_API_KEY_ALIAS`). Set it only in the terminal session that starts the app, typed without echo.

     PowerShell:

     ```powershell
     $s = Read-Host "AI key" -AsSecureString
     $env:AI_RUNTIME_API_KEY = [System.Net.NetworkCredential]::new('', $s).Password
     ```

     Bash:

     ```bash
     read -rs AI_RUNTIME_API_KEY && export AI_RUNTIME_API_KEY
     ```

   - **Pilot or production (`file`):** `SECRET_SOURCE=file`, `SECRET_FILE_DIR=<directory a managed secret store mounts>`, and a file named like the alias inside it. The file is re-read on every use, so rotating the key needs no restart. The `pilot` and `production` tiers **refuse a key from plain environment variables** unless `SECRET_ENV_EXCEPTION=true` records a visible exception, and they require an `https` endpoint.

4. The key is **not** part of the configuration object, `/health`, logs, telemetry or error messages. If you ever see it in one of those, stop and revoke the key.
5. To rotate: create a new key, replace the file (or variable), revoke the old key at the provider.

## Step 4. Set a spending cap (people and configuration)

Use both layers; the first is the real limit.

1. **At the provider** (people): set a hard monthly spending limit or prepaid balance and an e-mail alert in the provider's billing console. The application's own counters live in process memory and reset when it restarts, so they are a second safety net, not a replacement.
2. **In the application** (environment variables, defaults shown):

   | Variable | Default | What it caps |
   |---|---|---|
   | `AI_MAX_TOKENS_PER_RUN` | 20000 | tokens one run may use (input plus output, repairs included) |
   | `AI_MAX_TOKENS_PER_TENANT_DAY` | 500000 | tokens one organisation may use per day |
   | `COST_CAP_PER_RUN_USD` | 2.0 | estimated USD one run may cost |
   | `COST_CAP_TENANT_DAILY_USD` | 50.0 | estimated USD one organisation may cost per day |
   | `AI_PRICE_IN_PER_MTOK` / `AI_PRICE_OUT_PER_MTOK` | 0 / 0 | USD per million input / output tokens, **from the provider's price list** |
   | `AI_TIMEOUT_MS` | 20000 | hard timeout per call (500 to 120000) |
   | `AI_MAX_RETRIES` | 2 | retries for rate-limit and server errors only |
   | `AI_MAX_REPAIRS` | 1 | extra tries when the answer is not in the required format (0 to 2); counted and shown |

   **Important:** with the default prices of 0 the estimated cost is always $0.00, so the USD caps **cannot fire**; only the token caps work. Always set the two prices before a live run, and treat the estimate as an estimate, not a bill. Start with small values (for example a few thousand tokens per run) until you trust the behaviour.

When a cap is reached the run stops part-way with a plain-language reason that names the cap (`BUDGET_TOKENS` or `BUDGET_COST`); the next model call is not started. The cost check uses estimates, which is another reason to set the provider-side limit.

## Step 5. Hosted provider configuration

Set these in the same terminal session (values in angle brackets are yours; model names are not suggested because none is chosen):

```
AI_RUNTIME_PROVIDER=openai            # or anthropic
AI_RUNTIME_ENDPOINT=<provider base URL>   # required for openai; https in pilot/production
AI_RUNTIME_MODEL=<model name>             # default for both tasks
AI_MODEL_GOAL=<smaller, cheaper model>    # optional: goal understanding
AI_MODEL_PLANNER=<stronger model>         # optional: planning
AI_PRICE_IN_PER_MTOK=<from price list>
AI_PRICE_OUT_PER_MTOK=<from price list>
AI_PROVIDER_APPROVED=true                 # only after Step 2 is signed by a person
```

Native tool calling stays at its default `AI_TOOL_CALLING=off`. Turn it on (`AI_TOOL_CALLING=on`) only for a measured comparison against JSON plans (decision D-30, ADR-027); it applies only to a live provider.

## Step 6. Local-model path (OpenAI-compatible server such as Ollama)

Use this to try the whole pipeline without a hosted account. Quality, speed and structured-output support depend entirely on the model you choose and are **unverified here**: the project has never run a local model; the only evidence is a stand-in that imitates the wire format.

1. Install the local server and download a model yourself (outside this project; Ollama is not installed in this repository's environment). Start it so it listens on this machine (Ollama's default is port 11434).
2. Confirm it answers on loopback and note the exact model name it reports.
3. Complete a private signed approval record as described in Step 2, then set:

   ```
   APP_ENV_TIER=local                       # the default; mock or local only
   AI_RUNTIME_PROVIDER=openai
   AI_RUNTIME_ENDPOINT=http://127.0.0.1:11434/v1
   AI_RUNTIME_MODEL=<the model name your server reports>
   AI_PROVIDER_APPROVED=true
   AI_APPROVAL_RECORD=<path to your signed private copy>
   AI_TIMEOUT_MS=60000                       # local models are often slow; maximum is 120000
   ```

4. **No key is needed**: for a loopback host (`localhost`, `127.0.0.1`, `::1`) in the `mock` or `local` tier the key is optional, and the adapter sends no `Authorization` header. A non-loopback host without a key is refused, and the `pilot` and `production` tiers always require a key and https.
5. Prices stay 0, so the estimated cost is $0.00 and the USD caps do not apply; the token caps still do. A slow or weak local model will often fail to return the required JSON: expect `MALFORMED` errors and safe mode, which is the system working as designed.

## Step 7. Run the smoke check

`apps/cap/scripts/live-smoke.ts` sends the harmless prompt "Reply with the single word OK." through the normal gateway (no financial data, no database writes). It refuses unless the configuration is live **and** approved.

From the repository root, with the variables above set:

```
node apps/cap/scripts/live-smoke.ts
```

(`node --env-file=.env apps/cap/scripts/live-smoke.ts` also works if you keep non-secret settings in a local `.env`.)

It prints only: `status`, `provider`, `model`, `mode`, `input_tokens`, `output_tokens`, `latency_ms`, `cost_estimate_usd`, `answer_non_empty`, and, on failure, `error_class` and a secret-free `reason`. It never prints the key, the prompt or the answer. Exit code 0 means OK.

| `error_class` | Meaning and what to do |
|---|---|
| `CONFIG` | configuration refused (a setting is missing or the gate is not satisfied); the reason names the setting, never a value |
| `NOT_LIVE` | the provider is `mock` or `replay`; set `AI_RUNTIME_PROVIDER` |
| `NOT_APPROVED` | `AI_PROVIDER_APPROVED` is not `true` or the approval record is incomplete |
| `AUTH` | no key found under the alias, or the provider rejected it (401/403) |
| `RATE_LIMITED` | provider 429; wait, check plan limits |
| `SERVER_ERROR` | provider 5xx, bad body or network failure |
| `BAD_REQUEST` | the provider rejected the request: check the model name and endpoint |
| `TIMEOUT` | no answer within `AI_TIMEOUT_MS` |
| `REFUSED` | the model declined |
| `EMPTY_ANSWER` | the call worked but the text was empty |

A passing smoke check proves only that the configured endpoint answered. Pointed at a stand-in it proves the wire path, not a model.

## Step 8. See it in the app

Start the app from the same terminal (`npm start`), run a request, and open the Activity inspector or the run timeline.

- The badge must say **LIVE** with the provider and model names (administrators also see tokens and the estimated cost). MOCK and REPLAY badges say that no real model was called and nothing was billed. A run without a badge says "MODEL NOT RECORDED".
- Each step may show a short italic "why" line. It is display text only.
- If the model could not be used for planning, a banner says so ("The model was unavailable (reason). A standard, rule-based plan was used instead.").
- Switch off at any time: unset `AI_PROVIDER_APPROVED` (or set `AI_RUNTIME_PROVIDER=mock`) and restart. Revoking the key at the provider makes live calls fail with `AUTH`, and planning falls back to safe mode.

## Step 9. Measure before you trust

Do not rely on how the answers look. Run the evaluation and judge a sample of answers by hand: `docs/ai/LIVE-MODEL-EVALUATION.md`. Until its tables are filled in by a real run, no statement about accuracy, speed or cost of a live model is evidenced.

## Troubleshooting checklist

| Symptom | Likely cause |
|---|---|
| Server refuses to start naming `AI_PROVIDER_APPROVED` | flag not set, or the approval record status is still NOT APPROVED or has empty fields (the message lists them) |
| "key is required ... alias AI_RUNTIME_API_KEY" | the variable is not set in the terminal that starts the app, or `SECRET_SOURCE=file` and the file is missing |
| "cannot read platform credentials from environment variables" | pilot/production with `SECRET_SOURCE=env` |
| "requires an https AI_RUNTIME_ENDPOINT" | pilot/production with an http endpoint |
| Every run says safe mode, reason `MALFORMED` | the model does not return the required JSON; try a stronger model or leave safe mode on |
| Run fails with `BUDGET_TOKENS` or `BUDGET_COST` | a cap was reached; raise it deliberately or investigate the spend |
| Cost shows $0.00 on a live run | prices are 0; the UI says "no price configured (cost not estimated)" |
