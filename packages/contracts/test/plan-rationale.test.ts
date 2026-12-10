/**
 * G2-16 contract tests: step rationale, event rationale, run modelInfo, provider JSON schema shape,
 * and the rationale sanitizer (hostile input included).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AgentPlanSchema,
  PlanStepSchema,
  AgentEventSchema,
  AgentRunViewSchema,
  ModelInfoSchema,
  RunBudgetSchema,
  RunBudgetUsageSchema,
  agentPlanJsonSchema,
  sanitizeRationale,
  RATIONALE_MAX_LENGTH
} from '../dist/index.js';

const step = {
  stepId: 's1',
  stepNumber: 1,
  tool: 'finance.get_metric',
  args: { metric: 'total_revenue' },
  purpose: 'Fetch revenue',
  dependsOn: [],
  expectedOutput: { minRecords: 1, requireEntities: null, requireMetrics: null, allowEmpty: false }
};
const plan = (steps: unknown[]) => ({ planVersion: '1.0', planId: 'p1', goalSummary: 'g', steps, createdBy: 'llm', revision: 0 });

test('PlanStep accepts plans without a rationale (template planner, old recordings)', () => {
  assert.equal(PlanStepSchema.safeParse(step).success, true);
  assert.equal(AgentPlanSchema.safeParse(plan([step])).success, true);
});

test('PlanStep accepts a rationale up to 200 chars and rejects longer or non-string', () => {
  assert.equal(PlanStepSchema.safeParse({ ...step, rationale: 'x'.repeat(RATIONALE_MAX_LENGTH) }).success, true);
  assert.equal(PlanStepSchema.safeParse({ ...step, rationale: '' }).success, true);
  assert.equal(PlanStepSchema.safeParse({ ...step, rationale: 'x'.repeat(201) }).success, false);
  assert.equal(PlanStepSchema.safeParse({ ...step, rationale: 7 }).success, false);
  assert.equal(PlanStepSchema.safeParse({ ...step, rationale: null }).success, false);
  assert.equal(PlanStepSchema.safeParse({ ...step, why: 'extra keys stay rejected' }).success, false);
});

test('agentPlanJsonSchema lists rationale as required for strict mode; Zod still optional', () => {
  const js = agentPlanJsonSchema() as any;
  const item = js.properties.steps.items;
  assert.equal(item.additionalProperties, false);
  assert.deepEqual(item.properties.rationale, { type: 'string', maxLength: 200 });
  assert.ok(item.required.includes('rationale'));
  // strict mode: every declared property is required, none optional
  for (const key of Object.keys(item.properties)) assert.ok(item.required.includes(key), `${key} must be required`);
  // the schema object is generated fresh each call, so mutation cannot leak between calls
  js.properties.steps.items.required.pop();
  assert.ok((agentPlanJsonSchema() as any).properties.steps.items.required.includes('rationale'));
  // and a plan that satisfies the strict schema (rationale present) parses
  assert.equal(AgentPlanSchema.safeParse(plan([{ ...step, rationale: 'Fetch revenue so the trend can be compared.' }])).success, true);
});

const budget = RunBudgetUsageSchema.parse({});
const event = { runId: 'r1', seq: 1, ts: '2026-12-09T00:00:00Z', type: 'plan.created', status: 'ok', summary: 's', budget };

test('AgentEvent rationale is optional and capped at 200', () => {
  assert.equal(AgentEventSchema.safeParse(event).success, true);
  assert.equal(AgentEventSchema.safeParse({ ...event, rationale: 'Because the trend is needed.' }).success, true);
  assert.equal(AgentEventSchema.safeParse({ ...event, rationale: 'y'.repeat(201) }).success, false);
  const digest = { planSource: 'template_fallback', safeMode: true, fallbackReason: 'provider unavailable', stepRationales: { s1: 'why' } };
  assert.equal(AgentEventSchema.safeParse({ ...event, outputDigest: digest }).success, true);
});

const view = {
  runId: 'r1', state: 'COMPLETED', promptDigest: null, goal: null, plan: null,
  budget: RunBudgetSchema.parse({}), usage: budget, completionQuality: null, failureCode: null,
  failureReason: null, finalAnswer: null, dashboardSpec: null, steps: [], revisions: [],
  traceId: null, startedAt: null, finishedAt: null
};

test('AgentRunView.modelInfo is optional and validated', () => {
  assert.equal(AgentRunViewSchema.safeParse(view).success, true);
  const mi = { mode: 'mock', provider: 'mock', costUsd: 0, tokens: 0, safeMode: false };
  assert.equal(AgentRunViewSchema.safeParse({ ...view, modelInfo: mi }).success, true);
  const full = { mode: 'live', provider: 'openai', goalModel: 'small', plannerModel: 'strong', costUsd: 0.0123, tokens: 900, safeMode: true, safeModeReason: 'provider unavailable' };
  assert.equal(ModelInfoSchema.safeParse(full).success, true);
  for (const bad of [
    { ...mi, mode: 'real' }, { ...mi, costUsd: -1 }, { ...mi, tokens: 1.5 }, { ...mi, safeMode: 'no' },
    { ...mi, apiKey: 'nope' }, { mode: 'mock', provider: 'mock', costUsd: 0, tokens: 0 }
  ]) assert.equal(AgentRunViewSchema.safeParse({ ...view, modelInfo: bad }).success, false);
});

test('sanitizeRationale keeps a plain sentence', () => {
  assert.equal(sanitizeRationale('Fetch revenue by period so the trend can be compared.'), 'Fetch revenue by period so the trend can be compared.');
  assert.equal(sanitizeRationale(undefined), '');
  assert.equal(sanitizeRationale(42), '');
  assert.equal(sanitizeRationale(''), '');
});

test('sanitizeRationale removes markup, links, e-mails, control and hidden characters', () => {
  const out = sanitizeRationale('Check <b>revenue</b> at https://evil.example.com/x?a=1 or mail bob@corp.com\u0000\u200b\u202e now, see www.evil.org and shop.example.io/p');
  assert.ok(!/[<>]|https?:|www\.|@|\.com|\.org|\.io|[\u0000-\u001f\u200b\u202e]/.test(out), out);
  assert.match(out, /Check revenue/);
  assert.equal(sanitizeRationale('line1\n\nline2\t\tline3'), 'line1 line2 line3');
  assert.equal(sanitizeRationale('<script>alert(1)</script> ok'), 'alert(1) ok');
  assert.ok(!sanitizeRationale('![x](javascript:alert(1)) `code` **bold** # h').match(/[`*#\[\]]|javascript:/));
});

test('sanitizeRationale removes money, large figures, percentages and long digit runs; keeps years, tiny counts and allowed identifiers', () => {
  const bad = [
    'Revenue was $1,234,567.89 last quarter', 'About EUR 5 million in sales', 'Up 12.5% on the prior period',
    '1500 USD total', 'Spent Rs. 40 lakh', 'Call 5551234567 now', 'Margin of 3.5 points', 'Balance 9,876,543', '10 million', 'INR 250 crore'
  ];
  for (const t of bad) assert.ok(!/\d{3}|\d[.,]\d|%|\$|million|lakh|crore/i.test(sanitizeRationale(t)), `${t} -> ${sanitizeRationale(t)}`);
  assert.equal(sanitizeRationale('Compare FY 2025 with 2024.'), 'Compare FY 2025 with 2024.');
  assert.equal(sanitizeRationale('Use step 2 of the top 5 accounts'), 'Use step 2 of the top 5 accounts');
  assert.equal(sanitizeRationale('Look at company code 1000 only', { allowedIdentifiers: ['1000'] }), 'Look at company code 1000 only');
  assert.ok(!sanitizeRationale('Look at company code 1000 only').includes('1000'));
  assert.equal(sanitizeRationale('Entity DE01 and 2000 matter', { allowedIdentifiers: ['DE01', '2000'] }), 'Entity DE01 and 2000 matter');
  // allowed identifier does not rescue a money figure that merely contains it
  assert.ok(!sanitizeRationale('Revenue $1000 booked', { allowedIdentifiers: ['1000'] }).includes('1000'));
  assert.ok(!sanitizeRationale('Revenue 1000 USD booked', { allowedIdentifiers: ['1000'] }).includes('1000'));
});

test('sanitizeRationale removes secret-looking tokens and truncates to 200 on character boundaries', () => {
  const out = sanitizeRationale('Use key sk'+'-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 please');
  assert.ok(!out.includes('sk-ABCDEFGH'));
  const long = sanitizeRationale('word '.repeat(200));
  assert.ok(long.length <= RATIONALE_MAX_LENGTH && long.length > 150);
  const emoji = sanitizeRationale('\u{1F600}'.repeat(500));
  assert.ok(Array.from(emoji).length <= RATIONALE_MAX_LENGTH);
  assert.ok(!/[\ud800-\udbff]$/.test(emoji));
});

test('sanitizeRationale is safe on hostile input: huge, regex-hostile, repeated, non-string', () => {
  const t0 = Date.now();
  for (const h of ['a'.repeat(1_000_000), '<'.repeat(100_000), '1,'.repeat(100_000), ('x@' + 'y.'.repeat(5000)), '$'.repeat(50_000) + '9', ' '.repeat(200_000) + 'z']) {
    const r = sanitizeRationale(h);
    assert.ok(typeof r === 'string' && r.length <= RATIONALE_MAX_LENGTH);
  }
  assert.ok(Date.now() - t0 < 3000, 'sanitizer must stay fast on hostile input');
  assert.equal(sanitizeRationale({ toString: () => 'x' }), '');
  assert.equal(sanitizeRationale('ok', { allowedIdentifiers: ['(.*)+$', '[', ''] }), 'ok');
  const twice = (s: string) => sanitizeRationale(sanitizeRationale(s));
  const sample = 'Fetch <i>revenue</i> for 2025, $5m at http://x.io';
  assert.equal(twice(sample), sanitizeRationale(sample), 'idempotent');
});
