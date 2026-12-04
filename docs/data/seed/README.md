# Synthetic gold-layer seed

`gold_fin_journal_line.csv` holds the **synthetic** finance fixtures (151 rows, tenant `TENANT_A`) in the gold-layer column order. It is generated, not hand-written:

```
node apps/cap/scripts/export-gold-seed.ts [--tenant TENANT_A] [--out docs/data/seed/gold_fin_journal_line.csv]
```

- Every row is fake test data (`source_system = SYNTHETIC_FIXTURES_V2`). Never replace it with real financial records, and never commit real data here.
- The tenant id must equal the tenant the platform uses for the connection (`TENANT_A` in development).
- Load it into the lakehouse with **explicit column types** from [../GOLD-LAYER-CONTRACT.md](../GOLD-LAYER-CONTRACT.md) section 4. In particular `fiscal_period` must be text (`01`), not a number, and `gl_account`, `company_code` and `document_id` must be text.
- To check a lakehouse loaded from this file, export the matching reference and reconcile (see the runbook, step 5).
