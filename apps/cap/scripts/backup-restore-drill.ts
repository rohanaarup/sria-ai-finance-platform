/**
 * Backup and restore drill for the application database (G2-15). SQLite development database only.
 *
 *   node apps/cap/scripts/backup-restore-drill.ts [--source <sqlite file>] [--work <dir>] [--json]
 *
 * Takes a consistent snapshot, restores it into a clean directory, and proves that every table has the same
 * row count and content hash and that agent run states are unchanged. Prints table names, counts, hashes and
 * timings only; never row contents. Exit 0 = drill passed, 1 = a check failed, 2 = no database to test.
 *
 * It does NOT test SAP HANA Cloud, a second environment, or a network restore (GAP-28).
 */
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runDrill } from '../srv/lib/ops/backup-restore.ts';

const args = process.argv.slice(2);
const opt = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const here = dirname(fileURLToPath(import.meta.url));
const source = resolve(opt('--source') ?? join(here, '..', 'sqlite.db'));
const asJson = args.includes('--json');

if (!existsSync(source)) {
  console.error(`BLOCKED: no database at the given path. Run "npm run deploy -w apps/cap" first, or pass --source.`);
  process.exit(2);
}
const work = opt('--work') ? resolve(opt('--work')!) : mkdtempSync(join(tmpdir(), 'sria-drill-'));
const report = runDrill(source, work);
if (!opt('--work')) rmSync(work, { recursive: true, force: true });

if (asJson) console.log(JSON.stringify(report, null, 2));
else {
  console.log(`Backup and restore drill (${report.scope})`);
  for (const c of report.checks) console.log(`  ${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.detail && !c.ok ? `: ${c.detail}` : ''}`);
  console.log(`tables: ${report.tableCount}, rows: ${report.rowCount}`);
  console.log(`timings (ms): backup ${report.timingsMs.backup}, restore ${report.timingsMs.restore}, verify ${report.timingsMs.verify}, total ${report.timingsMs.total}`);
  console.log(`size (bytes): source ${report.sizeBytes.source}, backup ${report.sizeBytes.backup}, restored ${report.sizeBytes.restored}`);
  console.log(report.ok ? 'RESULT: PASSED' : 'RESULT: FAILED');
}
process.exit(report.ok ? 0 : 1);
