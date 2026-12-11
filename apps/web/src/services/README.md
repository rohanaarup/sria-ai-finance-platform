# apps/web/src/services

**System:** UI

**What it is:** `api-client.ts`: every backend call, plus offline demo fallbacks used in tests.

**Read first:** The `ApiClient` class headings.

**Careful here:** Errors 401/403 must throw, never fall back to demo data.

See `docs/learning/CODE-MAP.md` for the whole map.
