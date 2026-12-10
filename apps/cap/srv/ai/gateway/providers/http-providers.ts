/**
 * Live provider adapters (G2-04): OpenAI-compatible chat completions and Anthropic Messages.
 *
 * Both are thin: they translate our ProviderRequest into the provider's HTTP request, translate
 * the answer back, and map HTTP statuses to LLMError codes. All policy (redaction, retries,
 * validation, budgets, logging) lives in the gateway, not here.
 *
 * SAFETY RULES enforced here:
 *  - A live adapter refuses to be created unless the provider is marked approved
 *    (AI_PROVIDER_APPROVED=true, see docs/ai/PROVIDER-APPROVAL.md) and an API key is present.
 *    The ONE relaxation: an empty key is accepted when the endpoint host is loopback (127.0.0.0/8,
 *    ::1, localhost), for a local model server such as Ollama. Approval is still required, and in
 *    that mode no Authorization header is sent. A non-loopback host without a key is always refused.
 *  - The API key is read from configuration (environment / secret store). It is sent only in the
 *    provider's auth header and never logged, returned or put into error messages.
 *  - Errors carry a status class and a generic message, never the request or response body
 *    (a body may echo financial text). Redirects are refused so the key can never follow one.
 *  - The response body is never trusted: every field is shape-checked before use. Missing token
 *    counts are ESTIMATED (about 4 characters per token) and flagged with usageEstimated=true;
 *    they are never invented as exact numbers.
 *  - Refusals (OpenAI message.refusal / finish_reason content_filter, Anthropic stop_reason
 *    refusal) become LLMError('REFUSED') without the refusal text. A structured-output or tool-call
 *    answer cut off by the token limit is a MALFORMED error (truncated=true), never half a JSON as success.
 *  - Native tool calling: governed tool DESCRIPTIONS are sent; proposed calls are parsed
 *    (tool-calling.ts) and returned as untrusted proposals. The adapter never executes a tool.
 *  - Timeouts: the adapter has no timer of its own. The gateway's AbortSignal aborts the request;
 *    the adapter reports ABORTED and the gateway turns that into TIMEOUT when its own timer fired.
 *
 * VERIFICATION STATUS: these adapters follow the providers' documented request/response formats and
 * are tested against local HTTP stand-ins that imitate those formats. They have NOT been run against
 * a real provider (no approved account yet). The opt-in live test (S4-style smoke test) in
 * tests/eval/live-smoke.test.ts is how that gets verified.
 */
import type { ProviderV2, ProviderRequest, ProviderResponse, ToolCall } from '../types.ts';
import { LLMError } from '../types.ts';
import { assertValidToolSpecs, parseAnthropicToolUse, parseOpenAIToolCalls, toAnthropicTools, toOpenAITools } from './tool-calling.ts';

export interface LiveProviderOptions {
  apiKey: string;
  /** base URL, for example the provider's API root */
  endpoint?: string;
  approved: boolean;
  /** injectable for tests */
  fetchImpl?: typeof fetch;
}

const MAX_RESPONSE_CHARS = 4_000_000;
const ANTHROPIC_DEFAULT_ENDPOINT = 'https://api.anthropic.com';

/** True when the URL's host is a loopback address (a model server on this same machine). */
export function isLoopbackEndpoint(endpoint: string | undefined): boolean {
  if (!endpoint) return false;
  let host: string;
  try { host = new URL(endpoint).hostname.toLowerCase(); } catch { return false; }
  if (host === 'localhost' || host === '[::1]' || host === '::1') return true;
  return /^127(?:\.\d{1,3}){3}$/.test(host);
}

function assertAllowed(name: string, o: LiveProviderOptions, effectiveEndpoint: string | undefined) {
  if (!o.approved) throw new LLMError('NOT_APPROVED', `Provider "${name}" is not approved. Record the approval in docs/ai/PROVIDER-APPROVAL.md and set AI_PROVIDER_APPROVED=true.`);
  if (!o.apiKey?.trim() && !isLoopbackEndpoint(effectiveEndpoint)) throw new LLMError('AUTH', `Provider "${name}" has no API key configured.`);
}

/** Retry-After is either delay-seconds or an HTTP date. Result is capped at 60 s; unusable values give undefined. */
function retryAfterMs(retryAfter?: string | null): number | undefined {
  if (!retryAfter) return undefined;
  const secs = Number(retryAfter);
  if (Number.isFinite(secs)) return secs >= 0 ? Math.min(secs, 60) * 1000 : undefined;
  const at = Date.parse(retryAfter);
  if (!Number.isFinite(at)) return undefined;
  return Math.min(Math.max(at - Date.now(), 0), 60_000);
}

/** Map an HTTP status (and optional Retry-After) to a typed error. Never includes the body. */
export function errorFromHttp(status: number, retryAfter?: string | null): LLMError {
  const ra = retryAfterMs(retryAfter);
  if (status === 401 || status === 403) return new LLMError('AUTH', `The provider rejected the credentials (HTTP ${status}).`);
  if (status === 429) return new LLMError('RATE_LIMITED', 'The provider is rate limiting requests (HTTP 429).', ra);
  if (status === 408 || status === 504) return new LLMError('TIMEOUT', `The provider timed out (HTTP ${status}).`);
  if (status === 400 || status === 404 || status === 413 || status === 422) return new LLMError('BAD_REQUEST', `The provider rejected the request (HTTP ${status}). Check the model name and schema support.`);
  if (status >= 500 || status === 529) return new LLMError('SERVER_ERROR', `The provider reported a server error (HTTP ${status}).`, ra);
  if (status >= 400) return new LLMError('BAD_REQUEST', `The provider rejected the request (HTTP ${status}).`);
  return new LLMError('SERVER_ERROR', `Unexpected provider response (HTTP ${status}).`);
}

async function post(f: typeof fetch, url: string, headers: Record<string, string>, body: unknown, signal: AbortSignal): Promise<unknown> {
  try {
    // redirect: 'error' so an endpoint can never bounce the API key to another host
    const res = await f(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal, redirect: 'error' });
    if (!res.ok) { await res.arrayBuffer().catch(() => undefined); throw errorFromHttp(res.status, res.headers.get('retry-after')); }
    const raw = await res.text();
    if (raw.length > MAX_RESPONSE_CHARS) throw new LLMError('SERVER_ERROR', 'The provider answer was unexpectedly large.');
    try { return JSON.parse(raw); } catch { throw new LLMError('SERVER_ERROR', 'The provider answer was not valid JSON.'); }
  } catch (e) {
    if (e instanceof LLMError) throw e;
    if (signal.aborted) throw new LLMError('ABORTED', 'The request was cancelled or timed out.');
    throw new LLMError('SERVER_ERROR', 'Could not reach the provider.');
  }
}

const isObj = (v: unknown): v is Record<string, any> => typeof v === 'object' && v !== null && !Array.isArray(v);
const validCount = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0;
const modelIdOf = (v: unknown, fallback: string) => (typeof v === 'string' && v.length > 0 && v.length <= 200 ? v : fallback);
const estimateTokens = (chars: number) => Math.ceil(chars / 4);

/** Reported token counts when both are valid numbers, otherwise a flagged estimate from text length (never presented as exact). */
function usageOf(input: unknown, output: unknown, req: ProviderRequest, answerChars: number): { usage: { inputTokens: number; outputTokens: number }; estimated: boolean } {
  if (validCount(input) && validCount(output)) return { usage: { inputTokens: Math.round(input), outputTokens: Math.round(output) }, estimated: false };
  const promptChars = req.system.length + req.messages.reduce((n, m) => n + m.content.length, 0) + (req.tools ? JSON.stringify(req.tools).length : 0);
  return {
    usage: { inputTokens: validCount(input) ? Math.round(input) : estimateTokens(promptChars), outputTokens: validCount(output) ? Math.round(output) : estimateTokens(answerChars) },
    estimated: true
  };
}

const refused = () => new LLMError('REFUSED', 'The model declined to answer this request. Rephrase it or ask a different question.');
const truncated = (usage: { inputTokens: number; outputTokens: number }, estimated: boolean) =>
  new LLMError('MALFORMED', 'The model answer was cut off by the output limit, so it was not used.', undefined, { usage: { ...usage, estimated }, truncated: true });

const toolCallChars = (calls: ToolCall[]) => calls.reduce((n, c) => n + c.name.length + JSON.stringify(c.arguments).length, 0);

/** Works with any service that implements the OpenAI "chat completions" API (the endpoint decides who it is). */
export class OpenAICompatibleProvider implements ProviderV2 {
  readonly name = 'openai-compatible';
  readonly mode = 'live' as const;
  private readonly o: LiveProviderOptions;
  constructor(o: LiveProviderOptions) {
    assertAllowed(this.name, o, o.endpoint);
    if (!o.endpoint) throw new LLMError('BAD_REQUEST', 'An endpoint (base URL) is required for the OpenAI-compatible provider.');
    this.o = o;
  }
  async isAvailable() { return true; }
  async complete(req: ProviderRequest, signal: AbortSignal): Promise<ProviderResponse> {
    const body: Record<string, unknown> = {
      model: req.model, temperature: req.temperature, max_tokens: req.maxOutputTokens,
      messages: [{ role: 'system', content: req.system }, ...req.messages.map((m) => ({ role: m.role, content: m.content }))]
    };
    if (req.schema) body['response_format'] = { type: 'json_schema', json_schema: { name: req.schema.name, strict: true, schema: req.schema.jsonSchema } };
    if (req.tools?.length) {
      assertValidToolSpecs(req.tools);
      body['tools'] = toOpenAITools(req.tools);
      body['tool_choice'] = req.toolChoice === 'required' ? 'required' : 'auto';
    }
    const headers: Record<string, string> = this.o.apiKey?.trim() ? { authorization: `Bearer ${this.o.apiKey}` } : {};
    const j = await post(this.o.fetchImpl ?? fetch, `${this.o.endpoint!.replace(/\/$/, '')}/chat/completions`, headers, body, signal);
    if (!isObj(j) || !Array.isArray(j['choices']) || !isObj(j['choices'][0])) throw new LLMError('SERVER_ERROR', 'The provider answer was not in the expected shape.');
    const choice = j['choices'][0] as Record<string, any>;
    const message = choice['message'];
    if (!isObj(message)) throw new LLMError('SERVER_ERROR', 'The provider answer had no message.');
    if ((typeof message['refusal'] === 'string' && message['refusal'].length > 0) || choice['finish_reason'] === 'content_filter') throw refused();

    const toolCalls = req.tools?.length ? parseOpenAIToolCalls(message['tool_calls'], req.tools) : [];
    const content = message['content'];
    if (content !== null && content !== undefined && typeof content !== 'string') throw new LLMError('SERVER_ERROR', 'The provider answer had no message content.');
    if (typeof content !== 'string' && toolCalls.length === 0) throw new LLMError('SERVER_ERROR', 'The provider answer had no message content.');
    const text = typeof content === 'string' ? content : '';
    const u = usageOf(j['usage']?.prompt_tokens, j['usage']?.completion_tokens, req, text.length + toolCallChars(toolCalls));
    const finish = choice['finish_reason'];
    if (finish === 'length' && (req.schema || toolCalls.length > 0)) throw truncated(u.usage, u.estimated);
    return {
      text, modelId: modelIdOf(j['model'], req.model), usage: u.usage,
      finishReason: finish === 'stop' || finish === 'tool_calls' ? 'stop' : finish === 'length' ? 'length' : 'other',
      ...(toolCalls.length ? { toolCalls } : {}), ...(u.estimated ? { usageEstimated: true } : {})
    };
  }
}

/** Anthropic Messages API. Structured output is requested by forcing a tool call whose input is our schema. */
export class AnthropicProvider implements ProviderV2 {
  readonly name = 'anthropic';
  readonly mode = 'live' as const;
  private readonly o: LiveProviderOptions;
  constructor(o: LiveProviderOptions) { assertAllowed(this.name, o, o.endpoint ?? ANTHROPIC_DEFAULT_ENDPOINT); this.o = o; }
  async isAvailable() { return true; }
  async complete(req: ProviderRequest, signal: AbortSignal): Promise<ProviderResponse> {
    const body: Record<string, unknown> = {
      model: req.model, max_tokens: req.maxOutputTokens, temperature: req.temperature, system: req.system,
      messages: req.messages.map((m) => ({ role: m.role, content: m.content }))
    };
    const governed = req.tools?.length ? req.tools : undefined;
    if (governed) assertValidToolSpecs(governed);
    if (req.schema) {
      const schemaTool = { name: req.schema.name, description: 'Return the result in exactly this structure.', input_schema: req.schema.jsonSchema };
      if (governed) {
        // governed tools are offered freely (no single forced tool); the schema tool is one more option
        if (governed.some((t) => t.name === req.schema!.name)) throw new LLMError('BAD_REQUEST', 'A tool name collides with the structured-output name.');
        body['tools'] = [...toAnthropicTools(governed), schemaTool];
        body['tool_choice'] = { type: req.toolChoice === 'required' ? 'any' : 'auto' };
      } else {
        body['tools'] = [schemaTool];
        body['tool_choice'] = { type: 'tool', name: req.schema.name };
      }
    } else if (governed) {
      body['tools'] = toAnthropicTools(governed);
      body['tool_choice'] = { type: req.toolChoice === 'required' ? 'any' : 'auto' };
    }
    const base = (this.o.endpoint ?? ANTHROPIC_DEFAULT_ENDPOINT).replace(/\/$/, '');
    const headers: Record<string, string> = { 'anthropic-version': '2023-06-01' };
    if (this.o.apiKey?.trim()) headers['x-api-key'] = this.o.apiKey;
    const j = await post(this.o.fetchImpl ?? fetch, `${base}/v1/messages`, headers, body, signal);
    if (!isObj(j) || !Array.isArray(j['content'])) throw new LLMError('SERVER_ERROR', 'The provider answer was not in the expected shape.');
    if (j['stop_reason'] === 'refusal') throw refused();

    const blocks: any[] = j['content'];
    const schemaUse = req.schema ? blocks.find((b) => isObj(b) && b['type'] === 'tool_use' && b['name'] === req.schema!.name) : undefined;
    const toolCalls = governed ? parseAnthropicToolUse(blocks, governed, req.schema?.name) : [];
    const textBlock = blocks.find((b) => isObj(b) && b['type'] === 'text' && typeof b['text'] === 'string');
    let text: string | undefined;
    if (schemaUse) {
      if (!isObj(schemaUse['input'])) throw new LLMError('MALFORMED', 'The structured answer was not a JSON object.');
      text = JSON.stringify(schemaUse['input']);
    } else if (textBlock) text = textBlock.text;
    else if (toolCalls.length > 0) text = '';
    if (text === undefined) throw new LLMError('SERVER_ERROR', 'The provider answer had no usable content.');
    const u = usageOf(j['usage']?.input_tokens, j['usage']?.output_tokens, req, text.length + toolCallChars(toolCalls));
    const stop = j['stop_reason'];
    if (stop === 'max_tokens' && (req.schema || toolCalls.length > 0)) throw truncated(u.usage, u.estimated);
    return {
      text, modelId: modelIdOf(j['model'], req.model), usage: u.usage,
      finishReason: stop === 'end_turn' || stop === 'tool_use' || stop === 'stop_sequence' ? 'stop' : stop === 'max_tokens' ? 'length' : 'other',
      ...(toolCalls.length ? { toolCalls } : {}), ...(u.estimated ? { usageEstimated: true } : {})
    };
  }
}
