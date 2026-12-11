# Capability switches (G2-17, ADR-029)

Four capability classes exist. **Every one is OFF for every tenant until a TenantAdmin turns it on.** A switch is a trusted, audited setting; it is never read from chat text or model output.

| Class | Tools | Risk if on | Extra rule |
|---|---|---|---|
| `external-network` | `web_research` | Fetched pages are untrusted text and could carry injection or be used to leak data | Domain allowlist, https only, no private addresses, redirects revalidated, size/time limits, no tenant data in queries (decision D-32) |
| `document-read` | `search_documents`, `answer_from_documents` | Wrong or stale documents give wrong answers; documents are untrusted text | Only approved documents with a named owner are indexed; tenant scoped; retention enforced; answers cite a passage or say no source supports them (D-33) |
| `scheduled-run` | `schedule_task` | A run acts while nobody watches | Owner, per-run and total token budget, run limit and minimum interval are mandatory; 3 failures in a row pause it; runs under a technical principal (D-31) |
| `external-write` | `draft_report`, `draft_message` | A drafted artefact could be sent | Drafts are only prepared. Approval is bound to the SHA-256 of the exact content, a different person must approve, any edit voids it, and delivery goes through a sink that is **off** (it throws) |

No class writes to SAP. A test scans the new code for SAP adapter imports and non-GET requests.

## Rollback
Switch the class off. The tools stay registered but are denied. `runPlanSteps({ forceSequential: true })` turns parallel execution off.

## Not done yet (see G2-17-REPORT.md)
The modules are built and tested, but are not yet registered as agent tools, wired into the run engine, persisted to tables or shown in the UI.
