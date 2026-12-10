/**
 * Live provider adapter hardening + native tool calling (G2-16, slice S2).
 *
 * IMPORTANT: every test here talks to a LOCAL STAND-IN (test/helpers/fake-llm-server.ts) that imitates the
 * providers' wire formats. It is NOT a real model and nothing here proves real-provider behaviour.
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { OpenAICompatibleProvider, AnthropicProvider, errorFromHttp, isLoopbackEndpoint } from '../srv/ai/gateway/providers/http-providers.ts';
import { buildToolSpecs, parseToolArguments, validateToolCalls, MAX_TOOL_CALLS } from '../srv/ai/gateway/providers/tool-calling.ts';
import { LLMGateway } from '../srv/ai/gateway/llm-gateway.ts';
import { UsageMeter } from '../srv/ai/gateway/usage-meter.ts';
import { LLMError } from '../srv/ai/gateway/types.ts';
import type { ProviderRequest, ProviderV2 } from '../srv/ai/gateway/types.ts';
import { FakeLLMServer, openaiText, openaiToolCalls, openaiRefusal, anthropicText, anthropicToolUse, anthropicRefusal, errorResponse, headerPresent, headerStartsWith } from './helpers/fake-llm-server.ts';

const KEY = 'sk-DISTINCTIVE-FAKE-KEY-9f3a71';
const GOOD = JSON.stringify({ answer: 'ok', n: 1 });
const jsonSchema = { type: 'object', properties: { answer: { type: 'string' }, n: { type: 'integer' } }, required: ['answer', 'n'], additionalProperties: false };
const preq = (over: Partial<ProviderRequest> = {}): ProviderRequest => ({
  model: 'some-model', system: 'SYS', messages: [{ role: 'user', content: 'hi' }], temperature: 0, maxOutputTokens: 100,
  promptVersion: '1', promptHash: 'h', inputHash: 'i', ...over
});
const structured = (over: Partial<ProviderRequest> = {}) => preq({ schema: { name: 'Shape', jsonSchema }, ...over });
const tools = buildToolSpecs([{ name: 'get_revenue', purpose: 'Revenue by period' }, { name: 'compare_periods', purpose: 'Compare two periods' }]);
const METER = { priceInPerMTok: 0, priceOutPerMTok: 0, maxTokensPerRun: 1e6, maxTokensPerTenantDay: 1e6 };
const sig = () => new AbortController().signal;

let srv: FakeLLMServer;
before(async () => { srv = await FakeLLMServer.start(); });
after(async () => { await srv.close(); });
beforeEach(() => srv.reset());

const oa = (o: { apiKey?: string; endpoint?: string } = {}) => new OpenAICompatibleProvider({ apiKey: o.apiKey ?? KEY, endpoint: o.endpoint ?? srv.openaiEndpoint, approved: true });
const an = (o: { apiKey?: string; endpoint?: string } = {}) => new AnthropicProvider({ apiKey: o.apiKey ?? KEY, endpoint: o.endpoint ?? srv.anthropicEndpoint, approved: true });

/** Run a call that must fail; return the error after asserting it leaks neither the key nor any stand-in body text. */
async function failure(p: Promise<unknown>): Promise<LLMError> {
  try { await p; } catch (e) {
    assert.ok(e instanceof LLMError, 'adapters throw typed errors only');
    const all = `${e.message} ${JSON.stringify(e)} ${e.stack ?? ''}`;
    assert.ok(!all.includes(KEY), 'the API key must never appear in an error');
    assert.ok(!/SECRET-ECHO|stand-in refusal text|stand-in error body/.test(all), 'provider body text must never appear in an error');
    return e;
  }
  throw new Error('expected the call to fail');
}

describe('stand-in notice', () => {
  it('these tests use a local stand-in, not a real model', () => { assert.match(srv.url, /^http:\/\/127\.0\.0\.1:\d+$/); });
});

describe('success paths and usage metering fields', () => {
  it('OpenAI-compatible: text + usage + model id, bearer auth, strict json_schema', async () => {
    srv.enqueue(openaiText(GOOD, { model: 'oa-x', usage: { in: 11, out: 5 } }));
    const r = await oa().complete(structured(), sig());
    assert.equal(r.text, GOOD); assert.deepEqual(r.usage, { inputTokens: 11, outputTokens: 5 }); assert.equal(r.modelId, 'oa-x');
    assert.equal(r.finishReason, 'stop'); assert.equal(r.usageEstimated, undefined); assert.equal(r.toolCalls, undefined);
    const q = srv.last!;
    assert.equal(q.url, '/v1/chat/completions'); assert.ok(headerStartsWith(q, 'authorization', 'Bearer '));
    assert.equal(q.body.response_format.json_schema.strict, true); assert.equal(q.body.tools, undefined);
  });
  it('Anthropic: structured output via forced tool, usage mapped, x-api-key sent', async () => {
    srv.enqueue(anthropicToolUse([{ name: 'Shape', input: { answer: 'ok', n: 1 } }], { usage: { in: 13, out: 6 }, model: 'an-x' }));
    const r = await an().complete(structured(), sig());
    assert.deepEqual(JSON.parse(r.text), { answer: 'ok', n: 1 }); assert.deepEqual(r.usage, { inputTokens: 13, outputTokens: 6 }); assert.equal(r.modelId, 'an-x');
    const q = srv.last!;
    assert.equal(q.url, '/v1/messages'); assert.ok(headerPresent(q, 'x-api-key')); assert.equal(q.headers['anthropic-version'], '2023-06-01');
    assert.deepEqual(q.body.tool_choice, { type: 'tool', name: 'Shape' });
  });
  it('missing usage is ESTIMATED from text length and flagged, never presented as exact', async () => {
    srv.enqueue(openaiText('abcd'.repeat(10), { usage: null }));
    const r = await oa().complete(preq(), sig());
    assert.equal(r.usageEstimated, true); assert.deepEqual(r.usage, { inputTokens: 2, outputTokens: 10 });
    srv.enqueue({ body: { model: 'x', choices: [{ message: { content: 'abcd' }, finish_reason: 'stop' }], usage: { prompt_tokens: 'many', completion_tokens: -3 } } });
    const r2 = await oa().complete(preq(), sig());
    assert.equal(r2.usageEstimated, true); assert.ok(r2.usage.inputTokens >= 0 && r2.usage.outputTokens >= 0);
    srv.enqueue(anthropicText('abcdefgh', { usage: null }));
    const r3 = await an().complete(preq(), sig());
    assert.equal(r3.usageEstimated, true); assert.equal(r3.usage.outputTokens, 2);
  });
  it('a non-string model id from the provider falls back to the requested model', async () => {
    srv.enqueue({ body: { model: { evil: true }, choices: [{ message: { content: 'x' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 } } });
    assert.equal((await oa().complete(preq(), sig())).modelId, 'some-model');
  });
});

describe('response bodies are never trusted', () => {
  it('malformed shapes become typed SERVER_ERRORs', async () => {
    const bad: unknown[] = [[], 'text', { choices: [] }, { choices: [null] }, { choices: [{}] }, { choices: [{ message: { content: 42 } }] }, { choices: [{ message: { content: null } }] }];
    for (const b of bad) {
      srv.enqueue({ body: b });
      assert.equal((await failure(oa().complete(preq(), sig()))).code, 'SERVER_ERROR');
    }
    const badA: unknown[] = [{}, { content: 'x' }, { content: [] }, { content: [{ type: 'text', text: 7 }] }];
    for (const b of badA) {
      srv.enqueue({ body: b });
      assert.equal((await failure(an().complete(preq(), sig()))).code, 'SERVER_ERROR');
    }
  });
  it('a 200 with a non-JSON body is a SERVER_ERROR, not a crash', async () => {
    srv.enqueue({ body: '<html>not json</html>' });
    assert.equal((await failure(oa().complete(preq(), sig()))).code, 'SERVER_ERROR');
  });
  it('a redirect is refused so the key can never follow it', async () => {
    srv.enqueue({ status: 302, headers: { location: 'http://127.0.0.1:1/steal' }, body: '' });
    assert.equal((await failure(oa().complete(preq(), sig()))).code, 'SERVER_ERROR');
    assert.equal(srv.requests.length, 1);
  });
});

describe('error mapping by status class (no body, no key)', () => {
  const table: Array<[number, string]> = [[400, 'BAD_REQUEST'], [401, 'AUTH'], [403, 'AUTH'], [404, 'BAD_REQUEST'], [408, 'TIMEOUT'], [413, 'BAD_REQUEST'], [422, 'BAD_REQUEST'], [429, 'RATE_LIMITED'], [500, 'SERVER_ERROR'], [502, 'SERVER_ERROR'], [503, 'SERVER_ERROR'], [504, 'TIMEOUT'], [529, 'SERVER_ERROR'], [409, 'BAD_REQUEST']];
  it('errorFromHttp classifies every status', () => { for (const [s, c] of table) assert.equal(errorFromHttp(s).code, c, `HTTP ${s}`); });
  it('Retry-After seconds and HTTP dates are honoured, capped at 60 s; junk is ignored', () => {
    assert.equal(errorFromHttp(429, '7').retryAfterMs, 7000);
    assert.equal(errorFromHttp(429, '9999').retryAfterMs, 60_000);
    assert.equal(errorFromHttp(429, '-4').retryAfterMs, undefined);
    assert.equal(errorFromHttp(429, 'soon').retryAfterMs, undefined);
    const d = errorFromHttp(503, new Date(Date.now() + 5000).toUTCString()).retryAfterMs!;
    assert.ok(d >= 3000 && d <= 5000);
  });
  for (const [status, code] of table) {
    it(`both adapters over HTTP: ${status} => ${code}`, async () => {
      for (const make of [oa, an]) {
        srv.enqueue(errorResponse(status, { retryAfter: status === 429 ? '7' : undefined }));
        const e = await failure(make().complete(preq(), sig()));
        assert.equal(e.code, code);
        if (status === 429) assert.equal(e.retryAfterMs, 7000);
      }
    });
  }
  it('network failure (nothing listening) => SERVER_ERROR with a generic message', async () => {
    const dead = await FakeLLMServer.start(); const ep = dead.openaiEndpoint; await dead.close();
    const e = await failure(oa({ endpoint: ep }).complete(preq(), sig()));
    assert.equal(e.code, 'SERVER_ERROR'); assert.match(e.message, /Could not reach/);
  });
});

describe('refusals and truncation', () => {
  it('OpenAI message.refusal and finish_reason content_filter => REFUSED without the refusal text', async () => {
    srv.enqueue(openaiRefusal());
    assert.equal((await failure(oa().complete(structured(), sig()))).code, 'REFUSED');
    srv.enqueue(openaiText('partial', { finish: 'content_filter' }));
    assert.equal((await failure(oa().complete(preq(), sig()))).code, 'REFUSED');
  });
  it('Anthropic stop_reason refusal => REFUSED', async () => {
    srv.enqueue(anthropicRefusal());
    assert.equal((await failure(an().complete(structured(), sig()))).code, 'REFUSED');
  });
  it('structured output cut off by the token limit is refused as truncated (usage kept), never returned as success', async () => {
    srv.enqueue(openaiText('{"answer":"o', { finish: 'length', usage: { in: 20, out: 100 } }));
    const e = await failure(oa().complete(structured(), sig()));
    assert.equal(e.code, 'MALFORMED'); assert.equal(e.truncated, true); assert.deepEqual(e.usage, { inputTokens: 20, outputTokens: 100, estimated: false });
    srv.enqueue(anthropicToolUse([{ name: 'Shape', input: { answer: 'o' } }], { stop: 'max_tokens' }));
    const e2 = await failure(an().complete(structured(), sig()));
    assert.equal(e2.code, 'MALFORMED'); assert.equal(e2.truncated, true);
  });
  it('free text cut off by the limit is returned with finishReason length (caller decides)', async () => {
    srv.enqueue(openaiText('long answer...', { finish: 'length' }));
    assert.equal((await oa().complete(preq(), sig())).finishReason, 'length');
    srv.enqueue(anthropicText('long answer...', { stop: 'max_tokens' }));
    assert.equal((await an().complete(preq(), sig())).finishReason, 'length');
  });
  it('through the gateway REFUSED is surfaced as REFUSED and is not retried', async () => {
    srv.enqueue(openaiRefusal(), openaiText(GOOD));
    const gw = new LLMGateway({ provider: oa(), meter: new UsageMeter(METER), models: { fallback: 'm' }, sleep: async () => {} });
    await assert.rejects(gw.complete({
      task: 'goal_understanding', system: 'S', promptId: 'p', promptVersion: '1', promptHash: 'h', messages: [{ role: 'user', content: 'hello' }],
      schema: { name: 'Shape', jsonSchema, zod: z.object({ answer: z.string(), n: z.number() }) }, context: { tenant: 'T', userId: 'u' }
    }), (e: any) => e.code === 'REFUSED');
    assert.equal(srv.requests.length, 1);
  });
});

describe('timeouts and cancellation use the gateway AbortSignal', () => {
  const gwReq = (signalless = true) => ({
    task: 'goal_understanding' as const, system: 'S', promptId: 'p', promptVersion: '1', promptHash: 'h', messages: [{ role: 'user' as const, content: 'hello' }], context: { tenant: 'T', userId: 'u' }, ...(signalless ? {} : {})
  });
  it('the adapter reports ABORTED when its signal fires mid-request, and when it is already aborted', async () => {
    srv.enqueue({ hang: true });
    const ctl = new AbortController(); setTimeout(() => ctl.abort(), 50);
    assert.equal((await failure(oa().complete(preq(), ctl.signal))).code, 'ABORTED');
    const done = new AbortController(); done.abort();
    assert.equal((await failure(an().complete(preq(), done.signal))).code, 'ABORTED');
  });
  it('gateway timer abort mid-request => TIMEOUT (and not retried)', async () => {
    srv.enqueue({ hang: true }, openaiText('late'));
    const gw = new LLMGateway({ provider: oa(), meter: new UsageMeter(METER), models: { fallback: 'm' }, timeoutMs: 80, sleep: async () => {} });
    await assert.rejects(gw.complete(gwReq()), (e: any) => e.code === 'TIMEOUT');
    assert.equal(srv.requests.length, 1);
  });
  it('caller cancel mid-request => ABORTED through the gateway', async () => {
    srv.enqueue({ hang: true });
    const gw = new LLMGateway({ provider: an(), meter: new UsageMeter(METER), models: { fallback: 'm' }, timeoutMs: 5000, sleep: async () => {} });
    const ctl = new AbortController(); setTimeout(() => ctl.abort(), 50);
    await assert.rejects(gw.complete(gwReq(), { signal: ctl.signal }), (e: any) => e.code === 'ABORTED');
  });
  it('a slow-but-in-time answer succeeds', async () => {
    srv.enqueue({ ...openaiText('fine'), delayMs: 30 });
    assert.equal((await oa().complete(preq(), sig())).text, 'fine');
  });
});

describe('keyless loopback mode and approval', () => {
  it('loopback detection', () => {
    for (const u of ['http://127.0.0.1:11434/v1', 'http://localhost:11434/v1', 'http://[::1]:8080/v1', 'http://127.1.2.3/v1']) assert.equal(isLoopbackEndpoint(u), true, u);
    for (const u of ['https://api.openai.com/v1', 'http://10.0.0.5/v1', 'http://127.0.0.1.evil.example/v1', 'not a url', undefined]) assert.equal(isLoopbackEndpoint(u as any), false, String(u));
  });
  it('keyless + loopback + approved: works and sends NO Authorization / x-api-key header', async () => {
    srv.enqueue(openaiText('local'), anthropicText('local'));
    await oa({ apiKey: '' }).complete(preq(), sig());
    assert.equal(headerPresent(srv.requests[0], 'authorization'), false);
    await an({ apiKey: '' }).complete(preq(), sig());
    assert.equal(headerPresent(srv.requests[1], 'x-api-key'), false);
    assert.equal(srv.requests[1]!.headers['anthropic-version'], '2023-06-01');
  });
  it('with a key the header IS sent (so the previous test is meaningful)', async () => {
    srv.enqueue(openaiText('k'), anthropicText('k'));
    await oa().complete(preq(), sig()); await an().complete(preq(), sig());
    assert.equal(headerPresent(srv.requests[0], 'authorization'), true); assert.equal(headerPresent(srv.requests[1], 'x-api-key'), true);
  });
  it('keyless + non-loopback is refused (AUTH), including whitespace-only keys and the default Anthropic host', () => {
    assert.throws(() => new OpenAICompatibleProvider({ apiKey: '', endpoint: 'https://api.example.com/v1', approved: true }), (e: any) => e.code === 'AUTH');
    assert.throws(() => new OpenAICompatibleProvider({ apiKey: '   ', endpoint: 'http://10.1.1.1/v1', approved: true }), (e: any) => e.code === 'AUTH');
    assert.throws(() => new AnthropicProvider({ apiKey: '', approved: true }), (e: any) => e.code === 'AUTH');
  });
  it('approval is still required even for loopback keyless', () => {
    assert.throws(() => new OpenAICompatibleProvider({ apiKey: '', endpoint: srv.openaiEndpoint, approved: false }), (e: any) => e.code === 'NOT_APPROVED');
    assert.throws(() => new AnthropicProvider({ apiKey: '', endpoint: srv.anthropicEndpoint, approved: false }), (e: any) => e.code === 'NOT_APPROVED');
  });
  it('the OpenAI-compatible adapter still needs an endpoint', () => {
    assert.throws(() => new OpenAICompatibleProvider({ apiKey: KEY, approved: true }), (e: any) => e.code === 'BAD_REQUEST');
  });
  it('the key never appears in thrown construction errors', () => {
    for (const f of [() => new OpenAICompatibleProvider({ apiKey: KEY, endpoint: 'x', approved: false }), () => new AnthropicProvider({ apiKey: KEY, approved: false })]) {
      try { f(); assert.fail('should throw'); } catch (e: any) { assert.ok(!String(e.message).includes(KEY)); }
    }
  });
});

describe('native tool calling: request wire format', () => {
  it('OpenAI: tools as function specs, tool_choice auto by default, required on request', async () => {
    srv.enqueue(openaiText('x'), openaiText('x'));
    await oa().complete(preq({ tools }), sig());
    const b = srv.requests[0]!.body;
    assert.deepEqual(b.tools[0], { type: 'function', function: { name: 'get_revenue', description: 'Revenue by period', parameters: tools[0]!.jsonSchema } });
    assert.equal(b.tool_choice, 'auto');
    await oa().complete(preq({ tools, toolChoice: 'required' }), sig());
    assert.equal(srv.requests[1]!.body.tool_choice, 'required');
  });
  it('Anthropic: tools as input_schema specs, no single forced tool', async () => {
    srv.enqueue(anthropicText('x'), anthropicText('x'));
    await an().complete(preq({ tools }), sig());
    const b = srv.requests[0]!.body;
    assert.equal(b.tools.length, 2); assert.equal(b.tools[0].name, 'get_revenue'); assert.ok(b.tools[0].input_schema);
    assert.deepEqual(b.tool_choice, { type: 'auto' });
    await an().complete(preq({ tools, toolChoice: 'required' }), sig());
    assert.deepEqual(srv.requests[1]!.body.tool_choice, { type: 'any' });
  });
  it('Anthropic with schema + tools: schema tool is one more option, not forced', async () => {
    srv.enqueue(anthropicToolUse([{ name: 'Shape', input: { answer: 'a', n: 2 } }, { name: 'get_revenue', input: { year: 2024 } }]));
    const r = await an().complete(structured({ tools }), sig());
    const b = srv.last!.body;
    assert.equal(b.tools.length, 3); assert.deepEqual(b.tool_choice, { type: 'auto' });
    assert.deepEqual(JSON.parse(r.text), { answer: 'a', n: 2 }); assert.deepEqual(r.toolCalls, [{ name: 'get_revenue', arguments: { year: 2024 } }]);
  });
  it('an invalid tool list fails before any HTTP request', async () => {
    const bad = [{ name: 'has space', description: 'd', jsonSchema: {} }];
    assert.equal((await failure(oa().complete(preq({ tools: bad }), sig()))).code, 'BAD_REQUEST');
    assert.equal(srv.requests.length, 0);
  });
});

describe('native tool calling: parsing proposals (never executed)', () => {
  it('OpenAI: parses JSON-string arguments; empty content is fine when tools were called', async () => {
    srv.enqueue(openaiToolCalls([{ name: 'get_revenue', arguments: { year: 2024 } }, { name: 'compare_periods', arguments: { a: 1 } }], { usage: { in: 9, out: 4 } }));
    const r = await oa().complete(preq({ tools }), sig());
    assert.deepEqual(r.toolCalls, [{ name: 'get_revenue', arguments: { year: 2024 } }, { name: 'compare_periods', arguments: { a: 1 } }]);
    assert.equal(r.text, ''); assert.equal(r.finishReason, 'stop'); assert.deepEqual(r.usage, { inputTokens: 9, outputTokens: 4 });
  });
  it('Anthropic: parses tool_use inputs', async () => {
    srv.enqueue(anthropicToolUse([{ name: 'get_revenue', input: { year: 2023 } }], { text: 'checking' }));
    const r = await an().complete(preq({ tools }), sig());
    assert.deepEqual(r.toolCalls, [{ name: 'get_revenue', arguments: { year: 2023 } }]); assert.equal(r.text, 'checking');
  });
  it('malformed argument JSON => MALFORMED (not a crash), both adapters', async () => {
    srv.enqueue(openaiToolCalls([{ name: 'get_revenue', arguments: '{"year": ' }]));
    assert.equal((await failure(oa().complete(preq({ tools }), sig()))).code, 'MALFORMED');
    srv.enqueue(openaiToolCalls([{ name: 'get_revenue', arguments: '[1,2]' }]));
    assert.equal((await failure(oa().complete(preq({ tools }), sig()))).code, 'MALFORMED');
    srv.enqueue(anthropicToolUse([{ name: 'get_revenue', input: 'not an object' }]));
    assert.equal((await failure(an().complete(preq({ tools }), sig()))).code, 'MALFORMED');
  });
  it('more than 20 calls is refused (MALFORMED); exactly 20 is accepted', async () => {
    const mk = (n: number) => Array.from({ length: n }, () => ({ name: 'get_revenue', arguments: { y: 1 } }));
    srv.enqueue(openaiToolCalls(mk(21)));
    assert.equal((await failure(oa().complete(preq({ tools }), sig()))).code, 'MALFORMED');
    srv.enqueue(anthropicToolUse(mk(21).map((c) => ({ name: c.name, input: c.arguments }))));
    assert.equal((await failure(an().complete(preq({ tools }), sig()))).code, 'MALFORMED');
    srv.enqueue(openaiToolCalls(mk(MAX_TOOL_CALLS)));
    assert.equal((await oa().complete(preq({ tools }), sig())).toolCalls!.length, 20);
  });
  it('a tool that was not offered is MALFORMED; the name is not echoed', async () => {
    srv.enqueue(openaiToolCalls([{ name: 'drop_everything', arguments: {} }]));
    const e = await failure(oa().complete(preq({ tools }), sig()));
    assert.equal(e.code, 'MALFORMED'); assert.ok(!e.message.includes('drop_everything'));
  });
  it('tool calls cut off by the token limit are refused as truncated', async () => {
    srv.enqueue(openaiToolCalls([{ name: 'get_revenue', arguments: { a: 1 } }], { finish: 'length' }));
    assert.equal((await failure(oa().complete(preq({ tools }), sig()))).truncated, true);
  });
  it('tool_calls are ignored when no tools were offered (nothing proposes tools unasked)', async () => {
    srv.enqueue({ body: { model: 'x', choices: [{ message: { content: 'hello', tool_calls: [{ type: 'function', function: { name: 'x', arguments: '{}' } }] }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 } } });
    assert.equal((await oa().complete(preq(), sig())).toolCalls, undefined);
  });
});

describe('tool-calling helpers (pure)', () => {
  it('buildToolSpecs uses only name + purpose and gives a permissive schema by default', () => {
    const [s] = buildToolSpecs([{ name: 'a_b-1', purpose: 'x'.repeat(5000) }]);
    assert.equal(s!.description.length, 1024); assert.equal((s!.jsonSchema as any).type, 'object');
    assert.deepEqual(Object.keys(s!).sort(), ['description', 'jsonSchema', 'name']);
  });
  it('buildToolSpecs rejects invalid or duplicate names', () => {
    assert.throws(() => buildToolSpecs([{ name: 'bad.name', purpose: 'p' }]), (e: any) => e.code === 'BAD_REQUEST');
    assert.throws(() => buildToolSpecs([{ name: 'a', purpose: 'p' }, { name: 'a', purpose: 'p' }]), (e: any) => e.code === 'BAD_REQUEST');
  });
  it('parseToolArguments: strings, objects, empties, junk; prototype keys dropped', () => {
    assert.deepEqual(parseToolArguments('{"a":1}'), { a: 1 });
    assert.deepEqual(parseToolArguments(''), {}); assert.deepEqual(parseToolArguments(undefined), {});
    for (const bad of ['{', '[1]', '"s"', 5, [1]]) assert.throws(() => parseToolArguments(bad), (e: any) => e.code === 'MALFORMED');
    const p = parseToolArguments('{"__proto__":{"x":1},"ok":{"constructor":2,"y":3}}');
    assert.equal(Object.prototype.hasOwnProperty.call(p, '__proto__'), false); assert.deepEqual(p['ok'], { y: 3 });
    assert.throws(() => parseToolArguments('"' + 'x'.repeat(70_000) + '"'), (e: any) => e.code === 'MALFORMED');
  });
  it('validateToolCalls enforces count and offered names', () => {
    assert.throws(() => validateToolCalls(Array.from({ length: 21 }, () => ({ name: 'a', arguments: {} }))), (e: any) => e.code === 'MALFORMED');
    assert.throws(() => validateToolCalls([{ name: 'z', arguments: {} }], tools), (e: any) => e.code === 'MALFORMED');
    assert.equal(validateToolCalls([{ name: 'get_revenue', arguments: {} }], tools).length, 1);
  });
});

describe('stand-in server: request capture for other slices', () => {
  it('captures url, headers and parsed body; an empty queue answers 500', async () => {
    const e = await failure(oa().complete(preq({ messages: [{ role: 'user', content: 'audit me' }] }), sig()));
    assert.equal(e.code, 'SERVER_ERROR');
    assert.equal(srv.requests[0]!.body.messages[1].content, 'audit me');
    assert.ok(srv.requests[0]!.rawBody.includes('audit me'));
  });
  it('is usable through a ProviderV2 reference (mode live, name set)', () => {
    const p: ProviderV2 = oa(); assert.equal(p.mode, 'live'); assert.equal(p.name, 'openai-compatible');
  });
});
