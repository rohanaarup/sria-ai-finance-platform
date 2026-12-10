/**
 * Server-Enforced Event & Run Visibility Projection (G2-09, §16, G2-09.4 & G2-09.5).
 *
 * Visibility levels:
 *  - `user`    (default / FinanceAnalyst): plan purposes, plain-language step status, evidence, answers
 *  - `details` (FinanceManager / RunApprover / TenantAdmin): adds redacted tool args, digests, policy decisions, contextUsed
 *  - `admin`   (TenantAdmin only): adds traceId, raw failureCode/errorCode, modelCalls, tokens, admin telemetry events
 *
 * Chain-of-thought keys (`chainOfThought`, `thought`, `reasoning`, `scratchpad`, etc.)
 * are NEVER stored or transmitted at ANY visibility level, including `admin`.
 */
import type { AgentEvent, AgentRunView, VisibilityLevel } from '@sria/contracts';

const VISIBILITY_RANK: Record<VisibilityLevel, number> = {
  user: 1,
  details: 2,
  admin: 3
};

export const DISALLOWED_COT_KEYS: ReadonlySet<string> = new Set([
  'chainofthought',
  'chain_of_thought',
  'thought',
  'thoughts',
  'reasoning',
  'internalmonologue',
  'internal_monologue',
  'scratchpad',
  'hiddenprompt',
  'hidden_prompt',
  'rawsystemprompt'
]);

const ADMIN_ONLY_DIGEST_KEYS = new Set([
  'traceId',
  'spanId',
  'promptVersion',
  'modelId',
  'modelCalls',
  'tokens',
  'costUsd',
  'diagnosticStack',
  'rawErrorCode'
]);

const DETAILS_ONLY_DIGEST_KEYS = new Set([
  'ruleId',
  'planId',
  'scopeExpanded',
  'diff',
  'fromIdempotencyCache'
]);

export function resolveMaxVisibility(roles: readonly string[]): VisibilityLevel {
  if (roles.includes('TenantAdmin')) return 'admin';
  if (roles.includes('FinanceManager') || roles.includes('RunApprover')) return 'details';
  return 'user';
}

export function clampVisibility(
  requested: VisibilityLevel | undefined | null,
  maxAllowed: VisibilityLevel
): VisibilityLevel {
  if (!requested) return maxAllowed;
  return VISIBILITY_RANK[requested] <= VISIBILITY_RANK[maxAllowed] ? requested : maxAllowed;
}

/**
 * Recursively scans an object for forbidden chain-of-thought keys (G2-09.5).
 * Returns any discovered key paths; empty array means clean.
 */
export function scanForChainOfThought(value: unknown, path = 'root', depth = 0): string[] {
  if (depth > 8 || value === null || value === undefined || typeof value !== 'object') {
    return [];
  }
  const findings: string[] = [];
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      findings.push(...scanForChainOfThought(value[i], `${path}[${i}]`, depth + 1));
    }
    return findings;
  }
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (DISALLOWED_COT_KEYS.has(k.toLowerCase())) {
      findings.push(`${path}.${k}`);
    }
    findings.push(...scanForChainOfThought(v, `${path}.${k}`, depth + 1));
  }
  return findings;
}

export function projectEventForVisibility(
  ev: AgentEvent,
  effective: VisibilityLevel
): AgentEvent | null {
  const evVis = (ev.visibility ?? 'user') as VisibilityLevel;
  if (VISIBILITY_RANK[evVis] > VISIBILITY_RANK[effective]) {
    return null;
  }

  let outputDigest = ev.outputDigest ? { ...ev.outputDigest } : undefined;
  if (outputDigest && effective !== 'admin') {
    for (const k of ADMIN_ONLY_DIGEST_KEYS) {
      delete outputDigest[k];
    }
    if (effective === 'user') {
      for (const k of DETAILS_ONLY_DIGEST_KEYS) {
        delete outputDigest[k];
      }
    }
    if (Object.keys(outputDigest).length === 0) {
      outputDigest = undefined;
    }
  }

  const budget =
    effective === 'admin'
      ? ev.budget
      : {
          ...ev.budget,
          modelCalls: 0,
          tokens: 0
        };

  return {
    ...ev,
    // Strip redacted tool args & low-level tool digest fields below `details`
    ...(effective === 'user'
      ? { tool: undefined }
      : ev.tool
        ? { tool: { ...ev.tool, argsRedacted: { ...ev.tool.argsRedacted } } }
        : {}),
    ...(outputDigest ? { outputDigest } : { outputDigest: undefined }),
    budget
  };
}

export function projectRunViewForVisibility(
  view: AgentRunView,
  effective: VisibilityLevel
): AgentRunView {
  if (effective === 'admin') {
    return {
      ...view,
      visibilityLevel: 'admin'
    };
  }

  const scrubbedUsage = {
    ...view.usage,
    modelCalls: 0,
    tokens: 0
  };

  const scrubbedSteps = view.steps.map((s) => ({
    ...s,
    // Raw technical error codes are Admin diagnostics only (§16)
    errorCode: null,
    outputDigest: effective === 'user' ? null : s.outputDigest
  }));

  // G2-16: which brain produced the run (mock / replay / live, provider, safe mode) stays visible to everyone so
  // environments are never confused; model names, token counts and the USD figure are admin diagnostics (like usage).
  const { goalModel: _g, plannerModel: _p, ...publicModelInfo } = view.modelInfo ?? ({} as NonNullable<AgentRunView['modelInfo']>);
  const scrubbedModelInfo = view.modelInfo ? { ...publicModelInfo, costUsd: 0, tokens: 0 } : undefined;

  return {
    ...view,
    visibilityLevel: effective,
    ...(scrubbedModelInfo ? { modelInfo: scrubbedModelInfo as NonNullable<AgentRunView['modelInfo']> } : {}),
    // Admin-only trace / diagnostic fields absent from both User and Details payloads
    traceId: null,
    failureCode: null,
    usage: scrubbedUsage,
    steps: scrubbedSteps,
    ...(effective === 'user' ? { policyDecisions: undefined } : {})
  };
}

