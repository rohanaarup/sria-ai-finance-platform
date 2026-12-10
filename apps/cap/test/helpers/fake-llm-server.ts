/**
 * STAND-IN, NOT A REAL MODEL (G2-16).
 *
 * A tiny node:http server that imitates the WIRE FORMATS of two providers so the live adapters and
 * everything above them can be tested without a provider account, a key or a network:
 *   - OpenAI chat-completions:  POST /v1/chat/completions  (json_schema response_format, tool_calls, refusal, usage)
 *   - Anthropic Messages:       POST /v1/messages          (tool_use, usage, stop_reason refusal)
 *
 * It does NOT think. It replays whatever the test queued, in order. Nothing it returns is a model
 * answer, so no test using it may claim that a real model ran or report accuracy/cost from it.
 *
 * Listens on 127.0.0.1 with an ephemeral port (so adapters can be tested in "loopback keyless" mode).
 * It records every request (headers + parsed body) so tests, and other slices, can audit exactly what
 * was sent. Use `headerPresent()` to assert on the Authorization / x-api-key header WITHOUT printing it.
 *
 * Usage:
 *   const srv = await FakeLLMServer.start();
 *   srv.enqueue(openaiText('{"ok":true}'));          // or anthropicToolUse(...), errorResponse(429, {retryAfter:'7'}) ...
 *   const p = new OpenAICompatibleProvider({ apiKey, endpoint: srv.openaiEndpoint, approved: true });
 *   ...
 *   assert.equal(headerPresent(srv.requests[0], 'authorization'), true);
 *   await srv.close();
 */
import { createServer } from 'node:http';
import type { Server, IncomingHttpHeaders } from 'node:http';

export interface CapturedRequest {
  method: string;
  url: string;
  /** lower-cased header names. May contain credentials: assert with headerPresent(), never print. */
  headers: IncomingHttpHeaders;
  /** parsed JSON body ({} when empty or not JSON) */
  body: any;
  rawBody: string;
}

/** One scripted reply. */
export interface FakeResponse {
  status?: number;
  headers?: Record<string, string>;
  /** object => JSON.stringify; string => sent as-is (use for non-JSON bodies) */
  body?: unknown;
  /** wait this long before answering (timeout tests); the wait is cancelled if the client disconnects */
  delayMs?: number;
  /** never answer (until the client disconnects or the server closes) */
  hang?: boolean;
}

export interface Usage { in?: number; out?: number }

export const headerPresent = (r: CapturedRequest | undefined, name: string): boolean => !!r && r.headers[name.toLowerCase()] !== undefined;
export const headerStartsWith = (r: CapturedRequest | undefined, name: string, prefix: string): boolean => {
  const v = r?.headers[name.toLowerCase()];
  return typeof v === 'string' && v.startsWith(prefix);
};

// ── OpenAI-shaped replies ──────────────────────────────────────────────────────────────────────
const oaUsage = (u: Usage | null | undefined) => (u === null ? {} : { usage: { prompt_tokens: u?.in ?? 11, completion_tokens: u?.out ?? 5, total_tokens: (u?.in ?? 11) + (u?.out ?? 5) } });

/** An OpenAI chat-completions answer with plain/JSON text. `usage: null` omits the usage block. */
export function openaiText(text: string, o: { model?: string; finish?: string; usage?: Usage | null } = {}): FakeResponse {
  return { body: { id: 'standin-1', object: 'chat.completion', model: o.model ?? 'standin-openai-model', choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: o.finish ?? 'stop' }], ...oaUsage(o.usage) } };
}
/** An OpenAI answer proposing tool calls. `arguments` may be an object (stringified like the real API) or a raw string (to script malformed JSON). */
export function openaiToolCalls(calls: Array<{ name: string; arguments: unknown }>, o: { model?: string; usage?: Usage | null; finish?: string } = {}): FakeResponse {
  return {
    body: {
      id: 'standin-2', object: 'chat.completion', model: o.model ?? 'standin-openai-model',
      choices: [{ index: 0, message: { role: 'assistant', content: null, tool_calls: calls.map((c, i) => ({ id: `call_${i}`, type: 'function', function: { name: c.name, arguments: typeof c.arguments === 'string' ? c.arguments : JSON.stringify(c.arguments) } })) }, finish_reason: o.finish ?? 'tool_calls' }],
      ...oaUsage(o.usage)
    }
  };
}
export function openaiRefusal(text = 'stand-in refusal text that must never reach a user-facing error'): FakeResponse {
  return { body: { id: 'standin-3', model: 'standin-openai-model', choices: [{ index: 0, message: { role: 'assistant', content: null, refusal: text }, finish_reason: 'stop' }], ...oaUsage(undefined) } };
}

// ── Anthropic-shaped replies ───────────────────────────────────────────────────────────────────
const anUsage = (u: Usage | null | undefined) => (u === null ? {} : { usage: { input_tokens: u?.in ?? 13, output_tokens: u?.out ?? 6 } });

export function anthropicText(text: string, o: { model?: string; stop?: string; usage?: Usage | null } = {}): FakeResponse {
  return { body: { id: 'msg_standin1', type: 'message', role: 'assistant', model: o.model ?? 'standin-anthropic-model', content: [{ type: 'text', text }], stop_reason: o.stop ?? 'end_turn', ...anUsage(o.usage) } };
}
/** An Anthropic answer containing tool_use blocks (the structured-output pseudo-tool and/or governed tools). */
export function anthropicToolUse(uses: Array<{ name: string; input: unknown }>, o: { model?: string; stop?: string; usage?: Usage | null; text?: string } = {}): FakeResponse {
  const content: unknown[] = [];
  if (o.text !== undefined) content.push({ type: 'text', text: o.text });
  uses.forEach((u, i) => content.push({ type: 'tool_use', id: `toolu_${i}`, name: u.name, input: u.input }));
  return { body: { id: 'msg_standin2', type: 'message', role: 'assistant', model: o.model ?? 'standin-anthropic-model', content, stop_reason: o.stop ?? 'tool_use', ...anUsage(o.usage) } };
}
export function anthropicRefusal(): FakeResponse {
  return { body: { id: 'msg_standin3', type: 'message', role: 'assistant', model: 'standin-anthropic-model', content: [{ type: 'text', text: 'stand-in refusal text that must never reach a user-facing error' }], stop_reason: 'refusal', ...anUsage(undefined) } };
}

/** An HTTP error reply (429, 500, 401, 529 ...). The body deliberately echoes text the adapter must never repeat. */
export function errorResponse(status: number, o: { retryAfter?: string; body?: unknown } = {}): FakeResponse {
  return { status, headers: o.retryAfter ? { 'retry-after': o.retryAfter } : undefined, body: o.body ?? { error: { message: 'stand-in error body echoing prompt text SECRET-ECHO' } } };
}

export class FakeLLMServer {
  readonly requests: CapturedRequest[] = [];
  private readonly queue: FakeResponse[] = [];
  private readonly timers = new Set<NodeJS.Timeout>();
  private readonly server: Server;
  readonly port: number;
  private constructor(server: Server, port: number) { this.server = server; this.port = port; }

  /** base URL (no path): use as the Anthropic adapter endpoint */
  get url(): string { return `http://127.0.0.1:${this.port}`; }
  /** OpenAI-compatible base URL: the adapter appends /chat/completions */
  get openaiEndpoint(): string { return `${this.url}/v1`; }
  get anthropicEndpoint(): string { return this.url; }

  static async start(): Promise<FakeLLMServer> {
    let self!: FakeLLMServer;
    const server = createServer((rq, rs) => self.handle(rq, rs));
    const port = await new Promise<number>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => resolve((server.address() as { port: number }).port));
    });
    self = new FakeLLMServer(server, port);
    return self;
  }

  /** Queue scripted replies; each request consumes one in order. An empty queue answers 500 (and is still recorded). */
  enqueue(...responses: FakeResponse[]): this { this.queue.push(...responses); return this; }
  /** Forget captured requests and any unused replies. */
  reset(): void { this.requests.length = 0; this.queue.length = 0; }
  /** the most recent captured request */
  get last(): CapturedRequest | undefined { return this.requests[this.requests.length - 1]; }

  async close(): Promise<void> {
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
    this.server.closeAllConnections?.();
    await new Promise<void>((r) => this.server.close(() => r()));
  }

  private handle(rq: import('node:http').IncomingMessage, rs: import('node:http').ServerResponse): void {
    let raw = '';
    rq.on('data', (c) => { raw += c; });
    rq.on('end', () => {
      let body: any = {};
      try { body = raw ? JSON.parse(raw) : {}; } catch { body = {}; }
      this.requests.push({ method: rq.method ?? '', url: rq.url ?? '', headers: rq.headers, body, rawBody: raw });
      const r = this.queue.shift() ?? { status: 500, body: { error: 'stand-in: no scripted response queued' } };
      const send = () => {
        if (rs.writableEnded || rs.destroyed) return;
        const payload = typeof r.body === 'string' ? r.body : JSON.stringify(r.body ?? {});
        rs.writeHead(r.status ?? 200, { 'content-type': 'application/json', ...(r.headers ?? {}) });
        rs.end(payload);
      };
      if (r.hang) return;
      if (r.delayMs) {
        const t = setTimeout(() => { this.timers.delete(t); send(); }, r.delayMs);
        this.timers.add(t);
        rq.socket.once('close', () => { clearTimeout(t); this.timers.delete(t); });
      } else send();
    });
  }
}
