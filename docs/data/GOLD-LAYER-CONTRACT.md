# Gold-layer data contract (G2-12, ADR-023)

**Status: DRAFT. Awaiting review by the Finance owner (acceptance criterion G2-12.1 stays PENDING until that review is recorded in section 11).**
Owners below are **roles**. No person has been nominated yet (decision D-04); a role is not a signature.

## 1. Why this document exists

AGENT SRIA reads enterprise data from a **gold layer** in a lakehouse (Microsoft Fabric first). The adapter reads a view whose shape is fixed here, so:

- SAP table and field names never appear in the platform: they stay upstream of the gold layer;
- the route from SAP (or any source) into the gold layer can change without changing a line of AGENT SRIA code (decision D-23, [SAP-TO-GOLD-ROUTE.md](SAP-TO-GOLD-ROUTE.md));
- every rule that matters to Finance (sign, currency, calendar, completeness) is written down once and tested.

This contract is enforced by code: `GoldJournalLineRowSchema` (packages/contracts/src/platform.ts) is strict, and a test keeps the adapter's column list equal to it.

## 2. Layers

| Layer | Holds | Who reads it | Rule |
|---|---|---|---|
| **Bronze** | Raw copies exactly as received from the source, plus load metadata | Data engineers only, for audit and replay | Never read by AGENT SRIA. Never edited. |
| **Silver** | Cleaned, conformed, validated data (types fixed, duplicates and bad rows identified, currencies and periods normalised) | Data engineers and the quality rules | Never read by AGENT SRIA. |
| **Gold** | Business-ready tables that follow this contract | **AGENT SRIA, through one read-only view** | Changes are additive and reviewed (section 10). |

Medallion architecture reference: Microsoft Learn, *Implement medallion lakehouse architecture in Fabric* (link in the roadmap).

## 3. Tables

| Table / view | Purpose | Read by AGENT SRIA in G2-12? | Owner (role) |
|---|---|---|---|
| `gold.fin_journal_line` | One row per journal-entry line, the grain the platform computes from | **Yes** (the only table read) | Finance owner for meaning; data-engineering owner for loading |
| `gold.dim_company` | Company codes and names (conformed dimension) | No: reserved | Finance owner |
| `gold.dim_account` | Accounts, account type and group (conformed dimension) | No: reserved | Finance owner |
| `gold.dim_fiscal_period` | Fiscal calendar (periods 01–16 per year and variant) | No: reserved | Finance owner |

The three dimension tables are **defined as reserved names** so that later phases (data versions, BI models) have an agreed home. AGENT SRIA does not select from them in this phase and nothing may depend on their content yet.

The view name is configuration (`FABRIC_GOLD_VIEW`, default `gold.fin_journal_line`). If the lakehouse cannot hold schemas, use a prefixed name such as `gold_fin_journal_line` and set the variable; the name is validated and allowlisted at startup, never taken from a request.

## 4. `gold.fin_journal_line`: columns

Grain: **one journal-entry line**. Types are the lakehouse (T-SQL) types the load must create. **Declare them explicitly:** a load that guesses types turns `01` into the number 1; the adapter then reports every such row as an invalid period (by design).

| Column | Type | Null | Meaning | Becomes (FinanceRecord) |
|---|---|---|---|---|
| `tenant_id` | varchar(100) | no | The customer organisation that owns the row. Every query filters on it. | (governance; checked on every row) |
| `record_id` | varchar(200) | no | Posting key, unique per tenant and company within the layer | `recordId` |
| `company_code` | varchar(10) | no | Legal entity | `companyCode` |
| `fiscal_year` | int | no | Fiscal year | `fiscalYear` |
| `fiscal_period` | char(2) | no | `01`–`16`, exactly two characters (13–16 are special periods) | `fiscalPeriod` |
| `posting_date` | date | no | Posting date (ISO) | `postingDate` |
| `gl_account` | varchar(20) | no | General-ledger account as text (no number conversion) | `glAccount` |
| `account_type` | varchar(10) | no | `REVENUE`, `EXPENSE` or `OTHER`: decided **upstream** by the chart-of-accounts mapping | `accountType` |
| `amount` | decimal(23,2) | no | **Absolute** amount, never negative (see 5) | `amount` |
| `currency` | char(3) | yes | ISO currency of the amount. **Null is allowed only so that the rule can flag it** (see 7). | `currency` |
| `debit_credit` | char(1) | no | `D` or `C` | `debitCredit` |
| `business_unit` | varchar(40) | yes | Segment / business unit | `businessUnit` |
| `cost_center` | varchar(40) | yes | Cost centre | `costCenter` |
| `document_id` | varchar(100) | yes | Journal document the line belongs to (needed for the balance check) | (governance) |
| `source_system` | varchar(60) | yes | Lineage: the system the line came from | (governance) |

Additional lineage columns that a pipeline wants to keep (batch id, loaded-at timestamp, source key) may exist in the view but are **not selected**: the adapter selects exactly the columns above, in this order.

**Keys.** Lakehouse tables do not enforce primary keys. `(tenant_id, company_code, record_id)` is *expected* to be unique; the platform detects violations (`DUPLICATE_POSTING_KEY`) instead of assuming them away.

## 5. Sign convention

- `amount` is stored **absolute (≥ 0)**. The direction is carried only by `debit_credit`.
- The platform derives revenue and expense results from `account_type` and `debit_credit` using the semantic layer's approved formulas (decimal arithmetic).
- A negative amount is a contract violation: the adapter refuses the whole page (`MALFORMED`) rather than guessing what the sign meant.
- Whether the source system exports signed or absolute amounts is decided and tested in the silver step, not here. The upstream mapping must be reconciled with Finance (see the reconciliation script).

## 6. Currency and fiscal calendar

- One currency per line. **There is no conversion** anywhere in the platform: totals are reported per currency (existing rule).
- A line without a currency is reported under the placeholder currency **`XNA`** ("not available"). `XNA` is its own currency everywhere: it is never added to, converted into or compared with a real one, and it never displays as dollars. (`XXX` is deliberately *not* used: existing tools treat `XXX` as an "empty group" wildcard.)
- `fiscal_period` follows the customer's fiscal-year variant as loaded; the platform does not re-derive calendars. The calendar is documented in `gold.dim_fiscal_period` once that table is populated.

## 7. Quality rules (and what the user sees)

| Rule | Detected by | Result for the user |
|---|---|---|
| Duplicate posting key | Data product, across all pages | Flag `DUPLICATE_POSTING_KEY`; totals include every occurrence |
| Missing currency | Adapter, per row | Row reported under `XNA`; flag `MISSING_CURRENCY` |
| Invalid period (not `01`–`16`, two characters) | Adapter, per row | Row **excluded** and flag `INVALID_PERIOD` (or the read is refused when the connection's `badRowPolicy` is `refuse`) |
| Unbalanced document (debits ≠ credits per document and currency, to the cent) | Adapter, once per read, **only when `documentBalanceCheck` is on** | Flag `UNBALANCED_DOCUMENT` with a count; lines are included as loaded |

The balance check is **off by default**. It is valid only when the view holds **complete** journal documents (every line, both sides). A view that holds only revenue and expense lines would flag every document. The Finance owner decides per connection.

Messages never contain amounts, accounts or document numbers. Invalid-period rows are excluded *and said so*; nothing is dropped silently.

## 8. Tenancy and access

- `tenant_id` is mandatory and filtered in **every** generated query; the tenant comes only from the verified request, never from a model or user.
- The adapter checks that every returned row carries the requesting tenant; any other row fails the whole read.
- The service principal has **read-only access to gold only** and no access to bronze or silver.
- Platform hosts are reachable only if listed in the egress allowlist (`FABRIC_ALLOWED_HOSTS`).

## 9. Loading rules (for the data-engineering owner)

1. Create the table with the explicit types above (do not rely on type inference from a file).
2. Load synthetic seed data first ([seed/gold_fin_journal_line.csv](seed/gold_fin_journal_line.csv), 151 synthetic rows, tenant `TENANT_A`).
3. Never load real financial data into a trial or evaluation capacity.
4. Real data enters only through the route chosen in [SAP-TO-GOLD-ROUTE.md](SAP-TO-GOLD-ROUTE.md) after it is decided.

## 10. Change control

- Adding a column to the view is allowed and invisible to AGENT SRIA until the contract and the code select it together.
- Renaming, retyping or removing a column, or changing the sign or calendar convention, needs a contract change reviewed by the Finance owner, a version note here, and updated tests.
- The contract version is `gold-contract-v1` (reported in provenance as the adapter's API version).

## 11. Review record

| Item | Status |
|---|---|
| Finance owner review of sections 4–7 | **PENDING** (no Finance owner nominated: D-04) |
| Data-engineering owner confirms loading rules (section 9) | **PENDING** |
| Real lakehouse matches section 4 (see FABRIC-FIELD-EVIDENCE.md) | **PENDING** (no tenant connected) |
| Tables 3: reserved dimensions populated | Not started (later phase) |
