/**
 * Secret presence check (G2-15), used after creating or rotating a credential.
 *
 *   node apps/cap/scripts/check-secrets.ts --aliases fabric-sp-main,otlp-token
 *
 * Reads the configured secret source (SECRET_SOURCE / SECRET_FILE_DIR) and reports, per alias, only whether
 * a value is present. It never prints a value, a length, a hash or a path. Exit 0 = all present, 1 = at least
 * one missing, 2 = bad usage. It does NOT test that the credential is accepted by the platform: that is the
 * live conformance step in docs/data/PLATFORM-CONNECTIVITY-RUNBOOK.md.
 */
import { loadConfig } from '../srv/lib/config/app-config.ts';
import { createSecretSource, describeSecretSource } from '../srv/lib/secrets/index.ts';

const i = process.argv.indexOf('--aliases');
const aliases = i >= 0 ? (process.argv[i + 1] ?? '').split(',').map((s) => s.trim()).filter(Boolean) : [];
if (!aliases.length) { console.error('Usage: node apps/cap/scripts/check-secrets.ts --aliases <alias>[,<alias>...]'); process.exit(2); }

const cfg = loadConfig();
const source = createSecretSource(cfg);
const d = describeSecretSource(cfg);
console.log(`Secret source: ${d.source}${d.exception ? ' (recorded exception)' : ''}${d.tierCompliant ? '' : ' (NOT compliant with this tier)'}`);
let missing = 0;
for (const a of aliases) {
  let present = false;
  try { present = Boolean(source.get(a)); } catch { present = false; }
  if (!present) missing++;
  console.log(`  ${present ? 'present' : 'MISSING'}  ${a}`);
}
console.log(missing ? `RESULT: ${missing} missing` : 'RESULT: all present');
process.exit(missing ? 1 : 0);
