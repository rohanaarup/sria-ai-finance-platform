# Platform connectivity runbook: Microsoft Fabric lakehouse (G2-12)

**Status: nothing in this runbook has been run against a real Fabric tenant.** Every automated test uses the local lakehouse simulator. This runbook is how a real tenant gets connected and *proven*. Until steps 1–8 are done and recorded in [FABRIC-FIELD-EVIDENCE.md](FABRIC-FIELD-EVIDENCE.md), every live criterion stays **PENDING** and nothing may call the connection "live" or "verified".

Plain-language overview: AGENT SRIA reads one read-only *view* in a lakehouse. It logs in as an application (a "service principal"), never as a person. Its secret lives only in your own environment. You will check the connection with two scripts that print counts and pass/fail, never data values.

## 0. Before you start: what you need

| Need | Where it comes from |
|---|---|
| A Fabric workspace backed by a trial or paid capacity | Guide **G-FAB-1** in the roadmap |
| A lakehouse with the gold table loaded | Guide **G-FAB-2** (the seed file is [seed/gold_fin_journal_line.csv](seed/gold_fin_journal_line.csv)) |
| An Entra application with read access, and its secret | Guide **G-ENTRA-1** |
| The values listed in the checkpoint **MC-1** | Your notes from those guides |

Cost and time warnings (from Microsoft's pages, 2026-12-01): the Fabric **trial lasts 60 days**, is for evaluation only, and trial availability is not guaranteed for new tenants; after expiry items become inactive and content is kept for 7 days. A paid capacity is billed per second: **pause it when you are not testing**. Use **synthetic data only**.

## 1. Install the SQL driver (one time)

The driver is deliberately **not** installed by default (it adds about 49 packages, including Azure identity libraries, which this repository does not otherwise need).

```
npm install tedious@20.4.3 --save-optional --save-exact -w @sria/cap
node scripts/security-sbom.mjs --audit
```

The second command is the repository's dependency and secret check; it must still pass. Commit the lockfile change **deliberately**, in its own commit, and only when you are really connecting. (`tedious` 20.x requires Node 22 or newer, which this repository already requires.)

## 2. Configure (your local, untracked `.env` only)

```
FINANCE_DATA_PROVIDER=fabric
APP_ENV_TIER=local
FABRIC_ENDPOINTS={"default":{"host":"<host from the SQL connection string>","database":"<lakehouse database name>","tenantId":"<directory (tenant) id>","clientId":"<application (client) id>"}}
FABRIC_ALLOWED_HOSTS=<the same host, or a *.suffix pattern that covers it>
FABRIC_GOLD_VIEW=gold.fin_journal_line
FABRIC_CRED__DEFAULT=<the client secret VALUE>
```

Rules:

- `FABRIC_ENDPOINTS` holds **no secret**: host, database, tenant id and client id only. Hosts are names only (no `https://`, no port, no credentials). The application refuses to start otherwise.
- `FABRIC_ALLOWED_HOSTS` is the egress allowlist and is **required**. An empty list allows nothing. Copy the host you were given; this repository does not guess the host pattern.
- The secret goes **only** in `FABRIC_CRED__DEFAULT` (`DEFAULT` = the endpoint alias in capitals; an alias `gold-main` would be `FABRIC_CRED__GOLD_MAIN`). Never paste it into chat, a ticket or a commit. `.env` is git-ignored; check with `git status` before every commit.
- `FABRIC_TOKEN_SCOPE` defaults to `https://database.windows.net/.default`. That is a **candidate** until step 4 proves it; change it only if the evidence says so.
- `FABRIC_GOLD_VIEW`: if your lakehouse could not hold schemas and you created `gold_fin_journal_line`, set that name here.

## 3. Check configuration without connecting

```
node apps/cap/scripts/fabric-discover.ts
```

With a correct configuration but no network you will see a typed `BLOCKED` message. With nothing configured you will see `BLOCKED: The platform endpoint "default" is not configured`. Exit code **2** always means *blocked, nothing was proven*.

## 4. Discover and run the read-only live checks

```
node apps/cap/scripts/fabric-discover.ts --tenant TENANT_A --company 1000 --year 2026 --out docs/data/FABRIC-FIELD-EVIDENCE.md
```

It (a) lists the view's columns from the catalog and compares them with [GOLD-LAYER-CONTRACT.md](GOLD-LAYER-CONTRACT.md), and (b) through the real adapter checks: reachable; a tenant-scoped read maps cleanly; an **unknown tenant sees nothing**; a hostile request is refused. Exit **0** = all good, **1** = a column is missing or a check failed, **2** = blocked.

| Symptom | Likely cause | What to do |
|---|---|---|
| `BLOCKED … driver is not installed` | Step 1 not done | Run step 1 |
| `[AUTH]` | Wrong secret *value* (a Secret ID will not work), expired secret, the tenant setting for service principals is off, the app is not in the allowed group, or no workspace role | Re-check guide G-ENTRA-1; the message never contains the real reason on purpose |
| `[AUTH]` only on the SQL step | Role too low for the SQL endpoint | Try Contributor for the test, then record in the evidence what was needed |
| `[NOT_FOUND]` | Wrong host/database, the view does not exist, or `FABRIC_GOLD_VIEW` is wrong | Compare with the SQL connection string and the lakehouse |
| `[UNAVAILABLE]` / `[TIMEOUT]` | Capacity paused, trial expired, network blocks port 1433, host not allowlisted | Resume the capacity; check the allowlist |
| `[BAD_QUERY]` from Fabric | A contract column is missing in the view | See the "Missing contract columns" line in the evidence |
| Every row flagged "invalid fiscal period" | `fiscal_period` was loaded as a number (`01` became `1`) | Reload with explicit text types (contract section 4) |
| Isolation check FAILS | The view returns rows for a tenant that does not exist | **Stop.** Do not continue until the view is fixed. This is a data leak. |

## 5. Reconcile the gold layer

For the synthetic seed:

```
node apps/cap/scripts/reconcile-gold.ts --export-reference --year 2026 --out reference.csv
node apps/cap/scripts/reconcile-gold.ts --endpoint default --tenant TENANT_A --entities 1000,2000,3000,4000 --year 2026 --reference reference.csv --out docs/data/GOLD-RECONCILIATION-LOG.md
```

Every group must match to the cent. For real data the reference is a Finance export of the SAP report (CSV format in the script header), and Finance signs the result. A run that says **SIMULATED** is never a live reconciliation.

## 6. Prove the data product end to end (optional but recommended)

Start the backend with the same `.env` and call `/health`: the `platforms` section shows `fabric` as enabled, `verified: false`, `live: false`. Ask for a dashboard for company 1000: provenance shows `fabric` as the source and is **not** labelled synthetic only when the data really came from the lakehouse (the simulator and the Datasphere slot are always labelled synthetic).

## 7. Only then: mark it verified

Verification is an explicit human attestation after evidence exists:

1. `FABRIC-FIELD-EVIDENCE.md` shows every contract column present and every live check passing.
2. The gold reconciliation matches and the Finance owner has reviewed [GOLD-LAYER-CONTRACT.md](GOLD-LAYER-CONTRACT.md) section 11.
3. Set `FABRIC_VERIFIED=true` (deployment default) or the connection's `verified` flag (per tenant), and record who, when and which evidence in the evidence file.

Pilot and production tiers **refuse to start** with an unverified fabric provider, and refuse an unverified connection at run time.

## 8. Switching off (rollback)

Any one of these stops platform reads immediately and cannot lose data (AGENT SRIA stores none):

- `FINANCE_DATA_PROVIDER=mock` (and restart);
- set the connection's `status` to `DISABLED`;
- disable or delete the application in Entra (cuts access at the source);
- remove `FABRIC_CRED__…` from the environment;
- pause the Fabric capacity.

## 9. Never

- never put a secret, token, connection string or key in a file that is committed, in chat, or in the registry table (the registry rejects such values);
- never load real financial data into a trial or evaluation capacity;
- never describe the connection as live or verified before section 7 is complete;
- never give the model a table name, column name or SQL: it cannot, by construction, and nothing here should change that.
