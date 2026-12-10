/**
 * Record / replay / live guard for the model evaluation (G2-16, slice S6).
 *
 *   recordModelEval   run any provider through RecordingProvider and save the answers (source 'live' for a real model,
 *                     'mock' for a stand-in: a stand-in recording can NEVER be labelled live and is refused at the live path)
 *   replayModelEval   run offline and deterministically from a saved file; provenance follows the file's source
 *   assertLiveAllowed the opt-in guard: AI_LIVE_EVAL=1, a live approved provider, prices and an explicit spend cap
 *
 * Replay keys are (prompt version, sha256 of everything the model would see), so a recording can never silently answer a
 * different question: a changed prompt, glossary or model gives REPLAY_MISS, which the report counts as a model failure.
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { RecordingProvider, ReplayProvider } from '../../../apps/cap/srv/ai/gateway/providers/replay-provider.ts';
import type { ReplayFile } from '../../../apps/cap/srv/ai/gateway/providers/replay-provider.ts';
import type { ProviderV2, ProviderRequest, ProviderResponse } from '../../../apps/cap/srv/ai/gateway/types.ts';
import { loadConfig } from '../../../apps/cap/srv/lib/config/app-config.ts';
import type { AppConfig } from '../../../apps/cap/srv/lib/config/app-config.ts';
import { buildEvalGateway, runModelEval, LIVE_PATHS } from './live-eval.ts';
import type { ModelEvalReport, Provenance, RunOptions } from './live-eval.ts';

// ── stable replay keys ───────────────────────────────────────────────────────────────────────
// The multi-turn (D8) goal prompt carries run-time values: the active run / dashboard UUIDs and 'pinnedAt' timestamps
// (and the gateway's redaction placeholders number differently when a UUID happens to contain digit-only groups). Those make
// two runs of the same case hash differently, so a recording could never be replayed. We normalise ONLY requests that contain
// such a value, and ONLY for the replay key (the real model still receives the exact text).
const PH = String.raw`\[[A-Z]+_\d+\]`;
// a UUID after redaction: hyphen-joined chunks that are hex or a placeholder (the redactor may swallow one or several digit-only groups)
const UUID = new RegExp(String.raw`(?<![\w-])(?:[0-9a-f]+|${PH})(?:-(?:[0-9a-f]+|${PH}))+(?![\w-])`, 'gi');
const TS = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?/g;
const PLACEHOLDER = /\[(AMOUNT|ID|EMAIL|PHONE|SECRET|CARD|IBAN)_\d+\]/g;
/** only requests that hold run-time state are normalised: the task-state data block (run / dashboard ids, pinnedAt) or any ISO timestamp */
const volatile = (t: string) => t.includes('<data label="task_state">') || new RegExp(TS.source).test(t);
const stable = (t: string) => t.replace(TS, '<ts>').replace(UUID, (m) => (/\d/.test(m) || m.includes('[') ? '<uuid>' : m)).replace(PLACEHOLDER, '[$1]');

/** The replay key for a request: the gateway's own hash, unless the request holds run-time values (then a normalised hash). */
export function stableInputHash(r: ProviderRequest): string {
  if (!r.messages.some((m) => volatile(m.content))) return r.inputHash;
  return createHash('sha256').update(JSON.stringify({ m: r.model, s: r.system, msg: r.messages.map((m) => ({ role: m.role, content: stable(m.content) })), sch: r.schema?.name ?? null, t: r.temperature, v: 'stable' })).digest('hex');
}

/** Wrap a provider so the request it passes on carries the stable key (put it OUTSIDE a RecordingProvider / ReplayProvider). */
export function withStableKeys(inner: ProviderV2): ProviderV2 {
  return { name: inner.name, mode: inner.mode, isAvailable: () => inner.isAvailable(), complete: (r: ProviderRequest, s: AbortSignal): Promise<ProviderResponse> => inner.complete({ ...r, inputHash: stableInputHash(r) }, s) };
}

export interface ReplayMeta { models: { goal: string; planner: string }; prices: { inPerMTok: number; outPerMTok: number }; provider: string; evalSchema: 'model-eval-v1' }
export type ModelReplayFile = ReplayFile & { meta: ReplayMeta };

export interface LiveSetup { cfg: AppConfig; models: { goal: string; planner: string }; prices: { inPerMTok: number; outPerMTok: number }; maxCostUsd: number }

/**
 * The opt-in guard. Returns the validated setup or throws an Error whose message says exactly what is missing.
 * It never reads or prints the key: the provider is created later by createProvider (secret source).
 */
export function assertLiveAllowed(env: Record<string, string | undefined> = process.env): LiveSetup {
  if (env['AI_LIVE_EVAL'] !== '1') throw new Error('Live evaluation is opt-in: set AI_LIVE_EVAL=1. Nothing was called.');
  const cfg = loadConfig(env);   // throws unless a live provider is configured AND approved (approval record complete)
  if (cfg.aiMode !== 'live') throw new Error(`Live evaluation needs a live provider (AI_RUNTIME_PROVIDER=openai|anthropic, approved). Current mode: ${cfg.aiMode}. Nothing was called.`);
  if (!cfg.aiApproved || !cfg.aiApproval.complete) throw new Error('The live provider is not approved (docs/ai/PROVIDER-APPROVAL.md must be complete and AI_PROVIDER_APPROVED=true). Nothing was called.');
  const { priceInPerMTok, priceOutPerMTok } = cfg.ai;
  if (!(priceInPerMTok > 0 || priceOutPerMTok > 0)) throw new Error('Set AI_PRICE_IN_PER_MTOK / AI_PRICE_OUT_PER_MTOK: without a price the USD spend cap cannot fire and cost per run cannot be estimated. Nothing was called.');
  const cap = Number(env['AI_EVAL_MAX_COST_USD']);
  if (!Number.isFinite(cap) || cap <= 0) throw new Error('Set AI_EVAL_MAX_COST_USD to the amount a person is willing to spend on this evaluation (no default is assumed). Nothing was called.');
  const goal = cfg.aiModels.goal ?? cfg.aiModel, planner = cfg.aiModels.planner ?? cfg.aiModel;
  if (!goal || !planner) throw new Error('No model is configured (AI_RUNTIME_MODEL).');
  return { cfg, models: { goal, planner }, prices: { inPerMTok: priceInPerMTok, outPerMTok: priceOutPerMTok }, maxCostUsd: cap };
}

export interface RecordResult { report: ModelEvalReport; recorder: RecordingProvider }

/** Run `provider` through a recorder. The caller decides whether to save (saveRecording) and where. */
export async function recordModelEval(provider: ProviderV2, meta: { provenance: Provenance; models: { goal: string; planner: string }; prices: { inPerMTok: number; outPerMTok: number }; maxCostUsd?: number }, o: RunOptions = {}): Promise<RecordResult> {
  const recorder = new RecordingProvider(provider);
  const seen: ProviderRequest[] = [];
  const gw = buildEvalGateway(withStableKeys(recorder), { models: meta.models, priceInPerMTok: meta.prices.inPerMTok, priceOutPerMTok: meta.prices.outPerMTok, maxCostUsd: meta.maxCostUsd, onRequest: (r) => seen.push(r) });
  const report = await runModelEval(gw, meta, { ...o, seen });
  report.provider = provider.name;   // the real provider's name, not 'recording(...)'
  return { report, recorder };
}

/** Save a recording with its evaluation meta. A stand-in recording (source 'mock') is refused at the live replay path. */
export function saveRecording(recorder: RecordingProvider, path: string, source: 'live' | 'mock', report: ModelEvalReport): void {
  if (source === 'mock' && resolve(path) === resolve(LIVE_PATHS.replay)) throw new Error('Refusing to write a stand-in/mock recording to the live replay path: that file must only ever hold a real live run.');
  const note = source === 'live'
    ? 'LIVE: recorded from a real approved model by tests/eval/live/run-live.ts. Review for sensitive content before committing (this repository is public). Answers only; requests are stored as hashes.'
    : 'STAND-IN, NOT A REAL MODEL: recorded from a local stand-in server backed by the deterministic mock. Proves the record/replay machinery only.';
  recorder.save(path, source, note);
  const file = JSON.parse(readFileSync(path, 'utf8')) as ModelReplayFile;
  file.meta = { models: report.models, prices: report.prices, provider: report.provider, evalSchema: 'model-eval-v1' };
  writeFileSync(path, JSON.stringify(file, null, 1) + '\n');
}

export function loadReplayFile(path: string): ModelReplayFile {
  const f = JSON.parse(readFileSync(path, 'utf8')) as ModelReplayFile;
  if (!f.meta?.models) throw new Error(`${path} has no evaluation meta (models/prices); re-record it with tests/eval/live/run-live.ts`);
  return f;
}

/** Offline, deterministic replay of a saved recording through the same gateway, planner and validators. */
export async function replayModelEval(path: string, o: RunOptions = {}): Promise<ModelEvalReport> {
  const f = loadReplayFile(path);
  const provider = new ReplayProvider(f);
  const seen: ProviderRequest[] = [];
  const gw = buildEvalGateway(withStableKeys(provider), { models: f.meta.models, priceInPerMTok: f.meta.prices.inPerMTok, priceOutPerMTok: f.meta.prices.outPerMTok, maxRetries: 0, onRequest: (r) => seen.push(r) });
  const provenance: Provenance = f.source === 'live' ? 'replay-of-live' : 'standin';
  return runModelEval(gw, { provenance, models: f.meta.models, prices: f.meta.prices }, { ...o, seen });
}
