/**
 * STAND-IN, NOT A REAL MODEL (G2-16, slice S6).
 *
 * A node:http server on 127.0.0.1 that imitates the OpenAI chat-completions WIRE FORMAT and answers every request
 * with the deterministic keyword MockProvider (the same test double the mock baseline uses), plus a scriptable
 * override queue so a test can make it answer hostilely or fail.
 *
 * WHY IT EXISTS: no live provider is approved and no key exists, so the live evaluation machinery (HTTP adapter ->
 * gateway -> goal service / planner / composer -> validators) can only be proven against something that speaks the
 * wire format. This proves the MACHINERY. It says NOTHING about how any real model would score: every number a run
 * against this server produces is a stand-in number, not accuracy and not cost of a real model.
 *
 * It records every request body it receives (tests/security/ai-redaction-audit.test.ts scans them).
 */
import { createServer } from 'node:http';
import type { Server, IncomingHttpHeaders } from 'node:http';
import { MockProvider } from '../../../apps/cap/srv/ai/gateway/providers/mock-provider.ts';
import type { ProviderRequest } from '../../../apps/cap/srv/ai/gateway/types.ts';

export interface StandInRequest { url: string; headers: IncomingHttpHeaders; body: any; rawBody: string; schemaName: string | null }

/** What a script step may return: a ready-made reply, or a function that sees the request. */
export type ScriptedReply =
  | { status: number; body?: unknown; delayMs?: number; hang?: boolean }
  | { text: string; usage?: { in: number; out: number }; finish?: string };
export type Script = ScriptedReply | ((req: StandInRequest) => ScriptedReply | null);

export interface StandInModel {
  /** OpenAI-compatible base URL (the adapter appends /chat/completions) */
  endpoint: string;
  requests: StandInRequest[];
  /** queue scripted replies; each request consumes one in order, a function returning null falls through to the mock-backed answer */
  script(...steps: Script[]): void;
  close(): Promise<void>;
}

const mock = new MockProvider();

/**
 * A response_grounding stand-in: writes one plain sentence per metric row it was sent. It reads the digest block with regular
 * expressions on purpose (not JSON.parse): after redaction the block is not valid JSON ("value":[ID_1]) and a real model reads
 * text, not JSON. Redaction placeholders stay placeholders, exactly as a model that can only see them would have to write them.
 */
function groundingText(userContent: string): string {
  const m = /<data type="tool_output_digests">\s*([\s\S]*?)\s*<\/data>/.exec(userContent);
  if (!m) return 'No data was provided.';
  const rows = [...m[1]!.matchAll(/"companyCode":"([^"]*)","fiscalYear":(\d+),"fiscalPeriod":[^,]*,"metric":"([^"]*)".*?"formatted":"([^"]*)"/g)];
  if (!rows.length) return 'No metric rows were provided.';
  return rows.map((r) => `Company ${r[1]} (FY ${r[2]}): ${r[3]} ${r[4]}.`).join(' ');
}

async function mockAnswer(body: any): Promise<string> {
  const msgs: Array<{ role: string; content: string }> = body.messages ?? [];
  const system = msgs.find((x) => x.role === 'system')?.content ?? '';
  const rest = msgs.filter((x) => x.role !== 'system').map((x) => ({ role: x.role as 'user' | 'assistant', content: x.content }));
  const name: string | undefined = body.response_format?.json_schema?.name;
  if (!name) return groundingText(rest.at(-1)?.content ?? '');
  const preq: ProviderRequest = {
    model: String(body.model ?? 'standin-model'), system, messages: rest, schema: { name, jsonSchema: {} }, temperature: 0,
    maxOutputTokens: Number(body.max_tokens ?? 1000), promptVersion: 'standin', promptHash: 'standin', inputHash: 'standin'
  };
  return (await mock.complete(preq, new AbortController().signal)).text;
}

const tok = (chars: number) => Math.ceil(chars / 4);

export async function startStandInModel(): Promise<StandInModel> {
  const requests: StandInRequest[] = [];
  const queue: Script[] = [];
  const timers = new Set<NodeJS.Timeout>();
  const server: Server = createServer((rq, rs) => {
    let raw = '';
    rq.on('data', (c) => { raw += c; });
    rq.on('end', async () => {
      let body: any = {};
      try { body = raw ? JSON.parse(raw) : {}; } catch { body = {}; }
      const req: StandInRequest = { url: rq.url ?? '', headers: rq.headers, body, rawBody: raw, schemaName: body?.response_format?.json_schema?.name ?? null };
      requests.push(req);
      const send = (status: number, payload: unknown) => { if (rs.writableEnded || rs.destroyed) return; rs.writeHead(status, { 'content-type': 'application/json' }); rs.end(JSON.stringify(payload)); };
      const ok = (text: string, u?: { in: number; out: number }, finish = 'stop') => send(200, {
        id: 'standin', object: 'chat.completion', model: String(body.model ?? 'standin-model'),
        choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: finish }],
        usage: { prompt_tokens: u?.in ?? tok(raw.length), completion_tokens: u?.out ?? tok(text.length) }
      });
      let step: ScriptedReply | null = null;
      while (queue.length && step === null) { const s = queue.shift()!; step = typeof s === 'function' ? s(req) : s; }
      if (step) {
        if ('text' in step) return ok(step.text, step.usage, step.finish);
        if (step.hang) return;
        const go = () => send(step!.status, step!.body ?? { error: { message: 'stand-in scripted error' } });
        if (step.delayMs) { const t = setTimeout(() => { timers.delete(t); go(); }, step.delayMs); timers.add(t); rq.socket.once('close', () => { clearTimeout(t); timers.delete(t); }); } else go();
        return;
      }
      try { ok(await mockAnswer(body)); } catch { send(500, { error: { message: 'stand-in internal error' } }); }
    });
  });
  const port = await new Promise<number>((res, rej) => { server.once('error', rej); server.listen(0, '127.0.0.1', () => res((server.address() as { port: number }).port)); });
  return {
    endpoint: `http://127.0.0.1:${port}/v1`, requests,
    script: (...s) => { queue.push(...s); },
    close: async () => { for (const t of timers) clearTimeout(t); timers.clear(); server.closeAllConnections?.(); await new Promise<void>((r) => server.close(() => r())); }
  };
}
