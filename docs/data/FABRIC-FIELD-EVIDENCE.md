# Fabric gold view: field evidence

**Status: PENDING. No real Fabric tenant has been connected.** This file is a placeholder. It is filled by `node apps/cap/scripts/fabric-discover.ts --out docs/data/FABRIC-FIELD-EVIDENCE.md` after the steps in [PLATFORM-CONNECTIVITY-RUNBOOK.md](PLATFORM-CONNECTIVITY-RUNBOOK.md).

Nothing below may be edited by hand to read as passed. A run that says **SIMULATED** is evidence about the local simulator only.

| Evidence | Required for | Status |
|---|---|---|
| Every column of the gold contract is present in the real view (types recorded) | G2-12.8 | **PENDING** |
| Read-only live checks pass: reachable; tenant-scoped read maps cleanly; an unknown tenant sees nothing; a hostile request is refused | G2-12.8 | **PENDING** |
| The token audience (`FABRIC_TOKEN_SCOPE`) works as the candidate default, or the working value is recorded | G2-12.8 | **PENDING** |
| The driver error numbers used to classify errors are checked against real failures (see `classifyDriverError`) | G2-12.8 | **PENDING** |
| The workspace role actually needed by the service principal on the SQL endpoint (least privilege) | G2-12.8 | **PENDING** |
| Gold reconciliation against the reference matches to the cent (live run, not SIMULATED) | G2-12.7 (live part) | **PENDING** |
| The Finance owner has reviewed the gold-layer contract | G2-12.1 | **PENDING** |
| Verified attestation (who, when, which evidence) | Pilot / production tier | **NOT GIVEN** |

## Run records

*(none: the scripts append dated sections below this line)*
