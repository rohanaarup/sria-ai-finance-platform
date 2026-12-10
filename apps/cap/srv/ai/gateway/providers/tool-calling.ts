/**
 * Native tool-calling helpers (G2-16), shared by the live provider adapters.
 *
 * What this file does: (1) builds the tool descriptions we SHOW the model from governed manifest
 * summaries, (2) converts them to each provider's wire format, (3) parses and shape-checks the tool
 * calls the model PROPOSES.
 *
 * What it never does: execute anything, look anything up, or decide anything. A parsed call is only
 * a proposal; the plan validator, the policy engine and the budgets decide whether it may run.
 * Error messages are generic and never echo model output (it may contain financial text).
 */
import { LLMError } from '../types.ts';
import type { ToolSpec, ToolCall } from '../types.ts';

/** Hard cap on the number of tool calls accepted from one model answer. More than this is refused, not truncated. */
export const MAX_TOOL_CALLS = 20;
const MAX_ARGUMENT_BYTES = 64 * 1024;
const MAX_DESCRIPTION_CHARS = 1024;
const NAME_RE = /^[A-Za-z0-9_-]{1,64}$/;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** The part of a governed manifest summary the model is allowed to see. No permissions, no URLs, no credentials. */
export interface ManifestToolInput {
  name: string;
  /** ToolManifestSummary.purpose */
  purpose: string;
  /** optional JSON Schema for the arguments; when omitted the model gets a permissive object (backend validation is the gate) */
  inputJsonSchema?: Record<string, unknown>;
}

const PERMISSIVE_OBJECT: Record<string, unknown> = { type: 'object', properties: {}, additionalProperties: true };

/** Build model-facing tool specs from governed manifest summaries. Descriptions only. */
export function buildToolSpecs(manifests: readonly ManifestToolInput[]): ToolSpec[] {
  const seen = new Set<string>();
  return manifests.map((m) => {
    if (!NAME_RE.test(m.name)) throw new LLMError('BAD_REQUEST', 'A tool name is not valid for the provider wire format (letters, digits, underscore, hyphen; max 64).');
    if (seen.has(m.name)) throw new LLMError('BAD_REQUEST', 'Duplicate tool name in the tool list.');
    seen.add(m.name);
    return { name: m.name, description: String(m.purpose ?? '').slice(0, MAX_DESCRIPTION_CHARS), jsonSchema: m.inputJsonSchema ?? { ...PERMISSIVE_OBJECT } };
  });
}

/** Validate specs about to be sent (adapters call this so a bad tool list fails before any HTTP request). */
export function assertValidToolSpecs(tools: readonly ToolSpec[]): void {
  if (tools.length > 128) throw new LLMError('BAD_REQUEST', 'Too many tools offered to the model.');
  const seen = new Set<string>();
  for (const t of tools) {
    if (!t || typeof t.name !== 'string' || !NAME_RE.test(t.name) || seen.has(t.name)) throw new LLMError('BAD_REQUEST', 'A tool specification is invalid or duplicated.');
    seen.add(t.name);
  }
}

export const toOpenAITools = (tools: readonly ToolSpec[]) =>
  tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.jsonSchema } }));

export const toAnthropicTools = (tools: readonly ToolSpec[]) =>
  tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.jsonSchema }));

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Recursively copy JSON data, dropping keys that could pollute prototypes if a careless consumer merges it. */
function sanitize(v: unknown, depth = 0): unknown {
  if (depth > 12) throw new LLMError('MALFORMED', 'A tool call argument is nested too deeply.');
  if (Array.isArray(v)) return v.map((x) => sanitize(x, depth + 1));
  if (isPlainObject(v)) {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) { if (!FORBIDDEN_KEYS.has(k)) out[k] = sanitize(x, depth + 1); }
    return out;
  }
  return v;
}

/** Parse tool-call arguments. OpenAI sends a JSON string; Anthropic sends an object. Anything else is MALFORMED (never a crash). */
export function parseToolArguments(raw: unknown): Record<string, unknown> {
  let v: unknown = raw;
  if (typeof raw === 'string') {
    if (raw.length > MAX_ARGUMENT_BYTES) throw new LLMError('MALFORMED', 'A tool call had oversized arguments.');
    if (raw.trim() === '') return {};
    try { v = JSON.parse(raw); } catch { throw new LLMError('MALFORMED', 'A tool call had arguments that were not valid JSON.'); }
  } else if (raw === undefined || raw === null) {
    return {};
  }
  if (!isPlainObject(v)) throw new LLMError('MALFORMED', 'A tool call had arguments that were not a JSON object.');
  return sanitize(v) as Record<string, unknown>;
}

/** Shape-check a finished list: count cap and (when a tool list was offered) names must be among the offered tools. */
export function validateToolCalls(calls: ToolCall[], offered?: readonly ToolSpec[]): ToolCall[] {
  if (calls.length > MAX_TOOL_CALLS) throw new LLMError('MALFORMED', `The model proposed more than ${MAX_TOOL_CALLS} tool calls in one answer; refused.`);
  if (offered) {
    const names = new Set(offered.map((t) => t.name));
    for (const c of calls) if (!names.has(c.name)) throw new LLMError('MALFORMED', 'The model asked for a tool that was not offered to it.');
  }
  return calls;
}

function toCall(name: unknown, args: unknown): ToolCall {
  if (typeof name !== 'string' || !NAME_RE.test(name)) throw new LLMError('MALFORMED', 'A tool call had a missing or invalid tool name.');
  return { name, arguments: parseToolArguments(args) };
}

/** OpenAI: message.tool_calls = [{ id, type:'function', function:{ name, arguments:'<json string>' } }] */
export function parseOpenAIToolCalls(raw: unknown, offered?: readonly ToolSpec[]): ToolCall[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new LLMError('MALFORMED', 'The provider sent tool calls in an unexpected shape.');
  if (raw.length > MAX_TOOL_CALLS) throw new LLMError('MALFORMED', `The model proposed more than ${MAX_TOOL_CALLS} tool calls in one answer; refused.`);
  const calls = raw.map((c) => {
    if (!isPlainObject(c) || (c['type'] !== undefined && c['type'] !== 'function') || !isPlainObject(c['function'])) throw new LLMError('MALFORMED', 'The provider sent a tool call in an unexpected shape.');
    return toCall(c['function']['name'], c['function']['arguments']);
  });
  return validateToolCalls(calls, offered);
}

/** Anthropic: content blocks of type 'tool_use' = { id, name, input:{...} }. `skipName` is the structured-output pseudo-tool. */
export function parseAnthropicToolUse(blocks: readonly unknown[], offered?: readonly ToolSpec[], skipName?: string): ToolCall[] {
  const uses = blocks.filter((b): b is Record<string, unknown> => isPlainObject(b) && b['type'] === 'tool_use' && b['name'] !== skipName);
  if (uses.length > MAX_TOOL_CALLS) throw new LLMError('MALFORMED', `The model proposed more than ${MAX_TOOL_CALLS} tool calls in one answer; refused.`);
  return validateToolCalls(uses.map((b) => toCall(b['name'], b['input'])), offered);
}
