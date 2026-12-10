/**
 * G2-16 slice S4: gateway behaviour. STAND-INS ONLY: every provider here is a scripted test double (or the local
 * FakeLLMServer); no real model, key or network is involved, so nothing below says anything about a real model.
 *
 * Covers: one repair by default (configurable 0..2) and a repair is never silent; request/response HASHES on every
 * usage record (never text, never a key); REFUSED is its own class and never retried; tools are passed through and
 * tool calls returned without a JSON-repair loop; USD cost caps stop a run part-way (before every call, repairs
 * included, looking ahead at the worst-case cost); truncated calls are still metered.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { LLMGateway, sha256 } from '../srv/ai/gateway/llm-gateway.ts';
import { UsageMeter, BudgetCapError } from '../srv/ai/gateway/usage-meter.ts';
import { LLMError } from '../srv/ai/gateway/types.ts';
import type { LLMRequest, ProviderV2, ProviderRequest, ProviderResponse, UsageRecord } from '../srv/ai/gateway/types.ts';
import { OpenAICompatibleProvider } from '../srv/ai/gateway/providers/http-providers.ts';
import { FakeLLMServer, openaiText, openaiToolCalls } from './helpers/fake-llm-server.ts';

const Shape = z.object({ answer: z.string() }).strict();
type Shape = z.infer<typeof Shape>;
const schema = { name: 'Shape', jsonSchema: { type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'], additionalProperties: false }, zod: Shape };
const good = JSON.stringify({ answer: 'ok' });

const baseMeter = { priceInPerMTok: 3, priceOutPerMTok: 15, maxTokensPerRun: 100_000, maxTokensPerTenantDay: 1_000_000 };
const req = (over: Partial<LLMRequest<Shape>> = {}): LLMRequest<Shape> => ({
  task: 'goal_understanding', system: 'SYSTEM: SECRET-SYSTEM-TEXT', promptId: 'test', promptVersion: '1.0.0', promptHash: 'h'.repeat(64),
  messages: [{ role: 'user', content: 'PRIVATE-USER-TEXT hello' }], schema, context: { tenant: 'T', userId: 'u', runId: 'run1' }, ...over
});

type Step = string | LLMError | Partial<ProviderResponse>;
function scripted(...steps: Step[]) {
  let i = 0; const seen: ProviderRequest[] = [];
  const p: ProviderV2 & { seen: ProviderRequest[]; calls: () => number } = {
    name: 'scripted', mode: 'mock', seen, calls: () => i, isAvailable: async () => true,
    async complete(r) {
      seen.push(r); const step = steps[Math.min(i++, steps.length - 1)]!;
      if (step instanceof LLMError) throw step;
      if (typeof step === 'string') return { text: step, usage: { inputTokens: 100, outputTokens: 20 }, modelId: r.model, finishReason: 'stop' };
      return { text: '', usage: { inputTokens: 100, outputTokens: 20 }, modelId: r.model, finishReason: 'stop', ...step };
    }
  };
  return p;
}
const mk = (provider: ProviderV2, meterOver: Partial<ConstructorParameters<typeof UsageMeter>[0]> = {}, gwOver: Partial<ConstructorParameters<typeof LLMGateway>[0]> = {}) => {
  const sunk: UsageRecord[] = [];
  const meter = new UsageMeter({ ...baseMeter, ...meterOver, sink: (r) => { sunk.push(r); } });
  const gw = new LLMGateway({ provider, meter, models: { fallback: 'test-model' }, sleep: async () => {}, random: () => 0, ...gwOver });
  return { gw, meter, sunk };
};
const HEX64 = /^[a-f0-9]{64}$/;

describe('G2-16 gateway: structured output = at most ONE repair by default, never silent', () => {
  it('default: one repair, then a typed MALFORMED with a clear message; the repair is counted in the usage record', async () => {
    const p = scripted('nope', 'still nope', good);
    const { gw, meter, sunk } = mk(p);
    await assert.rejects(gw.complete(req()), (e: any) => e instanceof LLMError && e.code === 'MALFORMED' && /could not be read in the required format/.test(e.message));
    assert.equal(p.calls(), 2);
    assert.equal(meter.records[0]!.repairs, 1); assert.equal(meter.records[0]!.attempts, 2); assert.equal(meter.records[0]!.outcome, 'MALFORMED');
    assert.equal(sunk.length, 1, 'the failed request is metered and sunk too');
  });
  it('a repaired answer succeeds and says so (repairs=1)', async () => {
    const { gw, meter } = mk(scripted('nope', good));
    const r = await gw.complete(req());
    assert.deepEqual(r.data, { answer: 'ok' }); assert.equal(r.usage.repairs, 1); assert.equal(meter.records[0]!.repairs, 1);
  });
  it('maxRepairs 0 means no repair call at all; maxRepairs 2 allows two', async () => {
    const p0 = scripted('nope', good);
    await assert.rejects(mk(p0, {}, { maxRepairs: 0 }).gw.complete(req()), (e: any) => e.code === 'MALFORMED');
    assert.equal(p0.calls(), 1);
    const p2 = scripted('x', 'y', good);
    const r = await mk(p2, {}, { maxRepairs: 2 }).gw.complete(req());
    assert.equal(r.usage.repairs, 2); assert.equal(p2.calls(), 3);
  });
});

describe('G2-16 gateway: usage records carry hashes, never text or keys', () => {
  it('every record has requestHash and responseHash (sha256 hex) and no prompt, answer or system text', async () => {
    const { gw, meter, sunk } = mk(scripted(good));
    const r = await gw.complete(req());
    for (const u of [r.usage, meter.records[0]!, sunk[0]!]) {
      assert.match(u.requestHash!, HEX64); assert.match(u.responseHash!, HEX64);
      const dump = JSON.stringify(u);
      assert.ok(!dump.includes('PRIVATE-USER-TEXT') && !dump.includes('SECRET-SYSTEM-TEXT') && !dump.includes('"ok"'), 'no text in the usage record');
    }
    assert.equal(r.usage.responseHash, sha256(good), 'the response hash is the sha256 of the answer text');
  });
  it('error outcomes are hashed too, and different requests give different request hashes', async () => {
    const { gw, meter } = mk(scripted(new LLMError('AUTH', 'bad credentials')));
    await assert.rejects(gw.complete(req()), (e: any) => e.code === 'AUTH');
    assert.match(meter.records[0]!.requestHash!, HEX64); assert.match(meter.records[0]!.responseHash!, HEX64); assert.equal(meter.records[0]!.outcome, 'AUTH');
    const a = mk(scripted(good)); const b = mk(scripted(good));
    const ra = await a.gw.complete(req()); const rb = await b.gw.complete(req({ messages: [{ role: 'user', content: 'a different question' }] }));
    assert.notEqual(ra.usage.requestHash, rb.usage.requestHash);
  });
  it('nothing is written to the console, and a provider-side secret in an error is not copied into the usage record or the thrown error', async () => {
    const SECRET = 'sk'+'-test-DISTINCTIVE-0123456789abcdef';
    const captured: string[] = [];
    const orig = { log: console.log, warn: console.warn, error: console.error, info: console.info };
    console.log = console.warn = console.error = console.info = (...a: unknown[]) => { captured.push(a.map(String).join(' ')); };
    let thrown: any; let rec: UsageRecord | undefined;
    try {
      const { gw, meter } = mk(scripted(new LLMError('SERVER_ERROR', 'upstream failed')), {}, { maxRetries: 0 });
      // the key lives only inside the adapter; the gateway never sees it
      await gw.complete(req({ messages: [{ role: 'user', content: `please use ${SECRET} somewhere` }] })).catch((e) => { thrown = e; });
      rec = meter.records[0];
    } finally { Object.assign(console, orig); }
    assert.equal(captured.length, 0, 'the gateway does not log');
    assert.ok(thrown instanceof LLMError);
    assert.ok(!JSON.stringify(rec).includes(SECRET) && !String(thrown.stack).includes(SECRET) && !thrown.message.includes(SECRET));
  });
});

describe('G2-16 gateway: REFUSED is its own class, never retried, never trips the breaker', () => {
  it('one provider call, code REFUSED, outcome REFUSED; six refusals do not open the circuit', async () => {
    const p = scripted(new LLMError('REFUSED', 'The provider declined to answer.'));
    const { gw, meter } = mk(p, {}, { breaker: { failureThreshold: 2, openMs: 60_000 } });
    for (let i = 0; i < 6; i++) await assert.rejects(gw.complete(req()), (e: any) => e.code === 'REFUSED');
    assert.equal(p.calls(), 6, 'each request made exactly one call (no retry) and the breaker stayed closed');
    assert.ok(meter.records.every((r) => r.outcome === 'REFUSED' && r.attempts === 1));
  });
  it('a refusal reported by the real adapter (stand-in server) surfaces as REFUSED without the refusal text', async () => {
    const srv = await FakeLLMServer.start();
    try {
      srv.enqueue({ body: { id: 'x', model: 'standin', choices: [{ index: 0, message: { role: 'assistant', content: null, refusal: 'REFUSAL-TEXT-MUST-NOT-LEAK' }, finish_reason: 'stop' }], usage: { prompt_tokens: 9, completion_tokens: 3 } } });
      const provider = new OpenAICompatibleProvider({ apiKey: '', endpoint: srv.openaiEndpoint, approved: true });
      const { gw, meter } = mk(provider);
      await assert.rejects(gw.complete(req()), (e: any) => e.code === 'REFUSED' && !e.message.includes('REFUSAL-TEXT'));
      assert.equal(meter.records[0]!.outcome, 'REFUSED'); assert.equal(srv.requests.length, 1);
    } finally { await srv.close(); }
  });
});

describe('G2-16 gateway: truncated calls are still metered', () => {
  it('a MALFORMED(truncated) error with usage is charged to the run, not lost', async () => {
    const trunc = new LLMError('MALFORMED', 'The answer was cut off.', undefined, { usage: { inputTokens: 50, outputTokens: 120 }, truncated: true });
    const { gw, meter } = mk(scripted(trunc));
    await assert.rejects(gw.complete(req()), (e: any) => e.code === 'MALFORMED' && e.truncated === true);
    assert.equal(meter.records[0]!.inputTokens, 50); assert.equal(meter.records[0]!.outputTokens, 120);
    assert.equal(meter.tokensUsedByRun('run1'), 170);
  });
});

describe('G2-16 gateway: tools are passed through; calls come back as untrusted proposals; no repair loop', () => {
  const tools = [{ name: 'get_finance_metrics', description: 'fetch metrics', jsonSchema: { type: 'object', properties: {}, additionalProperties: true } }];
  it('req.tools and toolChoice reach the provider and toolCalls are returned', async () => {
    const p = scripted({ text: 'I will fetch it', toolCalls: [{ name: 'get_finance_metrics', arguments: { companyCode: '1000' } }] });
    const { gw, meter } = mk(p);
    const r = await gw.complete({ ...req({ schema: undefined }), tools, toolChoice: 'required' });
    assert.deepEqual(p.seen[0]!.tools, tools); assert.equal(p.seen[0]!.toolChoice, 'required'); assert.equal(p.seen[0]!.schema, undefined);
    assert.deepEqual(r.toolCalls, [{ name: 'get_finance_metrics', arguments: { companyCode: '1000' } }]);
    assert.match(meter.records[0]!.responseHash!, HEX64);
  });
  it('with tools offered and a schema, garbage text is not repaired (one call) and tool calls skip schema validation', async () => {
    const p = scripted('garbage', good);
    await assert.rejects(mk(p).gw.complete({ ...req(), tools }), (e: any) => e.code === 'MALFORMED');
    assert.equal(p.calls(), 1, 'no JSON-repair loop when tools are used');
    const p2 = scripted({ text: 'not json', toolCalls: [{ name: 'get_finance_metrics', arguments: {} }] });
    const r = await mk(p2).gw.complete({ ...req(), tools });
    assert.equal(r.data, undefined); assert.equal(r.toolCalls!.length, 1);
  });
  it('without tools offered the request is byte-for-byte the old one (no tools field)', async () => {
    const p = scripted(good); await mk(p).gw.complete(req());
    assert.ok(!('tools' in p.seen[0]!) && !('toolChoice' in p.seen[0]!));
  });
  it('end to end over the stand-in HTTP server: a tool call comes back as toolCalls (stand-in, not a real model)', async () => {
    const srv = await FakeLLMServer.start();
    try {
      srv.enqueue(openaiToolCalls([{ name: 'get_finance_metrics', arguments: { companyCode: '1000', fiscalYear: 2026, metrics: ['total_revenue'] } }]));
      const provider = new OpenAICompatibleProvider({ apiKey: '', endpoint: srv.openaiEndpoint, approved: true });
      const r = await mk(provider).gw.complete({ ...req({ schema: undefined }), tools, toolChoice: 'required' });
      assert.equal(r.toolCalls![0]!.name, 'get_finance_metrics');
      assert.ok(Array.isArray(srv.requests[0]!.body.tools) && srv.requests[0]!.body.tools[0].function.name === 'get_finance_metrics');
    } finally { await srv.close(); }
  });
  it('a plain text answer to a tool request still works (no toolCalls)', async () => {
    const srv = await FakeLLMServer.start();
    try {
      srv.enqueue(openaiText('no tools needed'));
      const provider = new OpenAICompatibleProvider({ apiKey: '', endpoint: srv.openaiEndpoint, approved: true });
      const r = await mk(provider).gw.complete({ ...req({ schema: undefined }), tools });
      assert.equal(r.text, 'no tools needed'); assert.equal(r.toolCalls, undefined);
    } finally { await srv.close(); }
  });
});

describe('G2-16 cost caps stop a run part-way (before every call, repairs included)', () => {
  // price: input free, output $1000 per million tokens, so cost is easy to reason about (1 output token = $0.001)
  const price = { priceInPerMTok: 0, priceOutPerMTok: 1000 };
  const r1 = (over: Partial<LLMRequest<Shape>> = {}) => req({ maxOutputTokens: 100, ...over });   // worst case $0.10 per call

  it('looks ahead: a call whose worst-case cost could exceed the cap is not started', async () => {
    const p = scripted(good);
    const { gw } = mk(p, { ...price, maxCostUsdPerRun: 0.05 });
    await assert.rejects(gw.complete(r1()), (e: any) => e instanceof BudgetCapError && e.code === 'BUDGET_EXCEEDED' && e.cap === 'run_cost' && /cost cap for this run \(\$0\.05\)/.test(e.message));
    assert.equal(p.calls(), 0, 'no provider call, nothing spent');
  });
  it('a call that finishes over the cap makes the NEXT call refuse (the cap holds across calls of one run)', async () => {
    // cap $0.12: first call allowed (worst case $0.10), costs 20 tokens = $0.02; the second could cost up to $0.10 more -> 0.12 allowed? 0.02+0.10 = 0.12 (not over)
    const p = scripted({ text: good, usage: { inputTokens: 1, outputTokens: 100 } });
    const { gw, meter } = mk(p, { ...price, maxCostUsdPerRun: 0.15 });
    await gw.complete(r1());                       // spends $0.10
    assert.equal(Math.round(meter.costUsdByRun('run1') * 1000) / 1000, 0.1);
    await assert.rejects(gw.complete(r1()), (e: any) => e.cap === 'run_cost');   // 0.10 + worst case 0.10 > 0.15
    assert.equal(p.calls(), 1);
    // another run is unaffected
    await gw.complete(r1({ context: { tenant: 'T', userId: 'u', runId: 'run2' } }));
  });
  it('a repair is a model call too: it is refused when the cap would be exceeded, with the cap named', async () => {
    const p = scripted({ text: 'not json', usage: { inputTokens: 1, outputTokens: 90 } }, good);
    const { gw, meter } = mk(p, { ...price, maxCostUsdPerRun: 0.15 });
    await assert.rejects(gw.complete(r1()), (e: any) => e instanceof BudgetCapError && e.cap === 'run_cost');
    assert.equal(p.calls(), 1, 'the repair call never happened');
    assert.equal(meter.records[0]!.outcome, 'BUDGET_EXCEEDED'); assert.equal(meter.records[0]!.repairs, 0);
  });
  it('the per-organisation daily cost cap is enforced across runs and names the daily cap', async () => {
    const p = scripted({ text: good, usage: { inputTokens: 1, outputTokens: 100 } });
    const { gw } = mk(p, { ...price, maxCostUsdPerTenantDay: 0.15 });
    await gw.complete(r1({ context: { tenant: 'T', userId: 'u', runId: 'a' } }));
    await assert.rejects(gw.complete(r1({ context: { tenant: 'T', userId: 'u', runId: 'b' } })), (e: any) => e.cap === 'tenant_day_cost' && /daily cost cap for this organisation/.test(e.message));
    await gw.complete(r1({ context: { tenant: 'OTHER', userId: 'u', runId: 'c' } }));   // another organisation has its own cap
  });
  it('token caps are still reported as BUDGET_EXCEEDED, and name which budget (run vs day)', async () => {
    const { gw } = mk(scripted(good), { maxTokensPerRun: 50 });
    await assert.rejects(gw.complete(req({ maxOutputTokens: 100 })), (e: any) => e instanceof BudgetCapError && e.cap === 'run_tokens');
  });
  it('with no price configured the USD cap cannot trigger (documented limitation: token caps are the only guard)', async () => {
    const { gw } = mk(scripted(good), { priceInPerMTok: 0, priceOutPerMTok: 0, maxCostUsdPerRun: 0.0001 });
    assert.deepEqual((await gw.complete(req())).data, { answer: 'ok' });
  });
});
