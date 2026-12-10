/**
 * G2-16 frontend: MOCK/REPLAY/LIVE badge, cost wording, safe-mode banner, step 'why',
 * cost-cap failure notice. Pure view-model tests plus real server-side renders of the
 * components (bundled with esbuild) so hostile strings are proven to stay inert text.
 *
 * Fixtures are hand-written stand-ins; no real model or provider is involved.
 */
import { strict as assert } from 'node:assert';
import { before, describe, it } from 'node:test';
import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AgentEvent, AgentRunView, ModelInfo, PlanPreviewView } from '@sria/contracts';

process.env.NODE_ENV = 'test';

import {
  cleanRationale,
  collectStepRationales,
  deriveFailureNotice,
  deriveModelBadge,
  deriveSafeModeBanner,
  formatRunCost,
  formatTokenCount,
} from '../src/components/agent/workspace-format.ts';

const WEB_ROOT = resolve(fileURLToPath(import.meta.url), '..', '..');

function info(over: Partial<ModelInfo> = {}): ModelInfo {
  return {
    mode: 'live',
    provider: 'openai',
    goalModel: 'standin-goal-1',
    plannerModel: 'standin-planner-1',
    costUsd: 0.0123,
    tokens: 4321,
    safeMode: false,
    ...over,
  };
}

function ev(over: Partial<AgentEvent> & Pick<AgentEvent, 'seq' | 'type'>): AgentEvent {
  return {
    runId: 'run-x',
    ts: '2026-12-09T10:00:00.000Z',
    status: 'PLANNING',
    summary: 's',
    evidenceRefs: [],
    budget: { steps: 0, toolCalls: 0, replans: 0, modelCalls: 0, tokens: 0, elapsedMs: 0 },
    visibility: 'user',
    ...over,
  } as AgentEvent;
}

describe('G2-16 formatters', () => {
  it('formats tokens and handles junk', () => {
    assert.equal(formatTokenCount(4321), '4,321 tokens');
    assert.equal(formatTokenCount(1), '1 token');
    assert.equal(formatTokenCount(0), '0 tokens');
    assert.equal(formatTokenCount(-5), 'unavailable');
    assert.equal(formatTokenCount(Number.NaN), 'unavailable');
    assert.equal(formatTokenCount(undefined), 'unavailable');
  });

  it('cost wording is an estimate and honest about zero', () => {
    assert.equal(formatRunCost(0.0123, 'live', 4000), '$0.0123 est.');
    assert.equal(formatRunCost(1.5, 'live', 4000), '$1.50 est.');
    assert.equal(formatRunCost(0.00001, 'live', 10), '<$0.0001 est.');
    // zero on live with tokens used: no price configured, never "$0.00 spent"
    assert.equal(formatRunCost(0, 'live', 900), 'no price configured (cost not estimated)');
    assert.equal(formatRunCost(0, 'live', 0), '$0.00 est.');
    assert.equal(formatRunCost(0, 'mock', 0), '$0.00 (no billed model call)');
    assert.equal(formatRunCost(0, 'replay', 500), '$0.00 (no billed model call)');
    assert.equal(formatRunCost(-1, 'live'), 'cost unavailable');
    assert.equal(formatRunCost(Number.NaN, 'live'), 'cost unavailable');
    assert.equal(formatRunCost('1' as unknown, 'live'), 'cost unavailable');
  });
});

describe('G2-16 model badge view-model', () => {
  it('shows distinct labels for mock, replay and live', () => {
    const mock = deriveModelBadge({ modelInfo: info({ mode: 'mock', provider: 'mock', costUsd: 0, tokens: 0 }) });
    const replay = deriveModelBadge({ modelInfo: info({ mode: 'replay', provider: 'replay', costUsd: 0 }) });
    const live = deriveModelBadge({ modelInfo: info() });
    assert.deepEqual([mock.label, replay.label, live.label], ['MOCK', 'REPLAY', 'LIVE']);
    assert.match(mock.description, /No real AI model was called/);
    assert.match(replay.description, /No real AI model was called/);
    assert.doesNotMatch(mock.description, /real AI model was called for this run/);
    assert.match(live.description, /real AI model was called/);
    assert.equal(live.provider, 'openai');
    assert.equal(live.goalModel, 'standin-goal-1');
    assert.equal(live.plannerModel, 'standin-planner-1');
    assert.equal(live.costText, '$0.0123 est.');
    assert.equal(live.tokensText, '4,321 tokens');
    assert.match(live.ariaLabel, /LIVE run, provider openai/);
    assert.match(live.ariaLabel, /cost \$0\.0123 est\./);
  });

  it('absent modelInfo never looks live', () => {
    for (const run of [null, undefined, {}, { modelInfo: undefined }]) {
      const v = deriveModelBadge(run as any);
      assert.equal(v.mode, 'unknown');
      assert.equal(v.label, 'MODEL NOT RECORDED');
      assert.equal(v.costText, null);
      assert.equal(v.provider, null);
      assert.match(v.description, /Do not assume it used a live model/);
    }
  });

  it('an unexpected mode value degrades to unknown, not live', () => {
    const v = deriveModelBadge({ modelInfo: { ...info(), mode: 'surprise' as any } });
    assert.equal(v.mode, 'unknown');
    assert.equal(v.label, 'MODEL NOT RECORDED');
  });

  it('omits missing optional model names and cleans hostile provider text', () => {
    const v = deriveModelBadge({
      modelInfo: info({ goalModel: undefined, plannerModel: undefined, provider: 'op\u202Eenai\u0000  x' }),
    });
    assert.equal(v.goalModel, null);
    assert.equal(v.plannerModel, null);
    assert.equal(v.provider, 'op enai x');
  });
});

describe('G2-16 safe-mode banner view-model', () => {
  it('is null when safeMode is false or no info', () => {
    assert.equal(deriveSafeModeBanner({ modelInfo: info() }), null);
    assert.equal(deriveSafeModeBanner(null), null);
    assert.equal(deriveSafeModeBanner({}), null);
  });

  it('words the reason in plain language', () => {
    const b = deriveSafeModeBanner({ modelInfo: info({ safeMode: true, safeModeReason: 'provider rate limited.' }) })!;
    assert.equal(
      b.message,
      'The model was unavailable (provider rate limited). A standard, rule-based plan was used instead.'
    );
  });

  it('works without a reason', () => {
    const b = deriveSafeModeBanner({ modelInfo: info({ safeMode: true }) })!;
    assert.equal(b.message, 'The model was unavailable. A standard, rule-based plan was used instead.');
    assert.equal(b.reason, null);
  });

  it('falls back to the plan.created digest only while modelInfo is absent', () => {
    const events = [
      ev({
        seq: 1,
        type: 'plan.created',
        outputDigest: { planSource: 'template_fallback', safeMode: true, fallbackReason: 'timeout' },
      }),
    ];
    assert.match(deriveSafeModeBanner({}, events)!.message, /\(timeout\)/);
    // modelInfo present and says no safe mode: it wins over the event digest
    assert.equal(deriveSafeModeBanner({ modelInfo: info({ safeMode: false }) }, events), null);
  });
});

describe('G2-16 step rationale collection', () => {
  it('merges plan, digest and events with events winning, and drops empties', () => {
    const run = {
      plan: {
        steps: [
          { stepId: 's1', rationale: 'from plan' },
          { stepId: 's2', rationale: 'plan two' },
          { stepId: 's3' },
        ],
      },
    };
    const events = [
      ev({ seq: 1, type: 'plan.created', outputDigest: { stepRationales: { s2: 'from digest', s4: '   ' } } }),
      ev({ seq: 2, type: 'step.started', stepId: 's1', rationale: 'from event' }),
    ];
    const m = collectStepRationales(run, events);
    assert.equal(m.get('s1'), 'from event');
    assert.equal(m.get('s2'), 'from digest');
    assert.equal(m.has('s3'), false);
    assert.equal(m.has('s4'), false);
  });

  it('tolerates a missing or malformed plan', () => {
    assert.equal(collectStepRationales(null, undefined).size, 0);
    assert.equal(collectStepRationales({ plan: { steps: 'nope' } } as any, []).size, 0);
    assert.equal(collectStepRationales({ plan: null }, [ev({ seq: 1, type: 'plan.created', outputDigest: { stepRationales: [1] } })]).size, 0);
  });

  it('cleanRationale keeps hostile markup as text but strips control and bidi characters and caps length', () => {
    assert.equal(cleanRationale('<img src=x onerror=alert(1)>'), '<img src=x onerror=alert(1)>');
    assert.equal(cleanRationale('a\u202Eb\u200Bc\u0007d\n\ne'), 'a b c d e');
    assert.equal(Array.from(cleanRationale('x'.repeat(500))).length, 200);
    assert.equal(cleanRationale(42), '');
    assert.equal(cleanRationale(undefined), '');
  });
});

describe('G2-16 failure notice (cost-cap and other stops)', () => {
  it('surfaces the readable cost-cap reason with a limit hint', () => {
    const n = deriveFailureNotice({
      state: 'FAILED',
      failureCode: 'BUDGET_TOKENS',
      failureReason: 'Run stopped: the per-run cost cap of $0.05 est. was reached.',
    })!;
    assert.equal(n.title, 'Failure Code: BUDGET_TOKENS');
    assert.match(n.reason, /per-run cost cap/);
    assert.match(n.hint!, /usage or cost limit/);
  });

  it('detects a cost-cap reason even with a generic code, and has no hint for ordinary errors', () => {
    assert.ok(deriveFailureNotice({ state: 'FAILED', failureCode: 'MODEL_ERROR', failureReason: 'Tenant cost limit exceeded' })!.hint);
    assert.equal(deriveFailureNotice({ state: 'FAILED', failureCode: 'TOOL_ERROR', failureReason: 'tool failed' })!.hint, null);
  });

  it('is null for running or reason-less runs, and titles a code-less cancel', () => {
    assert.equal(deriveFailureNotice({ state: 'ACTING', failureCode: null, failureReason: 'x' }), null);
    assert.equal(deriveFailureNotice({ state: 'FAILED', failureCode: null, failureReason: null }), null);
    assert.equal(deriveFailureNotice({ state: 'CANCELLED', failureCode: null, failureReason: 'by user' })!.title, 'Run Terminated');
  });
});

describe('G2-16 rendered components (react-dom/server over an esbuild bundle)', () => {
  let R: any;

  before(async () => {
    const esbuild = await import('esbuild');
    const dir = mkdtempSync(join(tmpdir(), 'sria-web-render-'));
    const out = join(dir, 'bundle.cjs');
    await esbuild.build({
      entryPoints: [join(WEB_ROOT, 'test', 'helpers', 'render-entry.ts')],
      outfile: out,
      bundle: true,
      platform: 'node',
      format: 'cjs',
      jsx: 'automatic',
      logLevel: 'silent',
      absWorkingDir: WEB_ROOT,
    });
    R = createRequire(import.meta.url)(out);
  });

  const html = (node: unknown): string => R.renderToStaticMarkup(node);
  const h = (...a: unknown[]) => (R.createElement as (...x: unknown[]) => unknown)(...a);

  it('renders MOCK, REPLAY and LIVE with different labels and shape classes', () => {
    const mock = html(h(R.ModelBadge, { run: { modelInfo: info({ mode: 'mock', provider: 'mock', costUsd: 0, tokens: 0, goalModel: undefined, plannerModel: undefined }) } }));
    const replay = html(h(R.ModelBadge, { run: { modelInfo: info({ mode: 'replay', provider: 'replay', costUsd: 0 }) } }));
    const live = html(h(R.ModelBadge, { run: { modelInfo: info() } }));
    assert.match(mock, /data-model-mode="mock"/);
    assert.match(mock, />MOCK</);
    assert.match(mock, /sria-model-badge--mock/);
    assert.match(mock, /no billed model call/);
    assert.match(replay, /data-model-mode="replay"/);
    assert.match(replay, />REPLAY</);
    assert.match(live, /data-model-mode="live"/);
    assert.match(live, />LIVE</);
    assert.match(live, /sria-model-badge--live/);
    assert.match(live, /Provider: <strong>openai<\/strong>/);
    assert.match(live, /Goal model: standin-goal-1/);
    assert.match(live, /Planner model: standin-planner-1/);
    assert.match(live, /Run cost: \$0\.0123 est\./);
    assert.match(live, /4,321 tokens/);
    assert.match(live, /role="group"/);
    assert.match(live, /aria-label="LIVE run, provider openai/);
    assert.doesNotMatch(mock, />LIVE</);
    assert.doesNotMatch(replay, />LIVE</);
  });

  it('renders an honest neutral badge for an old run with no modelInfo', () => {
    const out = html(h(R.ModelBadge, { run: {} }));
    assert.match(out, /data-model-mode="unknown"/);
    assert.match(out, /MODEL NOT RECORDED/);
    assert.doesNotMatch(out, />LIVE</);
    assert.doesNotMatch(out, /Run cost/);
  });

  it('shows the live no-price case in words', () => {
    const out = html(h(R.ModelBadge, { run: { modelInfo: info({ costUsd: 0, tokens: 900 }) } }));
    assert.match(out, /no price configured \(cost not estimated\)/);
  });

  it('safe-mode banner is a polite status region with plain wording and escapes hostile reasons', () => {
    const out = html(
      h(R.SafeModeBanner, { run: { modelInfo: info({ safeMode: true, safeModeReason: '<script>alert(1)</script>' }) } })
    );
    assert.match(out, /role="status"/);
    assert.match(out, /aria-live="polite"/);
    assert.match(out, /Safe mode\./);
    assert.match(out, /A standard, rule-based plan was used instead\./);
    assert.doesNotMatch(out, /<script>/);
    assert.match(out, /&lt;script&gt;/);
    assert.equal(html(h(R.SafeModeBanner, { run: { modelInfo: info() } })), '');
    assert.equal(html(h(R.SafeModeBanner, { run: {} })), '');
  });

  it('rationale renders as escaped text with an accessible label, and nothing when empty', () => {
    const hostile = cleanRationale('<img src=x onerror=alert(1)> and <b>bold</b>');
    const out = html(h(R.StepRationale, { text: hostile, stepLabel: 'step 1, get_revenue' }));
    assert.doesNotMatch(out, /<img/);
    assert.doesNotMatch(out, /<b>/);
    assert.match(out, /&lt;img src=x onerror=alert\(1\)&gt;/);
    assert.match(out, /aria-label="Why this step \(step 1, get_revenue\)"/);
    assert.equal(html(h(R.StepRationale, { text: null })), '');
    assert.equal(html(h(R.StepRationale, { text: '' })), '');
  });

  it('step card shows the why line when given and renders cleanly without it', () => {
    const step = {
      stepId: 's1', stepNumber: 1, revision: 0, tool: 'get_revenue', purpose: 'Fetch revenue',
      status: 'COMPLETED', attempt: 1, durationMs: 12, errorCode: null, errorMessage: null,
      verdict: null, verdictReason: null, outputDigest: null,
    };
    const withWhy = html(h(R.StepCard, { step, rationale: 'Revenue is needed for the comparison.' }));
    assert.match(withWhy, /data-testid="step-rationale"/);
    assert.match(withWhy, /Revenue is needed for the comparison\./);
    const without = html(h(R.StepCard, { step }));
    assert.doesNotMatch(without, /step-rationale/);
    assert.match(without, /Fetch revenue/);
    const hostile = html(h(R.StepCard, { step, rationale: '<img src=x onerror=alert(1)>' }));
    assert.doesNotMatch(hostile, /<img/);
  });

  it('plan preview shows per-step why when given and still renders for old runs', () => {
    const preview: PlanPreviewView = {
      required: false, reasonCode: null, reason: '', stepCount: 2, distinctEntities: ['1000'],
      metricsTouched: [], estimatedDurationMs: 1000, estimatedCostUsd: 0, whatChanges: ['Nothing changes.'],
      steps: [
        { stepId: 's1', stepNumber: 1, tool: 'get_revenue', purpose: 'Fetch revenue', risk: 'low', dataClass: 'aggregate', decision: 'ALLOW', reasonCode: 'LOW_RISK_READ' as any, entities: [], metrics: [], mutatesState: false, estimatedDurationMs: 100 },
        { stepId: 's2', stepNumber: 2, tool: 'compare', purpose: 'Compare', risk: 'low', dataClass: 'aggregate', decision: 'ALLOW', reasonCode: 'LOW_RISK_READ' as any, entities: [], metrics: [], mutatesState: false, estimatedDurationMs: 100 },
      ],
    };
    const rationales = new Map([['s1', '<b>Needed</b> first']]);
    const withWhy = html(h(R.PlanPreview, { runId: 'r1', preview, rationales }));
    assert.match(withWhy, /&lt;b&gt;Needed&lt;\/b&gt; first/);
    assert.doesNotMatch(withWhy, /<b>Needed/);
    assert.equal((withWhy.match(/data-testid="step-rationale"/g) ?? []).length, 1);
    const old = html(h(R.PlanPreview, { runId: 'r1', preview }));
    assert.doesNotMatch(old, /step-rationale/);
    assert.match(old, /Fetch revenue/);
  });

  it('failure notice is an alert that shows the cost-cap reason', () => {
    const out = html(
      h(R.RunFailureNotice, {
        run: { state: 'FAILED', failureCode: 'BUDGET_TOKENS', failureReason: 'Per-run cost cap reached <i>x</i>' },
      })
    );
    assert.match(out, /role="alert"/);
    assert.match(out, /Per-run cost cap reached &lt;i&gt;x&lt;\/i&gt;/);
    assert.match(out, /usage or cost limit/);
    assert.equal(html(h(R.RunFailureNotice, { run: { state: 'COMPLETED', failureCode: null, failureReason: null } })), '');
  });
});

describe('G2-16 no raw-HTML rendering in agent components', () => {
  it('no component under src/components/agent uses dangerouslySetInnerHTML or innerHTML', () => {
    const dir = join(WEB_ROOT, 'src', 'components', 'agent');
    for (const f of readdirSync(dir)) {
      const p = join(dir, f);
      if (!statSync(p).isFile() || !/\.(tsx|ts)$/.test(f)) continue;
      assert.doesNotMatch(readFileSync(p, 'utf8'), /dangerouslySetInnerHTML|\.innerHTML\s*=/, f);
    }
  });
});
