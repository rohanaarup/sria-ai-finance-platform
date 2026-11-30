/**
 * Governed Tool Manifest Contract (§11, G2-06, ADR-010).
 *
 * Every agent tool MUST be registered with a complete §11 ToolManifest.
 * Missing or malformed fields fail immediately at registration time
 * ("missing field = startup failure").
 *
 * Provides:
 *  - strict §11 manifest validation (`assertValidManifest`)
 *  - argument size, nesting depth, prototype-key, & canonicalization checks
 *  - allowlisted digest extraction (`extractAllowlistedDigest`) so raw rows and
 *    unlisted fields NEVER leak into model context or persisted run records
 *  - untrusted `<data>` block wrapper (`formatDigestForModelContext`)
 */
import type { z } from 'zod';
import type {
  ToolApproval,
  ToolDataClass,
  ToolErrorClassCode,
  ToolFamily,
  ToolIdempotency,
  ToolManifestSummary,
  ToolPriority,
  ToolRisk,
  ToolRole
} from '@sria/contracts';
import {
  ToolApprovalEnum,
  ToolDataClassEnum,
  ToolErrorClassEnum,
  ToolFamilyEnum,
  ToolIdempotencyEnum,
  ToolPriorityEnum,
  ToolRiskEnum,
  ToolRoleEnum
} from '@sria/contracts';
import type { ExecutionContext } from '../../ai/tool-registry.ts';
import { redactUnknown } from '../events/event-bus.ts';
import { neutralizeUserText } from '../../ai/goal/injection-guard.ts';

export const MAX_TOOL_ARGS_BYTES = 16 * 1024;
export const MAX_TOOL_ARGS_DEPTH = 9;
const TOOL_NAME_RE = /^[a-z][a-z0-9_]{1,60}$/;
const BANNED_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export interface ToolAuditConfig {
  action: string;
  fields: readonly string[];
}

export interface ToolFailurePolicy {
  userMessage: string;
  recoverable: boolean;
}

export interface ToolRetryPolicy {
  max: number;
  on: readonly ToolErrorClassCode[];
}

export interface ToolManifest<TInput = unknown, TOutput = unknown> {
  name: string;
  version: string;
  family: ToolFamily;
  priority: ToolPriority;
  purpose: string;
  input: z.ZodType<TInput>;
  output: z.ZodType<TOutput>;
  permissions: readonly ToolRole[];
  risk: ToolRisk;
  approval: ToolApproval;
  idempotency: ToolIdempotency;
  timeoutMs: number;
  retry: ToolRetryPolicy;
  dataClass: ToolDataClass;
  outputDigest: (output: TOutput) => Record<string, unknown>;
  digestFields: readonly string[];
  audit: ToolAuditConfig;
  failure: ToolFailurePolicy;
  execute(input: TInput, ctx: ExecutionContext, signal?: AbortSignal): Promise<TOutput>;
}

export class ManifestValidationError extends Error {
  readonly problems: string[];
  constructor(toolName: string, problems: string[]) {
    super(`[ToolManifest] Invalid manifest for "${toolName || '<unnamed>'}": ${problems.join('; ')}`);
    this.name = 'ManifestValidationError';
    this.problems = problems;
  }
}

export class ToolArgumentError extends Error {
  readonly code = 'VALIDATION_ERROR';
  constructor(message: string) {
    super(message);
    this.name = 'ToolArgumentError';
  }
}

export function assertValidManifest<I, O>(raw: unknown): asserts raw is ToolManifest<I, O> {
  const m = raw as Partial<ToolManifest<I, O>> | null | undefined;
  const problems: string[] = [];

  if (!m || typeof m !== 'object') {
    throw new ManifestValidationError('<null>', ['Manifest must be an object.']);
  }

  if (typeof m.name !== 'string' || !TOOL_NAME_RE.test(m.name)) {
    problems.push('name must be a non-empty snake_case identifier (2-61 chars)');
  }
  if (typeof m.version !== 'string' || !/^\d+\.\d+(\.\d+)?$/.test(m.version.trim())) {
    problems.push('version must be a semver-like string (e.g. "2.0.0")');
  }
  if (!ToolFamilyEnum.safeParse(m.family).success) {
    problems.push('family must be one of finance | analytic | dashboard | platform');
  }
  if (!ToolPriorityEnum.safeParse(m.priority).success) {
    problems.push('priority must be one of P0 | P1 | P2');
  }
  if (typeof m.purpose !== 'string' || m.purpose.trim().length < 5) {
    problems.push('purpose must be a non-empty string (>= 5 chars)');
  }
  if (!m.input || typeof (m.input as any).safeParse !== 'function') {
    problems.push('input must be a valid Zod schema');
  }
  if (!m.output || typeof (m.output as any).safeParse !== 'function') {
    problems.push('output must be a valid Zod schema');
  }
  if (!Array.isArray(m.permissions) || m.permissions.length === 0 || !m.permissions.every((r) => ToolRoleEnum.safeParse(r).success)) {
    problems.push('permissions must be a non-empty array of valid roles');
  }
  if (!ToolRiskEnum.safeParse(m.risk).success) {
    problems.push('risk must be low | medium | high');
  }
  if (!ToolApprovalEnum.safeParse(m.approval).success) {
    problems.push('approval must be never | on-share | always');
  }
  if (!ToolIdempotencyEnum.safeParse(m.idempotency).success) {
    problems.push('idempotency must be pure | keyed | unsafe');
  }
  if (typeof m.timeoutMs !== 'number' || !Number.isFinite(m.timeoutMs) || m.timeoutMs <= 0) {
    problems.push('timeoutMs must be a positive number');
  }
  if (
    !m.retry ||
    typeof m.retry !== 'object' ||
    typeof m.retry.max !== 'number' ||
    m.retry.max < 0 ||
    !Array.isArray(m.retry.on) ||
    !m.retry.on.every((c) => ToolErrorClassEnum.safeParse(c).success)
  ) {
    problems.push('retry must declare { max >= 0, on: ErrorClass[] }');
  }
  if (!ToolDataClassEnum.safeParse(m.dataClass).success) {
    problems.push('dataClass must be metadata | aggregate | sensitive');
  }
  if (typeof m.outputDigest !== 'function') {
    problems.push('outputDigest must be a function');
  }
  if (!Array.isArray(m.digestFields) || m.digestFields.length === 0 || !m.digestFields.every((f) => typeof f === 'string' && f.length > 0)) {
    problems.push('digestFields must be a non-empty list of allowed digest keys');
  }
  if (
    !m.audit ||
    typeof m.audit !== 'object' ||
    typeof m.audit.action !== 'string' ||
    m.audit.action.trim().length === 0 ||
    !Array.isArray(m.audit.fields) ||
    m.audit.fields.length === 0
  ) {
    problems.push('audit must declare { action, fields: string[] }');
  }
  if (
    !m.failure ||
    typeof m.failure !== 'object' ||
    typeof m.failure.userMessage !== 'string' ||
    m.failure.userMessage.trim().length === 0 ||
    typeof m.failure.recoverable !== 'boolean'
  ) {
    problems.push('failure must declare { userMessage, recoverable }');
  }
  if (typeof m.execute !== 'function') {
    problems.push('execute must be a function');
  }

  if (problems.length > 0) {
    throw new ManifestValidationError(String(m.name ?? '<unnamed>'), problems);
  }
}

export function inspectRawArguments(value: unknown, depth = 0): void {
  if (depth > MAX_TOOL_ARGS_DEPTH) {
    throw new ToolArgumentError(`Tool arguments exceed maximum nesting depth of ${MAX_TOOL_ARGS_DEPTH}.`);
  }
  if (value === null || value === undefined) return;
  if (typeof value === 'string') {
    if (value.includes('\0')) {
      throw new ToolArgumentError('Null bytes are forbidden in tool string arguments.');
    }
    if (value.length > 4096) {
      throw new ToolArgumentError('Single string argument exceeds maximum length (4096 chars).');
    }
    return;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new ToolArgumentError('Non-finite numbers are forbidden in tool arguments.');
    }
    return;
  }
  if (typeof value === 'boolean') return;
  if (Array.isArray(value)) {
    if (value.length > 50) {
      throw new ToolArgumentError('Array argument exceeds maximum element count (50).');
    }
    for (const item of value) inspectRawArguments(item, depth + 1);
    return;
  }
  if (typeof value === 'object') {
    const keys = Object.getOwnPropertyNames(value);
    if (keys.length > 40) {
      throw new ToolArgumentError('Object argument exceeds maximum key count (40).');
    }
    for (const k of keys) {
      if (BANNED_OBJECT_KEYS.has(k)) {
        throw new ToolArgumentError(`Forbidden prototype key "${k}" in tool arguments.`);
      }
      inspectRawArguments((value as Record<string, unknown>)[k], depth + 1);
    }
    return;
  }
  throw new ToolArgumentError(`Unsupported argument type "${typeof value}".`);
}

export function validateToolArguments<I, O>(manifest: ToolManifest<I, O>, rawParams: unknown): I {
  if (rawParams === null || rawParams === undefined || typeof rawParams !== 'object' || Array.isArray(rawParams)) {
    throw new ToolArgumentError(`[${manifest.name}] Tool arguments must be a plain JSON object.`);
  }
  const serializedSize = Buffer.byteLength(JSON.stringify(rawParams), 'utf8');
  if (serializedSize > MAX_TOOL_ARGS_BYTES) {
    throw new ToolArgumentError(`[${manifest.name}] Arguments payload (${serializedSize} bytes) exceeds limit of ${MAX_TOOL_ARGS_BYTES} bytes.`);
  }
  inspectRawArguments(rawParams);
  const parsed = manifest.input.safeParse(rawParams);
  if (!parsed.success) {
    const detail = parsed.error.issues.map((i) => `${i.path.join('.') || 'args'}: ${i.message}`).join('; ');
    throw new ToolArgumentError(`[${manifest.name}] Invalid arguments: ${detail}`);
  }
  return parsed.data;
}

/**
 * Extracts strictly allowlisted, redacted digest fields from tool output.
 * Any unlisted keys or raw rows are dropped unconditionally (G2-06.8).
 */
export function extractAllowlistedDigest<I, O>(
  manifest: ToolManifest<I, O>,
  output: O,
  allowedIdentifiers?: readonly string[]
): Record<string, unknown> {
  const rawDigest = manifest.outputDigest(output) ?? {};
  const allowedKeys = new Set(manifest.digestFields);
  const filtered: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(rawDigest)) {
    if (!allowedKeys.has(key)) continue;
    filtered[key] = redactUnknown(val, allowedIdentifiers);
  }
  return filtered;
}

export function formatDigestForModelContext<I, O>(
  manifest: ToolManifest<I, O>,
  output: O,
  allowedIdentifiers?: readonly string[]
): string {
  const digest = extractAllowlistedDigest(manifest, output, allowedIdentifiers);
  const body = neutralizeUserText(JSON.stringify(digest));
  return `<data type="tool_output" tool="${manifest.name}" version="${manifest.version}" dataClass="${manifest.dataClass}">\n${body}\n</data>`;
}

export function summarizeManifest<I, O>(m: ToolManifest<I, O>): ToolManifestSummary {
  return {
    name: m.name,
    version: m.version,
    family: m.family,
    priority: m.priority,
    purpose: m.purpose,
    permissions: [...m.permissions],
    risk: m.risk,
    approval: m.approval,
    idempotency: m.idempotency,
    timeoutMs: m.timeoutMs,
    retry: { max: m.retry.max, on: [...m.retry.on] },
    dataClass: m.dataClass,
    digestFields: [...m.digestFields],
    audit: { action: m.audit.action, fields: [...m.audit.fields] },
    failure: { userMessage: m.failure.userMessage, recoverable: m.failure.recoverable }
  };
}
