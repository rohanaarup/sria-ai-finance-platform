/**
 * CAP DB Transaction Helper for Agent Runtime (G2-05).
 *
 * Uses the active request transaction when `cds.context` is set, or opens a
 * short privileged transaction against `cds.db` when executing asynchronously
 * (background run loop / startup crash recovery). Serializes writes via a
 * lightweight promise queue so SQLite in-memory tests never collide on concurrent
 * writes.
 */
import cds from '@sap/cds';

let writeQueue: Promise<unknown> = Promise.resolve();

export async function runDb<T>(fn: (db: any) => Promise<T>): Promise<T | null> {
  const c = cds as any;
  if (!c.db) return null;
  if (c.context) {
    return fn(c.db);
  }
  const exec = async () => {
    return c.db.tx({ user: new c.User.Privileged() }, (tx: any) => fn(tx));
  };
  const next = writeQueue.then(exec, exec);
  writeQueue = next.catch(() => undefined);
  return next;
}

