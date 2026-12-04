/**
 * Gold-layer SEED export (G2-12): turn the SYNTHETIC fixtures into a CSV that can be loaded into the
 * lakehouse (guide G-FAB-2), so the Fabric adapter has controlled, clearly fake data to read.
 *
 * The file contains synthetic records only (the fixtures are labelled synthetic in the repository).
 * Never use this script on real data and never commit real financial records.
 *
 * Usage:  node apps/cap/scripts/export-gold-seed.ts [--tenant TENANT_A] [--out docs/data/seed/gold_fin_journal_line.csv]
 * The tenant id must equal the tenant the platform will use for the connection (TENANT_A in development).
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SYNTHETIC_FINANCE_RECORDS_V2 } from '@sria/contracts';
import type { FinanceRecord } from '@sria/contracts';
import { JOURNAL_SELECT_COLUMNS } from '../srv/dataproduct/platform/query-builder.ts';

const csvCell = (v: unknown) => {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function goldSeedCsv(records: readonly FinanceRecord[], tenant: string): string {
  if (!/^[A-Za-z0-9_.-]{1,100}$/.test(tenant)) throw new Error('invalid tenant id');
  const lines = [JOURNAL_SELECT_COLUMNS.join(',')];
  for (const r of records) {
    const row: Record<string, unknown> = {
      tenant_id: tenant, record_id: r.recordId, company_code: r.companyCode, fiscal_year: r.fiscalYear, fiscal_period: r.fiscalPeriod,
      posting_date: r.postingDate, gl_account: r.glAccount, account_type: r.accountType, amount: r.amount, currency: r.currency,
      debit_credit: r.debitCredit, business_unit: r.businessUnit ?? '', cost_center: r.costCenter ?? '',
      document_id: `DOC-${r.recordId}`, source_system: 'SYNTHETIC_FIXTURES_V2'
    };
    lines.push(JOURNAL_SELECT_COLUMNS.map((c) => csvCell(row[c])).join(','));
  }
  return lines.join('\n') + '\n';
}

function main() {
  const args = process.argv.slice(2);
  const opt = (n: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
  const out = resolve(opt('out') ?? 'docs/data/seed/gold_fin_journal_line.csv');
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, goldSeedCsv(SYNTHETIC_FINANCE_RECORDS_V2, opt('tenant') ?? 'TENANT_A'));
  console.log(`Wrote ${SYNTHETIC_FINANCE_RECORDS_V2.length} synthetic rows to ${out}`);
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
