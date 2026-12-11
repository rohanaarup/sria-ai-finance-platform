# apps/cap/test

**System:** Tests (backend)

**What it is:** Backend tests run with `npm test` in `apps/cap` (node:test). Names starting `g2-NN` belong to a phase.

**Read first:** `health.test.ts`, then `g2-16b-conversation.test.ts`.

**Careful here:** `helpers/test-db.ts` builds a fresh SQLite per test; do not point tests at a real database.

See `docs/learning/CODE-MAP.md` for the whole map.
