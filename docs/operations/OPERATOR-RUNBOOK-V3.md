# Operator runbook v3: platforms, BI, secrets and telemetry (G2-15)

**Status:** supplements `docs/deployment/OPERATOR-RUNBOOK.md` (v1/v2, still correct for local development, BTP deployment steps and health probes). This version adds what G2-12 to G2-15 introduced. Everything marked *unverified* has not run against a real platform, BTP subaccount, collector or secret store.

> Plain-language summary: where the application gets its data from, where it gets its credentials from, where its logs go, and how to tell from `/health` whether it is configured honestly.

## 1. What is new since v2

| Area | What an operator needs to know | Reference |
|---|---|---|
| Data platforms | A tenant reads from one ACTIVE connection row (`DataSourceReferences`); references only (aliases), never URLs or keys. Pilot/production refuse unverified connections and the Datasphere fixture slot | `docs/data/PLATFORM-CONNECTIVITY-RUNBOOK.md` |
| Data versions | Actual by default; budget/forecast/scenario only where a connection sets `planVersions` | ADR-024 |
| BI reports | Registered rows (`BiReportReferences`), links only; embedding is off | `docs/ai/PLATFORM-TOOLS.md` |
| Secrets | `SECRET_SOURCE=env` (developer) or `file` (managed store mount); re-read on each use | `docs/security/ROTATE-PLATFORM-SECRET.md` |
| Telemetry | `TELEMETRY_SINK=otlp_http` now exports redacted logs; metrics and traces are not exported | below |
| Backups | A restore drill exists for the SQLite development database | `docs/operations/BACKUP-AND-RESTORE.md` |
| Incidents | Playbooks and placeholders for named roles | `docs/operations/INCIDENT-RESPONSE.md` |

## 2. Configuration added in G2-14 and G2-15

| Variable | Values (default) | Rule |
|---|---|---|
| `BI_EMBED` | `on` / `off` (**off**) | `on` with the stub provider is refused in pilot/production |
| `BI_EMBED_PROVIDER` | `stub` | the only provider; development stand-in |
| `BI_EMBED_TTL_SECONDS` | 30–600 (300) | token lifetime clamp |
| `SECRET_SOURCE` | `env` / `file` (`env`) | `file` needs `SECRET_FILE_DIR` |
| `SECRET_FILE_DIR` | directory path | one file per alias; file name = alias |
| `SECRET_ENV_EXCEPTION` | `true` / `false` (`false`) | with `env` in pilot/production, **refused when a lakehouse endpoint or authenticated telemetry is configured**, unless `true` (a deliberate, visible exception) |
| `TELEMETRY_SINK` | `memory`, `console`, `ndjson`, `otlp_http`, `btp_cloud_logging` (`memory`) | only `otlp_http` exports; `btp_cloud_logging` is a label and is **not** wired to an exporter |
| `TELEMETRY_ENDPOINT` | collector base URL | required for `otlp_http`; **https** in pilot/production; no credentials in the URL; `/v1/logs` is appended |
| `TELEMETRY_AUTH_REF` | secret alias | optional bearer token for the collector; `otlp_http` only |

Existing variables are unchanged (`docs/deployment/OPERATOR-RUNBOOK.md` section 2, `docs/operations/SLO-AND-ALERTS.md` section 2).

## 3. Reading `/health`

`/health` is public and carries no secrets. Check, in this order:

| Field | Healthy for a pilot | Red flag |
|---|---|---|
| `environmentTier` | `pilot` or `production` | `local` or `mock` on a deployed system |
| `isSynthetic` | `false` when live data is intended | `true` while users believe data is real |
| `components.dataProvider.mode` | the intended provider | `mock` in production |
| `components.platforms.platforms[]` | `verified: true`, `live: true` for a live lakehouse | `verified: false` (pilot/production will refuse the connection) |
| `components.secrets` | `source: file`, `tierCompliant: true`, `exception: false` | `exception: true` (acceptable only for the first pilot; remove at go-live) or `tierCompliant: false` |
| `components.telemetry` | `exporting: true`, `failed` flat, `dropped: 0` | `exporting: false` with an `otlp_http` sink, or `failed` growing |
| `components.aiEngine.approved` | `true` | `false` for a live provider |

`/health` states *configuration*, not *proof*: `live: true` means the configuration says so, not that a live conformance run has passed (that lives in `docs/data/FABRIC-FIELD-EVIDENCE.md`, where every item is currently PENDING).

## 4. Telemetry export (OTLP/HTTP logs)

- Sends OTLP/HTTP JSON to `<TELEMETRY_ENDPOINT>/v1/logs`. Records are redacted before they are queued (bearer tokens, e-mail addresses, money amounts, secret-named attributes).
- Never blocks the service: the queue is bounded (1,000 records, oldest dropped and counted), a batch is tried once (5 s timeout) and then dropped and counted.
- Counters (`sent`, `failed`, `dropped`, `queued`) are in `/health`. The last error is a fixed phrase, never the endpoint or token.
- **Unverified** against a real collector or BTP Cloud Logging (which expects mutual TLS that this does not implement). Proven against a loopback test server (`apps/cap/test/secrets-otlp.test.ts`).
- Emergency off: set `TELEMETRY_SINK=memory` (stops all export; the exporter is closed on the next configuration sync, so restart the service). `TELEMETRY_ENABLED=off` stops request logging but is not the export switch.

## 5. Routine tasks

| Task | How | Frequency |
|---|---|---|
| Check `/health` and the quality view | sections 3 above, `QualityPage` | daily |
| Rotate platform secrets | `docs/security/ROTATE-PLATFORM-SECRET.md` | per policy (not yet set) |
| Restore drill | `docs/operations/BACKUP-AND-RESTORE.md` | before go-live, then quarterly |
| Security checks | `.github/workflows/security.yml` (weekly) and CI | automatic |
| Replay evaluation gate | `.github/workflows/eval.yml` (every change and nightly) | automatic |
| Review dependency audit | `npm audit` (GAP-09) | weekly |

## 6. Operational ownership (to be named)

Nobody is yet responsible for paging, secret rotation or capacity approval for the Fabric, Power BI and SAP integrations (D-29, GAP-29). Until named, no integration may be called operated.
