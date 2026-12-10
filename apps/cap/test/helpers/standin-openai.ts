/**
 * STAND-IN, NOT A REAL MODEL: a minimal node:http server that imitates the OpenAI chat-completions wire format on 127.0.0.1.
 * It replays scripted answers in order and records every request. Used by the G2-16 S1 tests only.
 * Nothing it returns is a model answer: no test may claim a real model ran because of it.
 */
import { createServer } from 'node:http';
import type { Server, IncomingHttpHeaders } from 'node:http';

export interface StandInRequest { url: string; headers: IncomingHttpHeaders; body: any }
export interface StandIn {
  endpoint: string;
  requests: StandInRequest[];
  /** queue answers: a string is returned as assistant text; { status } returns an HTTP error */
  enqueue(...answers: Array<string | { status: number }>): void;
  close(): Promise<void>;
}

export async function startStandIn(opts: { in?: number; out?: number } = {}): Promise<StandIn> {
  const requests: StandInRequest[] = [];
  const queue: Array<string | { status: number }> = [];
  const server: Server = createServer((rq, rs) => {
    let raw = '';
    rq.on('data', (c) => { raw += c; });
    rq.on('end', () => {
      let body: any = {};
      try { body = raw ? JSON.parse(raw) : {}; } catch { body = {}; }
      requests.push({ url: rq.url ?? '', headers: rq.headers, body });
      const a = queue.shift();
      if (a === undefined) { rs.writeHead(500, { 'content-type': 'application/json' }); rs.end('{"error":"stand-in: nothing queued"}'); return; }
      if (typeof a !== 'string') { rs.writeHead(a.status, { 'content-type': 'application/json' }); rs.end('{"error":{"message":"stand-in error body"}}'); return; }
      rs.writeHead(200, { 'content-type': 'application/json' });
      rs.end(JSON.stringify({
        id: 'standin', model: 'standin-model', choices: [{ index: 0, message: { role: 'assistant', content: a }, finish_reason: 'stop' }],
        usage: { prompt_tokens: opts.in ?? 12, completion_tokens: opts.out ?? 3 }
      }));
    });
  });
  const port = await new Promise<number>((res, rej) => { server.once('error', rej); server.listen(0, '127.0.0.1', () => res((server.address() as { port: number }).port)); });
  return {
    endpoint: `http://127.0.0.1:${port}/v1`, requests,
    enqueue: (...a) => { queue.push(...a); },
    close: async () => { server.closeAllConnections?.(); await new Promise<void>((r) => server.close(() => r())); }
  };
}

/** True when the header is present (never returns its value, so tests cannot print a credential). */
export const hasHeader = (r: StandInRequest | undefined, name: string): boolean => !!r && r.headers[name.toLowerCase()] !== undefined;
export const headerStartsWith = (r: StandInRequest | undefined, name: string, prefix: string): boolean => {
  const v = r?.headers[name.toLowerCase()];
  return typeof v === 'string' && v.startsWith(prefix);
};
