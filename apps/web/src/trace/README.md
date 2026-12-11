# apps/web/src/trace

**System:** UI (learning aid)

**What it is:** The trace viewer's data and helpers: five recorded runs (`traces/*.json`, mock data, no model, no figures) and `trace-helpers.ts`, which explains each event type with the file and system behind it.

**Read first:** `trace-helpers.ts`, then `pages/TraceViewerPage.tsx`.

**Careful here:** `traces/*.json` must stay identical to `tests/fixtures/traces/*.json` (a test checks it). Re-record with `UPDATE_TRACES=1 npm run test:root`, then copy the files.

See `docs/learning/CODE-MAP.md` for the whole map.
