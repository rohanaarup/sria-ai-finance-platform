# Live AI provider approval record

**Status: NOT APPROVED.** No live provider may run until every field below is filled in by the named owners. The application enforces this: a live provider refuses to start unless `AI_PROVIDER_APPROVED=true` **and** this record is complete (the application reads it; see `apps/cap/srv/lib/config/ai-approval.ts`).

## How this record is signed (by people, never by code)

1. Fill in every row of the table. A value left empty, or still in `[square brackets]`, counts as not filled in. "Data processing terms signed" must start with `yes`.
2. Both the approver's role and the approver's name are required.
3. Only then change the status line above to exactly `**Status: APPROVED.**`.
4. Only after that set `AI_PROVIDER_APPROVED=true` in the runtime environment (never in git). The configuration check refuses a live provider if either step is missing.

| Item | Value |
|---|---|
| Provider and model | [to be decided: decision D-08] |
| Approved by (role) | [Security / Data Protection owner] |
| Approved by (name) | [full name of the approver] |
| Approval date | [date] |
| Data processing terms signed | [yes / no] |
| Data residency | [region: decision D-09] |
| Provider retains or trains on prompts | [no / yes, with details] |
| Data sent | Redacted request text only. No ledger rows, no credentials. |
| Budget limits | [tokens per run / per tenant per day, and cost caps in USD] |
| Price per million tokens (for estimates) | [input / output] |
| Key storage | [secret store name and alias; never in git] |

Evidence to attach: terms of service excerpt, data-processing agreement reference, redaction golden-test result, injection-suite result for the chosen model.
