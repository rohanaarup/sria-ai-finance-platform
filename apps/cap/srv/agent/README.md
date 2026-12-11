# apps/cap/srv/agent

**System:** AI (agent runtime)

**What it is:** The NEWER agent: plan, act, observe, replan, approval, budgets, memory. Everything a run does after it starts lives here.

**Read first:** `runtime/run-engine.ts` (the conductor), then `planner/`, `tools/`, `policy/`, `approvals/`.

**Careful here:** `policy/` and `approvals/` (security). `runtime/run-engine.ts` is large; change it only with `tests/agent` green.

See `docs/learning/CODE-MAP.md` for the whole map.
