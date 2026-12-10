/**
 * Structured Agent Event Bus & Persistence (G2-05, ADR-009).
 *
 * Responsibilities:
 *  - Assigns strictly monotonic `seq` numbers per run (1, 2, 3...).
 *  - Redacts sensitive strings, credentials, and raw arguments before storing
 *    or publishing events. Chain-of-thought is never emitted.
 *  - Persists events to `sria.finance.AgentEvents` (when CAP DB is booted) and
 *    maintains an ordered in-memory ring/list for unit tests & live SSE fanout.
 *  - Supports visibility filtering (`user`, `details`, `admin`) and
 *    `Last-Event-ID` resume (`afterSeq`).
 */
import crypto from 'node:crypto';
import type {
  AgentEvent,
  AgentEventType,
  EventVisibility,
  RunBudgetUsage
} from '@sria/contracts';
import { AgentEventSchema, sanitizeRationale } from '@sria/contracts';
import { redact } from '../../ai/gateway/redaction.ts';
import { runDb } from '../runtime/db-helper.ts';

export interface EmitEventInput {
  runId: string;
  tenantId: string;
  type: AgentEventType;
  stepId?: string;
  status: string;
  summary: string;
  purpose?: string;
  /** G2-16: model-proposed one-sentence "why" for a step. Display only; sanitised here again; never used for decisions. */
  rationale?: string;
  tool?: {
    name: string;
    version?: string;
    argsRedacted?: Record<string, unknown>;
    durationMs?: number;
    attempt?: number;
  };
  outputDigest?: Record<string, unknown>;
  evidenceRefs?: string[];
  budget: RunBudgetUsage;
  visibility?: EventVisibility;
  allowedIdentifiers?: readonly string[];
}

export type RunEventListener = (event: AgentEvent) => void;

const SECRET_KEY_RE = /^(?:secret|token|password|passwd|pwd|api[_-]?key|credential|authorization|cookie)$/i;

const VISIBILITY_RANK: Record<EventVisibility, number> = {
  user: 1,
  details: 2,
  admin: 3
};

function sanitizeString(value: string, maxLen: number, allowedIdentifiers?: readonly string[]): string {
  const collapsed = value.replace(/\s+/g, ' ').trim();
  const redacted = redact(collapsed, { allowedIdentifiers }).text;
  if (redacted.length <= maxLen) return redacted;
  return `${redacted.slice(0, Math.max(0, maxLen - 3))}...`;
}

export function redactUnknown(
  value: unknown,
  allowedIdentifiers?: readonly string[],
  depth = 0
): unknown {
  if (depth > 4) return '[TRUNCATED]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return sanitizeString(value, 240, allowedIdentifiers);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) {
    return value.slice(0, 20).map((item) => redactUnknown(item, allowedIdentifiers, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SECRET_KEY_RE.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = redactUnknown(v, allowedIdentifiers, depth + 1);
      }
    }
    return out;
  }
  return String(value);
}

export class RunEventBus {
  private readonly _eventsByRun = new Map<string, AgentEvent[]>();
  private readonly _seqByRun = new Map<string, number>();
  private readonly _listeners = new Map<string, Set<RunEventListener>>();
  private _persistQueue: Promise<unknown> = Promise.resolve();

  private async nextSeq(runId: string): Promise<number> {
    let current = this._seqByRun.get(runId);
    if (current === undefined) {
      // Recover max seq from DB when resuming an existing run after restart.
      const dbMax = await runDb(async (db) => {
        const rows = await db.run(
          SELECT.from('sria.finance.AgentEvents')
            .columns('seq')
            .where({ run_ID: runId })
            .orderBy('seq desc')
            .limit(1)
        );
        return rows?.[0]?.seq ?? 0;
      });
      current = typeof dbMax === 'number' ? dbMax : 0;
    }
    const next = current + 1;
    this._seqByRun.set(runId, next);
    return next;
  }

  async emit(input: EmitEventInput): Promise<AgentEvent> {
    const runTask = async (): Promise<AgentEvent> => {
      const seq = await this.nextSeq(input.runId);
      const ts = new Date().toISOString();
      const allowed = input.allowedIdentifiers;

      const summary = sanitizeString(input.summary, 500, allowed);
      const purpose = input.purpose ? sanitizeString(input.purpose, 300, allowed) : undefined;
      const rationale = input.rationale ? sanitizeRationale(input.rationale, { allowedIdentifiers: allowed }) : '';

      const tool = input.tool
        ? {
            name: input.tool.name,
            version: input.tool.version ?? '1.0',
            argsRedacted: redactUnknown(input.tool.argsRedacted ?? {}, allowed) as Record<string, unknown>,
            ...(input.tool.durationMs !== undefined ? { durationMs: Math.max(0, Math.round(input.tool.durationMs)) } : {}),
            ...(input.tool.attempt !== undefined ? { attempt: Math.max(0, Math.round(input.tool.attempt)) } : {})
          }
        : undefined;

      const outputDigest = input.outputDigest
        ? (redactUnknown(input.outputDigest, allowed) as Record<string, unknown>)
        : undefined;

      const event: AgentEvent = AgentEventSchema.parse({
        runId: input.runId,
        seq,
        ts,
        type: input.type,
        ...(input.stepId ? { stepId: input.stepId } : {}),
        status: input.status,
        summary: summary || input.type,
        ...(purpose ? { purpose } : {}),
        ...(rationale ? { rationale } : {}),
        ...(tool ? { tool } : {}),
        ...(outputDigest ? { outputDigest } : {}),
        evidenceRefs: input.evidenceRefs ?? [],
        budget: input.budget,
        visibility: input.visibility ?? 'user'
      });

      const list = this._eventsByRun.get(input.runId) ?? [];
      list.push(event);
      this._eventsByRun.set(input.runId, list);

      await runDb(async (db) => {
        await db.run(
          INSERT.into('sria.finance.AgentEvents').entries({
            ID: crypto.randomUUID(),
            run_ID: input.runId,
            tenantId: input.tenantId,
            seq: event.seq,
            ts: event.ts,
            type: event.type,
            stepId: event.stepId ?? null,
            status: event.status,
            summary: event.summary,
            purpose: event.purpose ?? null,
            payloadJson: JSON.stringify({
              rationale: event.rationale,
              tool: event.tool,
              outputDigest: event.outputDigest,
              evidenceRefs: event.evidenceRefs,
              budget: event.budget
            }),
            visibility: event.visibility
          })
        );
      });

      const subs = this._listeners.get(input.runId);
      if (subs) {
        for (const fn of subs) {
          try {
            fn(event);
          } catch {
            // Listener failures never break the run loop.
          }
        }
      }

      return event;
    };

    const queued = this._persistQueue.then(runTask, runTask);
    this._persistQueue = queued.catch(() => undefined);
    return queued;
  }

  subscribe(runId: string, listener: RunEventListener): () => void {
    let set = this._listeners.get(runId);
    if (!set) {
      set = new Set();
      this._listeners.set(runId, set);
    }
    set.add(listener);
    return () => {
      const current = this._listeners.get(runId);
      if (!current) return;
      current.delete(listener);
      if (current.size === 0) {
        this._listeners.delete(runId);
      }
    };
  }

  async getEvents(
    runId: string,
    opts: { tenantId?: string; afterSeq?: number; maxVisibility?: EventVisibility } = {}
  ): Promise<AgentEvent[]> {
    const afterSeq = opts.afterSeq ?? 0;
    const maxRank = VISIBILITY_RANK[opts.maxVisibility ?? 'details'];

    const dbEvents = await runDb(async (db) => {
      const where: Record<string, unknown> = { run_ID: runId };
      if (opts.tenantId) {
        where.tenantId = opts.tenantId;
      }
      const rows = await db.run(
        SELECT.from('sria.finance.AgentEvents').where(where).orderBy('seq asc')
      );
      if (!Array.isArray(rows) || rows.length === 0) return [];
      return rows.map((row: any): AgentEvent => {
        let parsed: any = {};
        try {
          parsed = row.payloadJson ? JSON.parse(row.payloadJson) : {};
        } catch {
          parsed = {};
        }
        return AgentEventSchema.parse({
          runId,
          seq: Number(row.seq),
          ts: typeof row.ts === 'string' ? row.ts : new Date(row.ts).toISOString(),
          type: row.type,
          ...(row.stepId ? { stepId: row.stepId } : {}),
          status: row.status,
          summary: row.summary,
          ...(row.purpose ? { purpose: row.purpose } : {}),
          ...(typeof parsed.rationale === 'string' && parsed.rationale ? { rationale: parsed.rationale } : {}),
          ...(parsed.tool ? { tool: parsed.tool } : {}),
          ...(parsed.outputDigest ? { outputDigest: parsed.outputDigest } : {}),
          evidenceRefs: Array.isArray(parsed.evidenceRefs) ? parsed.evidenceRefs : [],
          budget: parsed.budget ?? {
            steps: 0,
            toolCalls: 0,
            replans: 0,
            modelCalls: 0,
            tokens: 0,
            elapsedMs: 0
          },
          visibility: row.visibility ?? 'user'
        });
      });
    });

    const source = dbEvents && dbEvents.length > 0 ? dbEvents : (this._eventsByRun.get(runId) ?? []);
    return source.filter((ev) => {
      if (ev.seq <= afterSeq) return false;
      const rank = VISIBILITY_RANK[ev.visibility ?? 'user'];
      return rank <= maxRank;
    });
  }

  clearRun(runId: string): void {
    this._eventsByRun.delete(runId);
    this._seqByRun.delete(runId);
    this._listeners.delete(runId);
  }

  reset(): void {
    this._eventsByRun.clear();
    this._seqByRun.clear();
    this._listeners.clear();
  }
}

let sharedEventBus: RunEventBus | undefined;

export function getRunEventBus(): RunEventBus {
  if (!sharedEventBus) {
    sharedEventBus = new RunEventBus();
  }
  return sharedEventBus;
}

export function resetRunEventBus(): void {
  sharedEventBus?.reset();
  sharedEventBus = undefined;
}
