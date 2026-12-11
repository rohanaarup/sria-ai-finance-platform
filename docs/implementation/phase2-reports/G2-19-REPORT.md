# G2-19 report: Learning-grade codebase and execution explainer (partial)

**Status: PARTIALLY DONE. Not complete.** Written 2026-12-11. Everything here is documentation, tests and refactoring with no change to behaviour.

## Done and verified
| Task | Result | Evidence |
|---|---|---|
| T19-01 | README in 24 source folders (system, read first, careful here); `docs/learning/CODE-MAP.md` with system, level, reading order, srv/ai vs srv/agent roles and a BTP/CAP map | `tests/docs/folder-readmes.test.ts` |
| T19-02 | `scripts/check-folder-readmes.mjs` exits 1 on a missing README, a map row for a missing folder, or a required folder missing from the map | test seeds each gap and sees it caught |
| T19-03 | Golden event-trace test: five scenarios through the real run engine (mock data, template planner, no model), ordered normalised events compared with recorded files | `tests/agent/golden-trace.test.ts` 5/5, stable on a second run and AFTER the split |
| T19-06 (part) | `run-engine.ts` 3,360 to 3,059 lines; types/helpers to `run-engine-types.ts` (277), nine step/record helper functions to `run-engine-steps.ts` (282). Public imports unchanged | cap 902/902 and golden trace identical before and after; typecheck clean |
| T19-07 | Five recorded runs: single metric, comparison, variance, anomaly, multi-step (the last three use fixed plans so they do not depend on the planner) | `tests/fixtures/traces/*.json` |
| T19-08 (part) | Trace viewer page (admin-independent sidebar entry): replays a recording event by event with caption, file and system, offline; learn-mode toggle inside the viewer | 4 helper tests; bundled copies equal the fixtures; web build passes |
| T19-09 | `HOW-THE-AGENT-RUNS.md`, run-state and tool tables checked against the code, named files must exist | `tests/docs/explainer-drift.test.ts` |
| T19-10 | `CODE-TOUR.md` (10 stops) and `EXERCISES.md` with expected outputs (checked against the fixtures and code where possible) | written; NOT yet walked by the owner |

## Not done
- **Split of run-engine.ts is partial.** The step loop (`_executePlanLoop`, ~430 lines), `_driveRun` (~360), approval wait, replan and finish still live inside the `RunEngine` class; about 3,000 lines remain, above any sensible size ceiling. Splitting methods that share `this` needs a larger, riskier change; it should be done next with the golden trace as the guard.
- No `srv/ai`/`srv/agent` layout move (D-34 undecided; roadmap default followed).
- No learn-mode toggle on the live run timeline; the trace viewer has its own.
- Traces were recorded on mock data without a model. Re-record after G2-16 is verified live.
- No accessibility (axe) run on the new page. The page uses labelled controls and a polite live region, but that is not a test.
- T19-11: the owner has not walked the tour; the pages have not been revised from real confusion.
- The authorisation matrix was not run separately; the cap and root suites (which include the policy and tenant tests) were the check.

## Test results
typecheck clean (cap, web, contracts). cap 902/902. web: see commit. root: all pass except `G2-15 load: 300 concurrent reads` (p95 about 6.7 to 6.9 s against a 5 s limit). It fails every time on this machine today when run alone. It imports only the data adapter and simulator, none of the files changed in G2-19, and it passed in the earlier G2-17 run, so it looks like a machine-speed issue, but I did not re-run it on the previous commit to prove that. Treat it as an open item.

## Owner decisions open
D-34 (document only, or also move folders). G-LRN-1 (walk the tour, report where you were stuck).

## ADR
ADR-030 (the roadmap's ADR-029 number was taken).
