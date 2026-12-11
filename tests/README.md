# tests

**System:** Tests (cross-cutting)

**What it is:** Tests that span the system: agent behaviour (`agent/`), evaluation datasets and gates (`eval/`), security (`security/`), reliability, parity, end-to-end. Run with `npm run test:root`.

**Read first:** `agent/state-machine-budgets.test.ts`, then `eval/README` in `eval/datasets`.

**Careful here:** `eval/baseline.json` and `eval/gate-config.json` are release gates; do not loosen them to pass.

See `docs/learning/CODE-MAP.md` for the whole map.
