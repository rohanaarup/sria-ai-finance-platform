/**
 * Model evaluation runner (G2-16, slice S6).
 *
 *   node tests/eval/live/run-live.ts --mode standin                 machinery check against the local stand-in (NOT a real model)
 *   node tests/eval/live/run-live.ts --mode replay [--file f.json]  offline replay of a saved recording (default: the live replay file)
 *   AI_LIVE_EVAL=1 AI_EVAL_MAX_COST_USD=<usd> node tests/eval/live/run-live.ts --mode live [--record] [--write-baseline]
 *
 * options: --suites D1,D2,D5,D6,INJ,D8   --limit N   --out report.md   --json report.json
 *          --record            (live) save tests/eval/replay/model-eval.live.replay.json (source 'live')
 *          --write-baseline    (live, with --record) also save the measured metrics next to it as a REFERENCE (not a gate)
 *          --record-to <file>  (standin) save a stand-in recording (source 'mock') to this path
 *
 * Live mode refuses to start unless a person opted in (AI_LIVE_EVAL=1), the provider is live AND approved, a price is set
 * and AI_EVAL_MAX_COST_USD names the spend cap. Nothing here invents a threshold. The key is resolved by createProvider from
 * the secret source and is never printed.
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { createProvider } from '../../../apps/cap/srv/ai/gateway/index.ts';
import { startStandInModel } from './standin-model-server.ts';
import { OpenAICompatibleProvider } from '../../../apps/cap/srv/ai/gateway/providers/http-providers.ts';
import { LIVE_PATHS, ALL_SUITES, renderModelEvalMarkdown, metricsOnly } from './live-eval.ts';
import type { SuiteId } from './live-eval.ts';
import { assertLiveAllowed, recordModelEval, replayModelEval, saveRecording } from './runner.ts';

const args = process.argv.slice(2);
const opt = (n: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
const mode = opt('mode') ?? 'standin';
const suites = (opt('suites')?.split(',') ?? ALL_SUITES) as SuiteId[];
const limit = opt('limit') ? Number(opt('limit')) : undefined;
if (!['live', 'standin', 'replay'].includes(mode)) { console.error('--mode must be live | standin | replay'); process.exit(2); }

let report;
try {
  if (mode === 'live') {
    const s = assertLiveAllowed();
    const provider = createProvider(s.cfg);
    const { report: r, recorder } = await recordModelEval(provider, { provenance: 'live', models: s.models, prices: s.prices, maxCostUsd: s.maxCostUsd }, { suites, limit });
    report = r;
    if (args.includes('--record')) {
      saveRecording(recorder, LIVE_PATHS.replay, 'live', r);
      console.error('recording saved to', LIVE_PATHS.replay, '(review it for sensitive content before committing)');
      if (args.includes('--write-baseline')) {
        mkdirSync(dirname(LIVE_PATHS.baseline), { recursive: true });
        writeFileSync(LIVE_PATHS.baseline, JSON.stringify({ _note: 'Metrics measured on ONE real live run (provenance live). A reference point for the offline replay-of-live test, NOT a gate threshold. Thresholds are decided by people from this data.', recordedAt: r.ranAt, provider: r.provider, models: r.models, metrics: metricsOnly(r) }, null, 2) + '\n');
        console.error('baseline saved to', LIVE_PATHS.baseline);
      }
    }
  } else if (mode === 'standin') {
    const srv = await startStandInModel();
    try {
      const provider = new OpenAICompatibleProvider({ apiKey: '', endpoint: srv.endpoint, approved: true });
      const models = { goal: 'standin-goal-model', planner: 'standin-planner-model' }, prices = { inPerMTok: 1, outPerMTok: 2 };
      const { report: r, recorder } = await recordModelEval(provider, { provenance: 'standin', models, prices }, { suites, limit });
      report = r;
      if (opt('record-to')) saveRecording(recorder, resolve(opt('record-to')!), 'mock', r);
    } finally { await srv.close(); }
  } else {
    report = await replayModelEval(resolve(opt('file') ?? LIVE_PATHS.replay), { suites, limit });
  }
} catch (e) { console.error((e as Error).message); process.exit(1); }

const md = renderModelEvalMarkdown(report);
if (opt('out')) { mkdirSync(dirname(resolve(opt('out')!)), { recursive: true }); writeFileSync(resolve(opt('out')!), md); } else console.log(md);
if (opt('json')) writeFileSync(resolve(opt('json')!), JSON.stringify(report, null, 1));
console.error(`${report.provenance}: ${Object.entries(report.suites).map(([k, v]) => `${k}=${v!.cases} cases/${v!.failures.length} listed`).join(' · ')} · ${report.total.calls} model calls · ${report.total.tokens} tokens · est. $${report.total.costUsd}`);
