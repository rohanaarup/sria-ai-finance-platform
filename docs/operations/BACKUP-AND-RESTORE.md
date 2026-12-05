# Backup and restore (G2-15)

**Status:** the drill method and checks are built and tested. It has been run **only on the SQLite development database on one machine**. It has **not** been run on SAP HANA Cloud (not entitled, decision D-27, GAP-28), in a second environment, or from a real backup store. Do not read the result below as a production recovery time.

> Plain-language summary: a backup is only worth anything if you have actually restored it and checked it is the same. The drill takes a snapshot of the database, restores it into an empty folder, and compares every table by row count and by a fingerprint of its contents. If anything differs, it says exactly which table.

## What is backed up, and what is not

| Data | Where it lives | Backed up by this procedure? |
|---|---|---|
| Application metadata: dashboards, agent runs and events, approvals, audit events, source and BI reference rows, glossary and metric definitions | The application database | **Yes** |
| Source financial records | The systems of record (SAP, the lakehouse) | **No.** They are never copied into the application database as a master copy; restore them from their own systems |
| Secrets | The managed secret store | **No.** The store has its own backup; this procedure never copies secrets |
| Telemetry | The log collector | No |

## Drill (development database)

```
node apps/cap/scripts/backup-restore-drill.ts [--source <sqlite file>] [--work <dir>] [--json]
```

Steps it performs: fingerprint the source (read-only) → consistent snapshot (`VACUUM INTO`, safe in WAL mode) → copy into an empty directory → compare integrity check, table set, per-table row count and content hash, and the state of agent runs. Output has table names, counts, hashes and timings only; never row contents. Exit 0 pass, 1 a check failed, 2 no database.

### Measured result (2026-12-05, this machine, development database)

```
Backup and restore drill (SQLite development database on one machine; not HANA Cloud, not a separate environment, not a network restore)
  PASS  source database is intact before the backup
  PASS  integrity_check is ok
  PASS  same set of tables
  PASS  row counts and content hashes match for all 31 tables
  PASS  agent run states unchanged
tables: 31, rows: 873
timings (ms): backup 13, restore 2, verify 24, total 75
size (bytes): source 962560, backup 1191936, restored 1191936
RESULT: PASSED
```

This is a **measured** time for 873 rows on a local disk. It says nothing about production volumes or a networked restore. The roadmap criterion "measured recovery time recorded" is therefore only **partly** met.

The checks are proven able to fail: `apps/cap/test/backup-restore.test.ts` damages a restored copy in seven ways (changed value, deleted row, changed binary payload, missing table, extra table, changed run state, corrupted file) and requires each to be reported.

## Production procedure (to be rehearsed once HANA Cloud exists)

1. Decide the store (D-27). With HANA Cloud use the service's own automated backups and point-in-time recovery; record retention and the restore permission holder.
2. **Before every release** take or confirm a restore point and write its identifier in the release record.
3. **Restore drill, at least once before go-live and then each quarter:** restore the latest backup into a clean, separate environment; deploy the application there with `APP_ENV_TIER=pilot`; run the data checks (counts per table against the source at backup time) and the application smoke test (`/health`, a dashboard reopen, an agent run); record the time from "start restore" to "smoke test passes".
4. **Acceptance:** the measured recovery time is recorded and no check fails. If the recovery time exceeds the target Operations sets (decision D-29), the procedure is changed and the drill repeated.

## Retention and deletion

Application metadata retention follows `docs/data/DATA-STORAGE-POLICY.md` and the context retention settings (`CONTEXT_RETENTION_DAYS` and related). Backups must not outlive the deletion promises made there; the production backup retention is set to match and recorded here when known: **_not yet decided_**.

## Open items

GAP-28 (HANA Cloud and a separate-environment restore), the recovery time target (D-29), backup storage access control and retention.
