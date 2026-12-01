/**
 * Server-Sent Events (SSE) Endpoint for Agent Runs (G2-05, ADR-009).
 *
 * Route: GET /api/agent/runs/:runId/events
 *
 * Security:
 *  - Authenticated via CAP's configured auth middleware (`cds.middlewares.context()`
 *    + `cds.middlewares.auth()`) and `AuthGuard.tenantContext` (fail-closed 401/403).
 *  - Strictly verifies `AgentRuns` ownership: matching `tenantId` AND `userId`.
 *  - Visibility filtered (`admin` gets `admin`, others get `details`).
 *
 * Resume & Ordering:
 *  - Supports `Last-Event-ID` header or `?lastEventId=<seq>` query parameter.
 *  - Replays missed persisted events with `seq > lastEventId`, then streams live
 *    events without gaps or duplicates.
 *  - Emits periodic SSE comments (`: keepalive`) to prevent proxy timeouts, and closes
 *    cleanly after flushing terminal events (`run.completed`, `run.failed`, `run.cancelled`).
 */
import cds from '@sap/cds';
import type { AgentEvent, EventVisibility, RunState } from '@sria/contracts';

interface ExpressRequest {
  headers: Record<string, string | string[] | undefined>;
  query?: Record<string, unknown>;
  params?: Record<string, string>;
  on(event: 'close', cb: () => void): void;
}

interface ExpressResponse {
  writableEnded?: boolean;
  status(code: number): ExpressResponse;
  json(body: unknown): void;
  setHeader(name: string, value: string): void;
  write(chunk: string): boolean;
  end(): void;
}
import { TERMINAL_RUN_STATES, VisibilityLevelEnum, type VisibilityLevel } from '@sria/contracts';
import { AuthGuard } from '../../lib/auth/auth-guard.ts';
import { runDb } from '../runtime/db-helper.ts';
import { clampVisibility, projectEventForVisibility, resolveMaxVisibility } from '../visibility.ts';
import { getRunEventBus, type RunEventBus } from './event-bus.ts';

export interface SseRouteOptions {
  eventBus?: RunEventBus;
  heartbeatMs?: number;
}

class HttpAuthError extends Error {
  readonly statusCode: number;
  constructor(statusCode: number, message: string) {
    super(message);
    this.statusCode = statusCode;
  }
}

function parseLastEventId(req: ExpressRequest): number {
  const headerVal = req.headers['last-event-id'];
  const raw =
    typeof headerVal === 'string'
      ? headerVal
      : Array.isArray(headerVal)
        ? headerVal[0]
        : typeof req.query?.lastEventId === 'string'
          ? req.query.lastEventId
          : '0';
  const parsed = Number.parseInt(raw || '0', 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

function writeSseEvent(res: ExpressResponse, event: AgentEvent): void {
  if (res.writableEnded) return;
  res.write(`id: ${event.seq}\n`);
  res.write(`event: ${event.type}\n`);
  res.write(`data: ${JSON.stringify(event)}\n\n`);
}

export function registerAgentSseRoute(app: any, opts: SseRouteOptions = {}): void {
  const eventBus = opts.eventBus ?? getRunEventBus();
  const heartbeatMs = opts.heartbeatMs ?? 15_000;
  let authChain: any[] | null = null;

  const getAuthChain = () => {
    if (!authChain) {
      authChain = [cds.middlewares.context(), cds.middlewares.auth()];
    }
    return authChain;
  };

  const runMiddlewares = (req: any, res: any, next: () => void) => {
    const chain = getAuthChain();
    let idx = 0;
    const step = (err?: unknown) => {
      if (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
        return;
      }
      const fn = chain[idx++];
      if (!fn) return next();
      fn(req, res, step);
    };
    step();
  };

  app.get('/api/agent/runs/:runId/events', runMiddlewares, async (req: ExpressRequest, res: ExpressResponse) => {
      // Authenticate via AuthGuard against CAP-populated req.user / cds.context.user
      const resolvedUser = (req as any).user ?? (cds.context as any)?.user;
      if (
        !resolvedUser ||
        resolvedUser.id === 'anonymous' ||
        (typeof resolvedUser.is === 'function' && resolvedUser.is('anonymous')) ||
        (cds.env.requires?.auth?.kind === 'mocked' && !req.headers.authorization)
      ) {
        res.status(401).json({ error: 'Authentication Required: Unauthenticated requests are rejected.' });
        return;
      }

      let verified: { organizationId: string; userId: string; roles: string[] };
      try {
        const capReqShim = {
          user: resolvedUser,
          tenant: (req as any).tenant ?? (cds.context as any)?.tenant,
          reject: (code: number, msg: string) => {
            throw new HttpAuthError(code, msg);
          },
          error: (code: number, msg: string) => {
            throw new HttpAuthError(code, msg);
          }
        };
        verified = AuthGuard.tenantContext(capReqShim, 'FinanceAnalyst');
      } catch (err) {
        const statusCode = err instanceof HttpAuthError ? err.statusCode : 401;
        res.status(statusCode).json({ error: (err as Error).message });
        return;
      }

      const runId = String(req.params?.runId ?? '').trim();
      if (!runId) {
        res.status(400).json({ error: 'Missing runId.' });
        return;
      }

      // Verify strict tenantId + userId scoping on the requested run.
      const runRow = await runDb(async (db) => {
        const rows = await db.run(
          SELECT.from('sria.finance.AgentRuns')
            .columns('ID', 'tenantId', 'userId', 'state')
            .where({ ID: runId, tenantId: verified.organizationId, userId: verified.userId })
            .limit(1)
        );
        return rows?.[0] ?? null;
      });

      if (!runRow) {
        res.status(404).json({ error: `Run '${runId}' not found.` });
        return;
      }

      const roleCeiling = resolveMaxVisibility(verified.roles);
      const rawRequested = typeof req.query?.visibility === 'string' ? req.query.visibility : undefined;
      const requestedVis = rawRequested && VisibilityLevelEnum.safeParse(rawRequested).success
        ? (rawRequested as VisibilityLevel)
        : undefined;
      const maxVisibility: EventVisibility = clampVisibility(requestedVis, roleCeiling);
      const lastSeq = parseLastEventId(req);

      res.status(200);
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      if (typeof (res as any).flushHeaders === 'function') {
        (res as any).flushHeaders();
      }

      let highestSentSeq = lastSeq;
      let closed = false;

      // Subscribe before querying replay so concurrent emissions aren't lost; deduplicate by seq.
      const buffer: AgentEvent[] = [];
      let replayDone = false;

      const sendIfNew = (ev: AgentEvent) => {
        if (closed || res.writableEnded) return;
        if (ev.seq <= highestSentSeq) return;
        highestSentSeq = ev.seq;
        const projected = projectEventForVisibility(ev, maxVisibility);
        if (!projected) return;
        writeSseEvent(res, projected);
        if (ev.type === 'run.completed' || ev.type === 'run.failed' || ev.type === 'run.cancelled') {
          cleanupAndEnd();
        }
      };

      const unsubscribe = eventBus.subscribe(runId, (ev) => {
        if (closed) return;
        if (!projectEventForVisibility(ev, maxVisibility)) return;
        if (!replayDone) {
          buffer.push(ev);
          return;
        }
        sendIfNew(ev);
      });

      const timer = setInterval(() => {
        if (closed || res.writableEnded) return;
        res.write(`: keepalive ${Date.now()}\n\n`);
      }, heartbeatMs);
      if (typeof timer.unref === 'function') timer.unref();

      const cleanupAndEnd = () => {
        if (closed) return;
        closed = true;
        clearInterval(timer);
        unsubscribe();
        if (!res.writableEnded) {
          res.end();
        }
      };

      req.on('close', cleanupAndEnd);

      try {
        const missed = await eventBus.getEvents(runId, {
          tenantId: verified.organizationId,
          afterSeq: lastSeq,
          maxVisibility
        });
        for (const ev of missed) {
          sendIfNew(ev);
        }
        replayDone = true;
        for (const ev of buffer.sort((a, b) => a.seq - b.seq)) {
          sendIfNew(ev);
        }
        buffer.length = 0;

        // If run was already in a terminal state before subscription and terminal events were flushed, end stream.
        const state = runRow.state as RunState;
        if (TERMINAL_RUN_STATES.has(state)) {
          cleanupAndEnd();
        }
      } catch {
        cleanupAndEnd();
      }
  });
}
