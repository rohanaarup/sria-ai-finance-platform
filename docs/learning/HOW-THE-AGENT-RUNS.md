# How the agent runs

This page follows ONE request from the screen to the answer, using the real files. Tables marked with comments are checked against the code by `tests/docs/explainer-drift.test.ts`: add a tool or a run state and that test fails until this page is updated.

Recorded runs of five scenarios (mock data, template planner, no model) are in `tests/fixtures/traces/`. Open the **Trace viewer** (admin sidebar) to replay them step by step.

## The path, in plain words
1. **You type a request.** The web app (`apps/web/src/hooks/useAgentRun.ts`) calls `StartRun` on the backend (`apps/cap/srv/agent/agent-service.ts`). *System: UI to SAP CAP.*
2. **Who are you?** `srv/lib/auth/auth-guard.ts` checks the login and your roles and tenant. Every later step uses these verified facts, never text you typed. *Security.*
3. **Understand.** `srv/ai/goal/goal-service.ts` turns the sentence into a goal: task type, companies, period, metrics. Greetings get a fixed reply (`small-talk.ts`); an unsafe or unsupported request is declined. If something is missing the run stops in `AWAITING_USER` and asks. *AI.*
4. **Plan.** `srv/agent/planner/` proposes steps (`template-planner.ts` by rules, `llm-planner.ts` with a model). The plan is only a proposal. *AI.*
5. **Validate and authorise.** `srv/agent/runtime/plan-validator.ts` checks tools, arguments and sizes; `srv/agent/policy/decision-point.ts` decides ALLOW, REQUIRE_APPROVAL or DENY for every step from trusted facts (tool manifest, roles, tier, capability switches). *Security.*
6. **Approval, if needed.** `srv/agent/approvals/` stores a request bound to the exact arguments and a requester; a different person may have to approve. The run waits in `AWAITING_APPROVAL`.
7. **Act.** `srv/agent/runtime/run-engine.ts` walks the steps in order. `executor.ts` runs one tool with a timeout, retries and an idempotency check. With `AI_PARALLEL_STEPS=on`, independent read steps are run together first and consumed in plan order (`parallel-steps.ts`). *AI runtime calling SAP and data.*
8. **Tools get the numbers.** Tools in `srv/agent/tools/` call the data product (`srv/dataproduct`) and the semantic layer (`srv/semantic`). Numbers come only from this deterministic code, never from the model. *SAP and data.*
9. **Observe.** `runtime/observer.ts` checks each result (enough records? right company?) and answers CONTINUE, RETRY, REPLAN, ASK_USER, FINISH or FAIL.
10. **Replan, bounded.** `runtime/replanner.ts` may revise the plan a limited number of times; widening the scope needs approval again.
11. **Respond.** `runtime/responder.ts` and `composer/` write the answer. `composer/grounding-verifier.ts` checks that every figure appears in a tool result, otherwise a deterministic answer is used. *AI + Security.*
12. **Everything is recorded.** Events (`events/event-bus.ts`), spans (`runtime/telemetry.ts`) and audit rows are written without raw ledger rows or secrets.

## Budgets
`runtime/budgets.ts` limits steps, tool calls, replans, model calls, tokens and wall-clock time per run. Exceeding one stops the run with a typed failure.

## Memory
`srv/agent/context/` assembles a bounded context pack from the conversation, compacts old turns and stores only explicit user preferences. Sensitive text is filtered first.

## Run states
<!-- states:start -->
| State | What is happening |
|---|---|
| `CREATED` | The run exists; nothing has happened yet. |
| `UNDERSTANDING` | The request is turned into a structured goal (`srv/ai/goal`). Greetings are answered here without a model. |
| `AWAITING_USER` | The goal is missing something (a company, a year). The run waits for your answer. |
| `PLANNING` | A plan of tool steps is proposed (template or model) and then checked by the plan validator. |
| `AWAITING_APPROVAL` | A step or the whole plan needs a person to approve it (policy decided). |
| `ACTING` | One tool step is executing under budgets and timeouts. |
| `OBSERVING` | The observer checks the step result against what was expected. |
| `REPLANNING` | The step result did not satisfy the plan; a bounded replan is attempted. |
| `PAUSED` | A person paused the run at a step boundary. |
| `RESPONDING` | The answer is composed; every figure is verified against tool results. |
| `COMPLETED` | Finished with an answer. |
| `FAILED` | Stopped with a typed failure code. |
| `CANCELLED` | Stopped by a person or a timeout. |
<!-- states:end -->

Legal moves between states are in `runtime/state-machine.ts` (`VALID_RUN_TRANSITIONS`).

## Tools
<!-- tools:start -->
| Tool | Family | Risk | Approval | Purpose |
|---|---|---|---|---|
| `get_finance_metrics` | finance | low | never | Retrieve authorized financial metrics calculated deterministically from governed postings. |
| `get_finance_breakdown` | finance | low | never | Break down authorized financial metrics by business unit, fiscal period, or company code with contribution shares. |
| `compare_entities` | analytic | low | never | Compare financial metrics side-by-side across two authorized company codes (absolute & percentage variance). |
| `compare_periods` | analytic | low | never | Compare financial metrics across two accounting periods or fiscal years for one company. |
| `explain_variance` | analytic | low | never | Deterministically decompose metric variance across periods by business unit or period with a grounded explanation. |
| `analyze_trend` | analytic | low | never | Compute period-over-period series, deltas, min/max/average, and trend direction for a metric. |
| `detect_anomalies` | analytic | low | never | Identify statistical outlier periods (provisional threshold method pending Finance D-11 approval). |
| `get_variance_vs_plan` | analytic | low | never | Compare actual results with a budget, forecast or scenario for one company and period (exact, per currency). |
| `create_dashboard` | dashboard | low | never | Compile a schema-valid DashboardSpec from verified financial metrics and provenance. |
| `modify_dashboard` | dashboard | low | never | Apply structured presentation edits (zero data calls) or governed filter/metric refreshes to an open dashboard. |
| `save_dashboard` | dashboard | medium | never | Persist the active dashboard specification to the userâ€™s tenant workspace. |
| `reopen_dashboard` | dashboard | low | never | Reopen a previously saved dashboard specification (marked stale until refreshed). |
| `refresh_dashboard` | dashboard | medium | never | Re-run the saved dashboard query against the governed data product and save updated provenance. |
| `share_dashboard` | dashboard | high | on-share | Share a persisted tenant dashboard with a verified user in the same organization (approval required). |
| `delete_dashboard` | dashboard | high | always | Archive/delete a persisted tenant dashboard (mandatory bound human approval required). |
| `get_metric_definition` | platform | low | never | Look up a governed metric definition, formula, active version, aliases, and lineage. |
| `search_glossary` | platform | low | never | Resolve finance terms and phrases to governed catalog metrics using the deterministic glossary. |
| `get_data_provenance` | platform | low | never | Retrieve source system, freshness, calculation version, query hash, and quality flags for data citations. |
| `get_run_status` | platform | low | never | Inspect the current persisted status, step count, budget usage, and traceId of an agent run. |
| `build_report` | platform | low | never | Assemble a structured, provenance-cited executive financial report from governed metrics. |
| `export_report` | platform | medium | always | Serialize a verified ReportDocument into Markdown, JSON, or CSV for local inspection. |
| `list_data_sources` | platform | low | never | List the data sources this workspace may read, with their platform type and available data versions. |
| `open_bi_report` | platform | low | never | Get a link to a registered BI report the user is allowed to open (link-out; never a token). |
<!-- tools:end -->

### Capability tools (G2-17, off by default per tenant)
<!-- capability-tools:start -->
| Tool | Family | Risk | Approval | Purpose |
|---|---|---|---|---|
| `search_documents` | platform | low | never | Search the approved document folder and return cited passages |
| `answer_from_documents` | platform | low | never | Answer a question from approved documents with citations, or say no source supports an answer |
| `web_research` | platform | medium | never | Read one allowlisted web page and return a cited extract relevant to a question. No tenant data leaves the system |
| `schedule_task` | platform | medium | never | Create a recurring read-only agent task with an owner, a token budget and a run limit |
| `draft_report` | platform | high | always | Prepare a report draft for approval. Nothing is sent; the approval is bound to this exact content |
| `draft_message` | platform | high | always | Prepare a message draft for approval. Nothing is sent; the approval is bound to this exact content |
<!-- capability-tools:end -->

## Where to look when something goes wrong
- A step was refused: the policy reason code (`policy/reason-codes.ts`) is in the run's events.
- A figure looks wrong: `composer/grounding-verifier.ts` and the tool's output digest.
- A run is stuck: its state above, then `runtime/state-machine.ts`.
