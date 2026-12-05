/**
 * G2-15 backup and restore drill logic, on a small SQLite database built here (no real data).
 *
 * What this proves: a restore into a clean directory is detected as identical, and every kind of damage the
 * drill is meant to catch (changed value, missing row, missing table, extra table, changed run state,
 * corrupted file) is reported as a failure. A drill that cannot fail would be evidence of nothing.
 * What it does NOT prove: anything about SAP HANA Cloud (GAP-28).
 */
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { backup, fingerprint, restore, runDrill, verify } from '../srv/lib/ops/backup-restore.ts';

const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'sria-br-')); dirs.push(d); return d; };
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); });

function makeDb(file: string): void {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode=WAL');
  db.exec(`CREATE TABLE sria_finance_AuditEvents (ID TEXT PRIMARY KEY, action TEXT, createdAt TEXT);
           CREATE TABLE sria_finance_AgentRuns (ID TEXT PRIMARY KEY, state TEXT, tenantId TEXT);
           CREATE TABLE sria_finance_AgentEvents (runId TEXT, seq INTEGER, type TEXT, payload BLOB, PRIMARY KEY (runId, seq));`);
  for (let i = 0; i < 50; i++) db.prepare('INSERT INTO sria_finance_AuditEvents VALUES (?,?,?)').run(`a${i}`, i % 3 ? 'READ' : 'WRITE', `2026-12-0${(i % 9) + 1}`);
  for (let i = 0; i < 8; i++) db.prepare('INSERT INTO sria_finance_AgentRuns VALUES (?,?,?)').run(`r${i}`, i < 5 ? 'COMPLETED' : i < 7 ? 'FAILED' : 'RUNNING', i % 2 ? 'TENANT_A' : 'TENANT_B');
  for (let i = 0; i < 8; i++) for (let s = 1; s <= 4; s++) db.prepare('INSERT INTO sria_finance_AgentEvents VALUES (?,?,?,?)').run(`r${i}`, s, 'STEP', new Uint8Array([i, s, 255]));
  db.close();
}
const names = (cs: { ok: boolean; name: string }[]) => cs.filter((c) => !c.ok).map((c) => c.name);

describe('backup and restore drill', () => {
  it('a restore into a clean directory is identical: integrity, tables, counts, hashes and run states', () => {
    const d = tmp(); const src = join(d, 'src.sqlite'); makeDb(src);
    const r = runDrill(src, join(d, 'work'));
    assert.equal(r.ok, true, JSON.stringify(r.checks.filter((c) => !c.ok)));
    assert.equal(r.tableCount, 3); assert.equal(r.rowCount, 50 + 8 + 32);
    assert.ok(r.timingsMs.total >= 0 && r.sizeBytes.restored > 0);
    assert.match(r.scope, /not HANA Cloud/);
  });
  it('the source is not modified by the backup (opened read-only)', () => {
    const d = tmp(); const src = join(d, 'src.sqlite'); makeDb(src);
    const before = fingerprint(src); backup(src, join(d, 'b.sqlite')); const after = fingerprint(src);
    assert.deepEqual(after, before);
  });
  it('the report carries counts and hashes, never row contents', () => {
    const d = tmp(); const src = join(d, 'src.sqlite'); makeDb(src);
    const text = JSON.stringify(runDrill(src, join(d, 'work')));
    for (const secret of ['TENANT_A', 'WRITE', 'COMPLETED']) assert.ok(!text.includes(secret), secret);
  });
  it('a snapshot taken while the database is in WAL mode includes the committed rows', () => {
    const d = tmp(); const src = join(d, 'src.sqlite'); makeDb(src);
    const live = new DatabaseSync(src); live.prepare('INSERT INTO sria_finance_AuditEvents VALUES (?,?,?)').run('late', 'READ', '2026-12-31');
    backup(src, join(d, 'b.sqlite'));
    const b = new DatabaseSync(join(d, 'b.sqlite'), { readOnly: true });
    assert.equal((b.prepare("SELECT COUNT(*) AS n FROM sria_finance_AuditEvents WHERE ID='late'").get() as { n: number }).n, 1);
    b.close(); live.close();
  });

  describe('damage is detected', () => {
    const setup = () => { const d = tmp(); const src = join(d, 'src.sqlite'); makeDb(src); const want = fingerprint(src); backup(src, join(d, 'b.sqlite')); const out = restore(join(d, 'b.sqlite'), join(d, 'restore')); return { want, out, d }; };
    const damage = (file: string, sql: string) => { const db = new DatabaseSync(file); db.exec(sql); db.close(); };

    it('a changed value', () => { const { want, out } = setup(); damage(out, "UPDATE sria_finance_AuditEvents SET action='X' WHERE ID='a1'"); assert.ok(names(verify(want, out)).includes('sria_finance_AuditEvents: content')); });
    it('a deleted row', () => { const { want, out } = setup(); damage(out, "DELETE FROM sria_finance_AgentEvents WHERE runId='r0' AND seq=4"); assert.ok(names(verify(want, out)).includes('sria_finance_AgentEvents: row count')); });
    it('a changed binary payload', () => { const { want, out } = setup(); damage(out, "UPDATE sria_finance_AgentEvents SET payload=x'00' WHERE runId='r1' AND seq=2"); assert.ok(names(verify(want, out)).includes('sria_finance_AgentEvents: content')); });
    it('a missing table', () => { const { want, out } = setup(); damage(out, 'DROP TABLE sria_finance_AuditEvents'); const f = names(verify(want, out)); assert.ok(f.includes('same set of tables')); });
    it('an extra table', () => { const { want, out } = setup(); damage(out, 'CREATE TABLE intruder (x TEXT)'); assert.ok(names(verify(want, out)).includes('same set of tables')); });
    it('a changed agent run state', () => { const { want, out } = setup(); damage(out, "UPDATE sria_finance_AgentRuns SET state='COMPLETED' WHERE ID='r7'"); const f = names(verify(want, out)); assert.ok(f.includes('agent run states unchanged')); assert.ok(f.includes('sria_finance_AgentRuns: content')); });
    it('a corrupted file', () => {
      const { want, out } = setup(); const buf = readFileSync(out);
      for (let i = 4096; i < Math.min(buf.length, 4096 * 3); i += 7) buf[i] = buf[i]! ^ 0xff;
      writeFileSync(out, buf);
      let failed = false; try { failed = names(verify(want, out)).length > 0; } catch { failed = true; } // a file too damaged to open also counts as a failed drill
      assert.ok(failed);
    });
  });

  describe('guards', () => {
    it('refuses to overwrite an existing backup', () => { const d = tmp(); const src = join(d, 's.sqlite'); makeDb(src); backup(src, join(d, 'b.sqlite')); assert.throws(() => backup(src, join(d, 'b.sqlite')), /never overwritten/); });
    it('refuses a restore target that is not empty', () => {
      const d = tmp(); const src = join(d, 's.sqlite'); makeDb(src); backup(src, join(d, 'b.sqlite'));
      mkdirSync(join(d, 'r')); writeFileSync(join(d, 'r', 'old'), 'x');
      assert.throws(() => restore(join(d, 'b.sqlite'), join(d, 'r')), /empty directory/);
    });
    it('a restore leaves no write-ahead or journal files behind', () => {
      const d = tmp(); const src = join(d, 's.sqlite'); makeDb(src); backup(src, join(d, 'b.sqlite')); const out = restore(join(d, 'b.sqlite'), join(d, 'r'));
      assert.ok(existsSync(out)); assert.ok(!existsSync(out + '-wal') && !existsSync(out + '-shm') && !existsSync(out + '-journal'));
    });
  });
});
