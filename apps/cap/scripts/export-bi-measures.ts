/**
 * Export the approved metric definitions as Power BI measure definitions (G2-13, ADR-024).
 *
 * Writes two files (documents only: nothing is written into any BI tenant):
 *   docs/bi/POWER-BI-MODEL-SPEC.md      human-readable specification with the DAX, generated
 *   docs/bi/bi-measures.export.json     machine-readable definitions + content hash
 *
 * Usage:  node apps/cap/scripts/export-bi-measures.ts [--tier local|pilot|production] [--tenant ID] [--out-dir docs/bi]
 * The default tier is `local`, which includes metrics that are still PENDING_REVIEW (the spec marks them).
 * For a pilot or production model use --tier pilot: only Finance-approved metrics are then exported.
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ENVIRONMENT_TIERS } from '../srv/lib/config/app-config.ts';
import type { EnvironmentTier } from '../srv/lib/config/app-config.ts';
import { ensureSemanticLoaded, getSemanticCatalog } from '../srv/semantic/runtime.ts';
import { buildBiExport, renderBiSpec } from '../srv/semantic/bi-export.ts';

async function main() {
  const args = process.argv.slice(2);
  const opt = (n: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
  const tier = (opt('tier') ?? 'local') as EnvironmentTier;
  if (!ENVIRONMENT_TIERS.includes(tier)) { console.error(`BLOCKED: unknown tier "${tier}"`); process.exit(2); }
  await ensureSemanticLoaded();
  let exp;
  try { exp = buildBiExport(getSemanticCatalog(), { tier, tenant: opt('tenant') }); } catch (e) { console.error(`BLOCKED: ${(e as Error).message}`); process.exit(2); }
  if (!exp.measures.length) { console.error(`BLOCKED: no metric is executable in the ${tier} tier (none is approved yet), so there is nothing to export.`); process.exit(2); }
  const dir = opt('out-dir') ? resolve(opt('out-dir')!) : resolve(dirname(fileURLToPath(import.meta.url)), '../../../docs/bi');
  mkdirSync(dir, { recursive: true });
  writeFileSync(resolve(dir, 'POWER-BI-MODEL-SPEC.md'), renderBiSpec(exp, { date: new Date().toISOString().slice(0, 10) }));
  writeFileSync(resolve(dir, 'bi-measures.export.json'), JSON.stringify(exp, null, 2) + '\n');
  console.log(`Exported ${exp.measures.length} measures (tier ${tier}); content hash ${exp.hash}`);
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
