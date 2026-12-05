/**
 * Generates tests/parity/golden-kpis.synthetic.json: expected KPI values for SYNTHETIC fixture data,
 * computed with WHOLE-CENT INTEGER arithmetic (BigInt) so that the expected values share no code with
 * the engine (which uses decimal.js) or with the BI export.
 *
 * These are PROVISIONAL examples for development. Real golden examples must come from the Finance owner
 * (guide G-FIN-1) and are then marked FINANCE_SIGNED in the file's status field.
 *
 * Run from the repository root:  node tests/parity/make-golden.mjs
 */
import { writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SYNTHETIC_FINANCE_RECORDS_V2 } from '@sria/contracts';

const toCents = (x) => BigInt(Math.round(x * 100));
const fmt = (c) => { const neg = c < 0n; const a = neg ? -c : c; return `${neg ? '-' : ''}${a / 100n}.${String(a % 100n).padStart(2, '0')}`; };
/** round(n / d), halves away from zero (what decimal.js ROUND_HALF_UP does) */
function divRound(n, d) {
  const neg = (n < 0n) !== (d < 0n); const an = n < 0n ? -n : n, ad = d < 0n ? -d : d;
  let q = an / ad; if ((an % ad) * 2n >= ad) q += 1n;
  return neg ? -q : q;
}

const examples = [];
const companies = [...new Set(SYNTHETIC_FINANCE_RECORDS_V2.map((r) => r.companyCode))].sort();
const ranges = [['01', '12'], ['01', '03'], ['04', '06'], ['07', '09']];
for (const entity of companies) for (const fiscalYear of [2025, 2026]) for (const [periodFrom, periodTo] of ranges) {
  const scope = SYNTHETIC_FINANCE_RECORDS_V2.filter((r) => r.companyCode === entity && r.fiscalYear === fiscalYear && r.fiscalPeriod >= periodFrom && r.fiscalPeriod <= periodTo);
  for (const currency of [...new Set(scope.map((r) => r.currency))].sort()) {
    const rows = scope.filter((r) => r.currency === currency);
    let rev = 0n, exp = 0n;
    for (const r of rows) {
      const c = toCents(r.amount);
      if (r.accountType === 'REVENUE') rev += r.debitCredit === 'C' ? c : -c;
      if (r.accountType === 'EXPENSE') exp += r.debitCredit === 'D' ? c : -c;
    }
    const net = rev - exp;
    const margin = rev === 0n ? 0n : divRound(net * 10000n, rev);
    examples.push({
      id: `G-${entity}-${fiscalYear}-P${periodFrom}-${periodTo}-${currency}`,
      description: `Company ${entity}, fiscal year ${fiscalYear}, periods ${periodFrom}–${periodTo}, ${currency}${rev === 0n ? ' (zero revenue: margin is 0 by rule)' : ''}`,
      tenant: 'TENANT_A', entity, fiscalYear, periodFrom, periodTo, currency,
      expected: { total_revenue: fmt(rev), total_expenses: fmt(exp), net_profit: fmt(net), profit_margin: fmt(margin) }
    });
  }
}
const picked = examples.filter((e) => Number(e.expected.total_revenue) !== 0 || Number(e.expected.total_expenses) !== 0).slice(0, 28);
const golden = {
  version: '1', status: 'SYNTHETIC_PROVISIONAL',
  note: 'Synthetic fixture data, computed with whole-cent integer arithmetic independent of the engine. NOT signed by Finance; replace with the Finance-signed table (guide G-FIN-1) and set status to FINANCE_SIGNED.',
  tolerance: { currency: '0.01', percent: '0.01' },
  examples: picked
};
const out = resolve(dirname(fileURLToPath(import.meta.url)), 'golden-kpis.synthetic.json');
writeFileSync(out, JSON.stringify(golden, null, 2) + '\n');
console.log(`wrote ${picked.length} examples -> ${out}`);
