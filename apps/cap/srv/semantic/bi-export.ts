/**
 * BI measure export (G2-13, ADR-024): the semantic layer is the single source of KPI meaning; Power BI
 * (and, where entitled, SAC) IMPLEMENT the approved definitions. This module turns the approved
 * metric definitions into deterministic DAX measure definitions plus a structured, machine-readable
 * definition, and hashes the result, so a changed metric version changes the export hash.
 *
 * It only produces DOCUMENTS and data. Nothing here writes into a BI tenant: a person builds the
 * model from the generated specification (guide G-PBI-1), and the parity test then proves the model
 * agrees with the engine.
 *
 * `evaluateExport` is an INDEPENDENT local evaluator of the exported definitions. It checks that the
 * export means what the engine means; it does NOT run DAX and is never evidence about a real Power BI model.
 */
import { createHash } from 'node:crypto';
import type { FinanceRecord, FormulaNode } from '@sria/contracts';
import type { EnvironmentTier } from '../lib/config/app-config.ts';
import { dec, roundTo } from '../lib/finance/decimal.ts';
import type { Dec } from '../lib/finance/decimal.ts';
import type { SemanticCatalog } from './catalog.ts';
import { GLOBAL } from './catalog.ts';

export type BiDefinition =
  | { kind: 'BASE'; accountType: 'REVENUE' | 'EXPENSE'; positiveIndicator: 'C' | 'D' }
  | { kind: 'DERIVED'; formula: FormulaNode };

export interface BiMeasure {
  metricId: string; name: string; version: number; status: string; unit: 'CURRENCY' | 'PERCENT'; decimals: number;
  dax: string; definition: BiDefinition;
}
export interface BiExport {
  exportVersion: '1';
  /** Name of the fact table in the semantic model (the gold journal-line table). */
  table: string;
  measures: BiMeasure[];
  /** sha256 of the canonical content: changes whenever any measure's definition, version or status changes. */
  hash: string;
}

const TABLE = /^[A-Za-z_][A-Za-z0-9_]{0,60}$/;
const SAFE_NAME = /^[^\[\]'"\r\n]{1,80}$/;

const ident = (t: string) => `'${t}'`;
const col = (t: string, c: string) => `${ident(t)}[${c}]`;

function formulaToDax(node: FormulaNode, nameOf: (metricId: string) => string): string {
  if (node.kind === 'num') return node.value;
  if (node.kind === 'ref') return `[${nameOf(node.metricId)}]`;
  const l = formulaToDax(node.left, nameOf), r = formulaToDax(node.right, nameOf);
  // DIVIDE(a, b, 0): a zero denominator gives 0, exactly like the engine (which also raises a flag)
  return node.op === '/' ? `DIVIDE(${l}, ${r}, 0)` : `(${l} ${node.op} ${r})`;
}

export function buildBiExport(catalog: SemanticCatalog, opts: { tier: EnvironmentTier; tenant?: string; table?: string }): BiExport {
  const table = opts.table ?? 'fin_journal_line';
  if (!TABLE.test(table)) throw new Error('invalid table name');
  const tenant = opts.tenant ?? GLOBAL;
  const ids = catalog.listExecutable(opts.tier, tenant);
  const resolved = catalog.resolveForExecution(ids, opts.tier, tenant);
  const labels = new Map(resolved.map((m) => [m.metricId, m.label]));
  for (const [, label] of labels) if (!SAFE_NAME.test(label)) throw new Error(`metric label "${label}" cannot be used as a measure name`);
  const nameOf = (id: string) => labels.get(id) ?? id;
  const measures: BiMeasure[] = resolved.map((m) => {
    const v = m.version;
    if (v.kind === 'BASE') {
      if (v.accountType !== 'REVENUE' && v.accountType !== 'EXPENSE') throw new Error(`metric ${m.metricId}: unsupported account type`);
      const positive: 'C' | 'D' = v.signRule === 'CREDIT_POSITIVE' ? 'C' : 'D';
      const dax = `ROUND(SUMX(FILTER(${ident(table)}, ${col(table, 'account_type')} = "${v.accountType}"), IF(${col(table, 'debit_credit')} = "${positive}", ${col(table, 'amount')}, -${col(table, 'amount')})), ${v.decimals})`;
      const base: BiMeasure = { metricId: m.metricId, name: m.label, version: v.version, status: v.status, unit: v.unit, decimals: v.decimals, dax, definition: { kind: 'BASE', accountType: v.accountType, positiveIndicator: positive } };
      return base;
    }
    const derived: BiMeasure = {
      metricId: m.metricId, name: m.label, version: v.version, status: v.status, unit: v.unit, decimals: v.decimals,
      dax: `ROUND(${formulaToDax(m.formula!, nameOf)}, ${v.decimals})`, definition: { kind: 'DERIVED', formula: m.formula! }
    };
    return derived;
  }).sort((a, b) => a.metricId.localeCompare(b.metricId));
  const hash = createHash('sha256').update(JSON.stringify({ exportVersion: '1', table, measures })).digest('hex');
  return { exportVersion: '1', table, measures, hash };
}

/** Independent local evaluation of the exported definitions (NOT DAX): same meaning, separate implementation. */
export function evaluateExport(exp: BiExport, rows: readonly FinanceRecord[]): Map<string, Dec> {
  const out = new Map<string, Dec>();
  const byId = new Map(exp.measures.map((m) => [m.metricId, m]));
  const calc = (id: string): Dec => {
    const hit = out.get(id);
    if (hit) return hit;
    const m = byId.get(id);
    if (!m) throw new Error(`measure ${id} is not in the export`);
    let v: Dec;
    if (m.definition.kind === 'BASE') {
      const d = m.definition;
      v = rows.filter((r) => r.accountType === d.accountType).reduce((acc, r) => acc.plus(r.debitCredit === d.positiveIndicator ? dec(r.amount) : dec(r.amount).negated()), dec(0));
    } else v = walk(m.definition.formula);
    v = roundTo(v, m.decimals);
    if (v.isZero()) v = dec(0);
    out.set(id, v);
    return v;
  };
  const walk = (n: FormulaNode): Dec => {
    if (n.kind === 'num') return dec(n.value);
    if (n.kind === 'ref') return calc(n.metricId);
    const l = walk(n.left), r = walk(n.right);
    if (n.op === '+') return l.plus(r);
    if (n.op === '-') return l.minus(r);
    if (n.op === '*') return l.times(r);
    return r.isZero() ? dec(0) : l.div(r); // DIVIDE(l, r, 0)
  };
  for (const m of exp.measures) calc(m.metricId);
  return out;
}

export function renderBiSpec(exp: BiExport, meta: { date: string }): string {
  const t = exp.table;
  let md = `# Power BI semantic model specification (generated)\n\n`;
  md += `> **Generated from the semantic layer on ${meta.date}. Do not edit by hand.** Regenerate with \`node apps/cap/scripts/export-bi-measures.ts\`.\n\n`;
  md += `Export version \`${exp.exportVersion}\` · content hash \`${exp.hash}\` · ${exp.measures.length} measures · fact table \`${t}\`\n\n`;
  md += `**Approval status.** Measures marked PENDING_REVIEW are *not* approved by Finance (decision D-04). A model built from them is a development artefact only.\n\n`;
  md += `## 1. Table\n\nOne fact table, loaded from the lakehouse gold view (see docs/data/GOLD-LAYER-CONTRACT.md). No other table or relationship is required.\n\n`;
  md += `| Column | Type | Used by |\n|---|---|---|\n`;
  for (const [c, ty, use] of [['tenant_id', 'text', 'filter (always)'], ['company_code', 'text', 'filter / slicer'], ['fiscal_year', 'whole number', 'filter'], ['fiscal_period', 'text (2 chars)', 'filter'], ['account_type', 'text', 'measures'], ['amount', 'fixed decimal', 'measures'], ['currency', 'text', 'slicer (mandatory)'], ['debit_credit', 'text', 'measures']]) md += `| \`${c}\` | ${ty} | ${use} |\n`;
  md += `\n## 2. Rules that keep a report truthful\n\n`;
  md += `1. **Always filter by \`tenant_id\`** and **always slice by \`currency\`.** The engine reports one result per currency and never converts or adds currencies. A measure shown without a currency filter would add currencies together.\n`;
  md += `2. Keep \`fiscal_period\` and \`gl_account\` as **text**. A number type turns \`01\` into \`1\`.\n`;
  md += `3. **Do not enable row-level security on the model used for parity testing.** Microsoft states that service principals are not supported for datasets with row-level security or single sign-on for the Execute Queries API. Access control for the production model is reviewed separately (see KPI-PARITY-METHOD.md).\n`;
  md += `4. Behaviour for a group with **no rows** (blank versus zero) is to be confirmed in the live model; parity examples cover only groups that have data.\n`;
  md += `5. Do not change a measure's logic in Power BI. If a definition looks wrong, change it in the semantic layer, approve it, and regenerate this file.\n\n`;
  md += `## 3. Measures\n\n`;
  for (const m of exp.measures) {
    md += `### ${m.name}  (\`${m.metricId}@v${m.version}\`, ${m.status})\n\n`;
    md += `Unit ${m.unit}, ${m.decimals} decimals. ${m.definition.kind === 'BASE' ? `Signed sum over ${m.definition.accountType} lines (${m.definition.positiveIndicator} is positive).` : 'Derived from other measures.'}\n\n`;
    md += '```dax\n' + `${m.name} =\n${m.dax}\n` + '```\n\n';
  }
  return md;
}
