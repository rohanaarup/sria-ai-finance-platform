# apps/cap/srv

**System:** SAP and data + AI (the backend)

**What it is:** The SAP CAP backend: HTTP services (the `*-service.cds` / `.ts` pairs) and the code behind them.

**Read first:** `finance-data-service.ts` (simplest service), then `agent/agent-service.ts`, then `agent/runtime/run-engine.ts`.

**Careful here:** `lib/auth` (every request passes through it) and `agent/policy` (decides what the agent may do). Change these only with the matching tests.

See `docs/learning/CODE-MAP.md` for the whole map.
