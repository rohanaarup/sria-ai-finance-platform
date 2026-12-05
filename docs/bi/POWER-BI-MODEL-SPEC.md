# Power BI semantic model specification (generated)

> **Generated from the semantic layer on 2026-12-05. Do not edit by hand.** Regenerate with `node apps/cap/scripts/export-bi-measures.ts`.

Export version `1` · content hash `4967d794f033eafe1774c58fb6a7acb861b83832dd5c992ad4dea97db2a78dd3` · 4 measures · fact table `fin_journal_line`

**Approval status.** Measures marked PENDING_REVIEW are *not* approved by Finance (decision D-04). A model built from them is a development artefact only.

## 1. Table

One fact table, loaded from the lakehouse gold view (see docs/data/GOLD-LAYER-CONTRACT.md). No other table or relationship is required.

| Column | Type | Used by |
|---|---|---|
| `tenant_id` | text | filter (always) |
| `company_code` | text | filter / slicer |
| `fiscal_year` | whole number | filter |
| `fiscal_period` | text (2 chars) | filter |
| `account_type` | text | measures |
| `amount` | fixed decimal | measures |
| `currency` | text | slicer (mandatory) |
| `debit_credit` | text | measures |

## 2. Rules that keep a report truthful

1. **Always filter by `tenant_id`** and **always slice by `currency`.** The engine reports one result per currency and never converts or adds currencies. A measure shown without a currency filter would add currencies together.
2. Keep `fiscal_period` and `gl_account` as **text**. A number type turns `01` into `1`.
3. **Do not enable row-level security on the model used for parity testing.** Microsoft states that service principals are not supported for datasets with row-level security or single sign-on for the Execute Queries API. Access control for the production model is reviewed separately (see KPI-PARITY-METHOD.md).
4. Behaviour for a group with **no rows** (blank versus zero) is to be confirmed in the live model; parity examples cover only groups that have data.
5. Do not change a measure's logic in Power BI. If a definition looks wrong, change it in the semantic layer, approve it, and regenerate this file.

## 3. Measures

### Net Profit  (`net_profit@v1`, PENDING_REVIEW)

Unit CURRENCY, 2 decimals. Derived from other measures.

```dax
Net Profit =
ROUND(([Total Revenue] - [Total Expenses]), 2)
```

### Profit Margin (%)  (`profit_margin@v1`, PENDING_REVIEW)

Unit PERCENT, 2 decimals. Derived from other measures.

```dax
Profit Margin (%) =
ROUND((DIVIDE([Net Profit], [Total Revenue], 0) * 100), 2)
```

### Total Expenses  (`total_expenses@v1`, PENDING_REVIEW)

Unit CURRENCY, 2 decimals. Signed sum over EXPENSE lines (D is positive).

```dax
Total Expenses =
ROUND(SUMX(FILTER('fin_journal_line', 'fin_journal_line'[account_type] = "EXPENSE"), IF('fin_journal_line'[debit_credit] = "D", 'fin_journal_line'[amount], -'fin_journal_line'[amount])), 2)
```

### Total Revenue  (`total_revenue@v1`, PENDING_REVIEW)

Unit CURRENCY, 2 decimals. Signed sum over REVENUE lines (C is positive).

```dax
Total Revenue =
ROUND(SUMX(FILTER('fin_journal_line', 'fin_journal_line'[account_type] = "REVENUE"), IF('fin_journal_line'[debit_credit] = "C", 'fin_journal_line'[amount], -'fin_journal_line'[amount])), 2)
```

