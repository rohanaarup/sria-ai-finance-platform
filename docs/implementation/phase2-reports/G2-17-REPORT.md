# G2-17 report: Capable Agent (slice 1)

**Status: PARTIALLY BUILT. Not complete.** Verified locally on synthetic data and stand-ins only. Written 2026-12-11.

## Built and verified (26 new tests; cap suite 892/892, typecheck clean)
| Task | What exists | Proven by |
|---|---|---|
| T17-02 | `capability-switches.ts`: 4 classes, default off, TenantAdmin only, audited, tenant scoped, `external-write` always needs approval | switch tests |
| T17-04 | `egress-guard.ts`: https + allowlist, private/internal address refusal (including numeric forms, mapped IPv6, DNS-resolves-to-private), every redirect revalidated, size/time limits, tenant data kept out of queries, fetched text neutralised, GET only | hostile-URL, redirect, oversize and hang tests |
| T17-03 | `document-index.ts`: approved-only, owner required, BM25, chunking, citations, "no source supports an answer", tenant isolation, retention purge | index tests |
| T17-06 | `runtime/parallel-steps.ts`: dependency waves, concurrent reads, plan-order merge, budget admission in plan order, sequential rollback switch | equivalence, concurrency, budget, cycle tests |
| T17-08 | `scheduler/schedule-service.ts`: owner, budgets, run limit, minimum interval, technical principal, pause on repeated failure or switch-off, budget stop with reason | scheduler tests |
| T17-09 | `capabilities/drafts.ts`: hash-bound approval, different approver, edit voids approval, delivery sink off by default | draft tests |
| - | No SAP write in the new code | source-scan test |

## NOT done (do not read this phase as complete)
- Tools are not registered in the tool registry or the policy table; nothing is wired into the run engine, planner or `agent-service`.
- No `web_research` tool body, no `answer_from_documents` model synthesis (answers are extractive), no skill pack (T17-10).
- Planner does not yet split multi-task requests (T17-07); the plan validator does not yet carry dependencies.
- Switches, documents, schedules and drafts are in memory, not tables; no scheduler timer is started.
- No UI (T17-11): capability page, citation chips, schedule list, plan preview branches.
- No datasets D12-D14 and no evaluation (T17-12). **No live-model measurement of anything here.**
- Search is lexical only; whether it is good enough on real documents is unmeasured.
- Injection through pages/documents is covered only at the text-neutralising level; the end-to-end "no unauthorised tool runs" suite needs the wiring.

## Owner decisions still open
D-31 (families in scope), D-32 (research domain allowlist and search provider; guide G-RES-1), D-33 (document owner, labels, retention). Defaults used: everything off, no search provider.

## ADR
Recorded as ADR-029 (the roadmap's ADR-028 number was already used by the conversation-path decision).

## Suggested next slice
Register the tools and policy classes, wire parallel steps and drafts into the run engine behind the switches, add persistence, then D12-D14 on replay.
