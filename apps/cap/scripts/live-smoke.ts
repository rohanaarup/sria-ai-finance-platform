/**
 * Live provider smoke check (G2-16): one harmless, non-financial prompt through the NORMAL gateway.
 *
 *   node apps/cap/scripts/live-smoke.ts
 *
 * It refuses to run unless configuration says live AND approved (the same gate the server uses). It prints ONLY:
 * status, provider, model, mode, input/output tokens, latency, cost estimate and error class. It never prints the key,
 * the prompt or the answer (it only confirms the answer was non-empty).
 *
 * HONESTY: this script reports what the configured endpoint answered. Pointed at a local stand-in server it proves the
 * wire path only. It is not evidence that any real model was reached unless the configured endpoint is a real provider.
 */
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { ConfigError, loadConfig } from '../srv/lib/config/app-config.ts';
import type { AppConfig } from '../srv/lib/config/app-config.ts';
import { createGateway, createProvider, LLMError } from '../srv/ai/gateway/index.ts';
import type { LLMGateway } from '../srv/ai/gateway/index.ts';

export interface SmokeDeps {
  env?: Record<string, string | undefined>;
  /** inject a validated config (tests); default is loadConfig(env) */
  cfg?: AppConfig;
  /** inject a gateway (tests); default is built from cfg with a freshly resolved provider (no database writes) */
  gateway?: LLMGateway;
}

export interface SmokeResult {
  status: 'OK' | 'FAIL';
  provider: string;
  model: string;
  mode: string;
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
  costEstimateUsd: number;
  /** LLMError code, 'CONFIG', 'NOT_LIVE', 'NOT_APPROVED', 'EMPTY_ANSWER' or 'UNKNOWN' */
  errorClass?: string;
  /** a clear, secret-free reason when status is FAIL */
  message?: string;
  answerNonEmpty: boolean;
}

const SMOKE_SYSTEM = 'This is a connectivity check. Follow the user instruction exactly.';
const SMOKE_PROMPT = 'Reply with the single word OK.';
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

const refusal = (cfg: Partial<AppConfig> | undefined, errorClass: string, message: string): SmokeResult => ({
  status: 'FAIL', provider: cfg?.aiProvider ?? 'unknown', model: cfg?.aiModels?.goal ?? cfg?.aiModel ?? 'unknown', mode: cfg?.aiMode ?? 'unknown',
  inputTokens: 0, outputTokens: 0, latencyMs: 0, costEstimateUsd: 0, errorClass, message, answerNonEmpty: false
});

export async function runLiveSmoke(deps: SmokeDeps = {}): Promise<SmokeResult> {
  const env = deps.env ?? process.env;
  let cfg: AppConfig;
  try { cfg = deps.cfg ?? loadConfig(env); }
  catch (e) {
    // ConfigError problems name settings, never values
    return refusal(undefined, 'CONFIG', e instanceof ConfigError ? e.problems.join(' | ') : 'The configuration could not be loaded.');
  }
  if (cfg.aiMode !== 'live') {
    return refusal(cfg, 'NOT_LIVE', `The configured AI provider is "${cfg.aiProvider}" (${cfg.aiMode}); the live smoke check only runs against a live provider. Nothing was called.`);
  }
  if (!cfg.aiApproved || !cfg.aiApproval.complete) {
    return refusal(cfg, 'NOT_APPROVED', `The live provider is not approved (AI_PROVIDER_APPROVED=${cfg.aiApproved}; approval record complete=${cfg.aiApproval.complete}). Nothing was called.`);
  }

  let gateway: LLMGateway;
  try { gateway = deps.gateway ?? createGateway(cfg, createProvider(cfg, env), false); }
  catch (e) {
    const code = e instanceof LLMError ? e.code : 'UNKNOWN';
    return refusal(cfg, code, e instanceof LLMError ? e.message : 'The provider could not be created.');
  }

  const base = { provider: gateway.providerName, mode: gateway.mode, model: gateway.modelFor('goal_understanding') };
  try {
    const r = await gateway.complete({
      task: 'goal_understanding', system: SMOKE_SYSTEM, promptId: 'live-smoke', promptVersion: '1', promptHash: sha(SMOKE_SYSTEM + SMOKE_PROMPT),
      messages: [{ role: 'user', content: SMOKE_PROMPT }], temperature: 0, maxOutputTokens: 16,
      context: { tenant: '__smoke__', userId: 'smoke', runId: `smoke-${Date.now()}` }
    });
    const nonEmpty = r.text.trim().length > 0;
    return {
      status: nonEmpty ? 'OK' : 'FAIL', ...base, model: r.usage.model, provider: r.usage.provider, mode: r.usage.mode,
      inputTokens: r.usage.inputTokens, outputTokens: r.usage.outputTokens, latencyMs: r.usage.latencyMs, costEstimateUsd: r.usage.costEstimateUsd,
      errorClass: nonEmpty ? undefined : 'EMPTY_ANSWER', message: nonEmpty ? undefined : 'The provider answered with empty text.', answerNonEmpty: nonEmpty
    };
  } catch (e) {
    const last = gateway.meter.records.at(-1);
    const code = e instanceof LLMError ? e.code : 'UNKNOWN';
    return {
      status: 'FAIL', ...base, inputTokens: last?.inputTokens ?? 0, outputTokens: last?.outputTokens ?? 0, latencyMs: last?.latencyMs ?? 0,
      costEstimateUsd: last?.costEstimateUsd ?? 0, errorClass: code,
      // LLMError messages are generic by design (no bodies, no keys); anything else is not echoed
      message: e instanceof LLMError ? e.message : 'The call failed for an unclassified reason.', answerNonEmpty: false
    };
  }
}

/** The only text the script prints. */
export function formatSmoke(r: SmokeResult): string {
  return [
    `status: ${r.status}`, `provider: ${r.provider}`, `model: ${r.model}`, `mode: ${r.mode}`,
    `input_tokens: ${r.inputTokens}`, `output_tokens: ${r.outputTokens}`, `latency_ms: ${r.latencyMs}`, `cost_estimate_usd: ${r.costEstimateUsd}`,
    `answer_non_empty: ${r.answerNonEmpty}`, ...(r.errorClass ? [`error_class: ${r.errorClass}`] : []), ...(r.message ? [`reason: ${r.message}`] : [])
  ].join('\n');
}

export async function main(): Promise<number> {
  const r = await runLiveSmoke();
  console.log(formatSmoke(r));
  return r.status === 'OK' ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then((code) => process.exit(code), () => { console.error('status: FAIL\nerror_class: UNKNOWN'); process.exit(1); });
}
