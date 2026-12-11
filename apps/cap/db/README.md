# apps/cap/db

**System:** SAP and data (database model)

**What it is:** The CAP data model (`*.cds`) and seed data (`data/*.csv`). Additive changes only.

**Read first:** `schema.cds`, then `agent.cds`.

**Careful here:** Never rename or remove a column without a migration plan; tests deploy a fresh database from these files.

See `docs/learning/CODE-MAP.md` for the whole map.
