/**
 * Backup, restore and verification for the application database (G2-15). SQLite only.
 *
 * This is the DEVELOPMENT-database drill. It proves the method and the checks, not the production
 * store: SAP HANA Cloud (D-27) has its own backup service and is not entitled here (GAP-28).
 *
 *  - backup:  `VACUUM INTO` produces one consistent snapshot even while the database is in WAL mode; the
 *             source is opened read-only and never modified.
 *  - restore: the snapshot is copied into a clean directory (no WAL or journal files).
 *  - verify:  integrity_check, the same table set, the same row count and the same content hash per table,
 *             and the same state of agent runs. Table CONTENTS are hashed and never printed, so a report
 *             contains table names, counts and hashes only.
 */
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, rmSync, statSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export interface TableDigest { table: string; rows: number; sha256: string }
export interface Fingerprint { integrity: string; tables: TableDigest[]; runStates: Record<string, number> }
export interface Check { name: string; ok: boolean; detail?: string }
export interface DrillReport {
  ok: boolean; checks: Check[];
  timingsMs: { backup: number; restore: number; verify: number; total: number };
  sizeBytes: { source: number; backup: number; restored: number };
  tableCount: number; rowCount: number;
  /** What was measured and what was not. */
  scope: string;
}

const qi = (n: string) => `"${n.replace(/"/g, '""')}"`;
const json = (v: unknown) => JSON.stringify(v, (_k, x) => typeof x === 'bigint' ? `${x}n` : x instanceof Uint8Array ? `b64:${Buffer.from(x).toString('base64')}` : x);

function userTables(db: DatabaseSync): string[] {
  return (db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name`).all() as Array<{ name: string }>).map((r) => r.name);
}

/** Fingerprint of a database file, computed read-only. */
export function fingerprint(file: string): Fingerprint {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const integrity = (db.prepare('PRAGMA integrity_check').get() as { integrity_check: string }).integrity_check;
    const tables: TableDigest[] = [];
    for (const t of userTables(db)) {
      const h = createHash('sha256'); let rows = 0;
      const order = (db.prepare(`PRAGMA table_info(${qi(t)})`).all() as Array<{ pk: number; name: string }>).filter((c) => c.pk > 0).sort((a, b) => a.pk - b.pk).map((c) => qi(c.name));
      const sql = `SELECT * FROM ${qi(t)} ORDER BY ${order.length ? order.join(', ') : 'rowid'}`;
      for (const r of db.prepare(sql).iterate()) { h.update(json(r)); h.update('\n'); rows++; }
      tables.push({ table: t, rows, sha256: h.digest('hex') });
    }
    const runStates: Record<string, number> = {};
    if (tables.some((t) => t.table === 'sria_finance_AgentRuns')) {
      const cols = (db.prepare(`PRAGMA table_info("sria_finance_AgentRuns")`).all() as Array<{ name: string }>).map((c) => c.name);
      const col = cols.find((c) => c.toLowerCase() === 'state') ?? cols.find((c) => c.toLowerCase() === 'status');
      if (col) for (const r of db.prepare(`SELECT ${qi(col)} AS s, COUNT(*) AS n FROM "sria_finance_AgentRuns" GROUP BY ${qi(col)}`).all() as Array<{ s: string; n: number }>) runStates[String(r.s)] = Number(r.n);
    }
    return { integrity, tables, runStates };
  } finally { db.close(); }
}

/** Consistent snapshot of `source` into `backupFile` (must not exist). */
export function backup(source: string, backupFile: string): void {
  if (existsSync(backupFile)) throw new Error('The backup file already exists; backups are never overwritten.');
  mkdirSync(dirname(resolve(backupFile)), { recursive: true });
  const db = new DatabaseSync(source, { readOnly: true });
  try { db.exec(`VACUUM INTO '${backupFile.replace(/'/g, "''")}'`); } finally { db.close(); }
}

/** Copy the snapshot into a clean directory and return the restored file path. */
export function restore(backupFile: string, cleanDir: string): string {
  if (existsSync(cleanDir) && readdirSync(cleanDir).length > 0) throw new Error('The restore target must be an empty directory.');
  mkdirSync(cleanDir, { recursive: true });
  const target = join(cleanDir, 'restored.sqlite');
  copyFileSync(backupFile, target);
  return target;
}

/** Compare a restored database with the fingerprint taken from the source. */
export function verify(expected: Fingerprint, restoredFile: string): Check[] {
  const got = fingerprint(restoredFile);
  const checks: Check[] = [{ name: 'integrity_check is ok', ok: got.integrity === 'ok', detail: got.integrity }];
  const want = new Map(expected.tables.map((t) => [t.table, t])); const have = new Map(got.tables.map((t) => [t.table, t]));
  const missing = [...want.keys()].filter((k) => !have.has(k)); const extra = [...have.keys()].filter((k) => !want.has(k));
  checks.push({ name: 'same set of tables', ok: !missing.length && !extra.length, detail: missing.length || extra.length ? `missing: ${missing.join(',') || '-'}; extra: ${extra.join(',') || '-'}` : `${want.size} tables` });
  let mismatched = 0;
  for (const [t, w] of want) {
    const h = have.get(t); if (!h) continue;
    if (h.rows !== w.rows) { mismatched++; checks.push({ name: `${t}: row count`, ok: false, detail: `expected ${w.rows}, got ${h.rows}` }); }
    else if (h.sha256 !== w.sha256) { mismatched++; checks.push({ name: `${t}: content`, ok: false, detail: 'content hash differs' }); }
  }
  checks.push({ name: `row counts and content hashes match for all ${want.size} tables`, ok: mismatched === 0 && !missing.length });
  { const same = json(sortKeys(got.runStates)) === json(sortKeys(expected.runStates)); checks.push({ name: 'agent run states unchanged', ok: same, detail: same ? undefined : `restored: ${json(sortKeys(got.runStates))}` }); }
  return checks;
}
const sortKeys = (o: Record<string, number>) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)));

/** Full drill: fingerprint source → backup → restore into a clean directory → verify, with timings. */
export function runDrill(sourceFile: string, workDir: string): DrillReport {
  const t0 = performance.now();
  const before = fingerprint(sourceFile);
  const backupFile = join(workDir, 'backup.sqlite'); const cleanDir = join(workDir, 'restore');
  rmSync(workDir, { recursive: true, force: true }); mkdirSync(workDir, { recursive: true });
  const t1 = performance.now(); backup(sourceFile, backupFile);
  const t2 = performance.now(); const restored = restore(backupFile, cleanDir);
  const t3 = performance.now(); const checks = verify(before, restored);
  const t4 = performance.now();
  checks.unshift({ name: 'source database is intact before the backup', ok: before.integrity === 'ok', detail: before.integrity });
  return {
    ok: checks.every((c) => c.ok), checks,
    timingsMs: { backup: Math.round(t2 - t1), restore: Math.round(t3 - t2), verify: Math.round(t4 - t3), total: Math.round(t4 - t0) },
    sizeBytes: { source: statSync(sourceFile).size, backup: statSync(backupFile).size, restored: statSync(restored).size },
    tableCount: before.tables.length, rowCount: before.tables.reduce((n, t) => n + t.rows, 0),
    scope: 'SQLite development database on one machine; not HANA Cloud, not a separate environment, not a network restore'
  };
}
