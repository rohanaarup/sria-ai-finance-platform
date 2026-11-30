/**
 * Step Idempotency Key Computation & Recorded Result Lookup (G2-05).
 *
 * Prevents duplicate tool execution across retries, replans, and process restarts.
 * Key = sha256(runId + stepId + tool + canonical(args)).
 * For pure read-only tools, also indexes by (runId, tool, canonical(args)) so a
 * replan that re-emits an already-completed read step returns the cached digest
 * without calling the provider again.
 */
import { createHash } from 'node:crypto';
import { runDb } from './db-helper.ts';

export function canonicalizeValue(val: unknown): unknown {
  if (val === null || val === undefined || typeof val !== 'object') return val;
  if (Array.isArray(val)) return val.map(canonicalizeValue);
  const obj = val as Record<string, unknown>;
  const sorted: Record<string, unknown> = {};
  for (const k of Object.keys(obj).sort()) {
    if (obj[k] !== undefined) sorted[k] = canonicalizeValue(obj[k]);
  }
  return sorted;
}

export function canonicalJson(val: unknown): string {
  return JSON.stringify(canonicalizeValue(val));
}

export function computeIdempotencyKey(
  runId: string,
  stepId: string,
  tool: string,
  args: Record<string, unknown>
): string {
  const payload = canonicalJson({ runId, stepId, tool, args });
  return createHash('sha256').update(payload).digest('hex');
}

export function computePureCallKey(
  runId: string,
  tool: string,
  args: Record<string, unknown>
): string {
  const payload = canonicalJson({ runId, tool, args });
  return createHash('sha256').update(payload).digest('hex');
}

export interface RecordedStepResult {
  idempotencyKey: string;
  tool: string;
  result: unknown;
  durationMs: number;
}

export class IdempotencyStore {
  private readonly byKey = new Map<string, RecordedStepResult>();
  private readonly byPureCall = new Map<string, RecordedStepResult>();

  record(
    runId: string,
    stepId: string,
    tool: string,
    args: Record<string, unknown>,
    result: unknown,
    durationMs: number,
    isPure: boolean
  ): string {
    const key = computeIdempotencyKey(runId, stepId, tool, args);
    const entry: RecordedStepResult = { idempotencyKey: key, tool, result, durationMs };
    this.byKey.set(key, entry);
    if (isPure) {
      this.byPureCall.set(computePureCallKey(runId, tool, args), entry);
    }
    return key;
  }

  async lookup(
    runId: string,
    stepId: string,
    tool: string,
    args: Record<string, unknown>,
    isPure: boolean
  ): Promise<RecordedStepResult | null> {
    const key = computeIdempotencyKey(runId, stepId, tool, args);
    const hit = this.byKey.get(key);
    if (hit) return hit;

    const pureKey = isPure ? computePureCallKey(runId, tool, args) : null;
    if (pureKey) {
      const pureHit = this.byPureCall.get(pureKey);
      if (pureHit) return pureHit;
    }

    // Fall back to persisted AgentSteps (survives cold restarts)
    const row = await runDb(async (db) => {
      const exact = await db.run(
        SELECT.one.from('sria.finance.AgentSteps').where({
          run_ID: runId,
          idempotencyKey: key,
          status: 'COMPLETED'
        })
      );
      if (exact) return exact;
      if (isPure) {
        const canonicalArgs = canonicalJson(args);
        const candidates = await db.run(
          SELECT.from('sria.finance.AgentSteps').where({
            run_ID: runId,
            tool,
            status: 'COMPLETED'
          })
        );
        return (candidates || []).find((c: any) => canonicalJson(JSON.parse(c.argsJson || '{}')) === canonicalArgs) ?? null;
      }
      return null;
    });

    if (row && row.outputDigestJson) {
      const parsed = JSON.parse(row.outputDigestJson);
      const entry: RecordedStepResult = {
        idempotencyKey: row.idempotencyKey,
        tool: row.tool,
        result: parsed,
        durationMs: Number(row.durationMs ?? 0)
      };
      this.byKey.set(key, entry);
      if (pureKey) this.byPureCall.set(pureKey, entry);
      return entry;
    }

    return null;
  }
}

