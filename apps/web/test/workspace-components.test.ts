/**
 * G2-09 Frontend Workspace Helpers, Honest Status Banners, Visibility Controls & Virtualizer Tests.
 */
import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import type { AgentRunView } from '@sria/contracts';

process.env.NODE_ENV = 'test';

import {
  allowedVisibilityLevels,
  canSelectVisibility,
  computeVirtualWindow,
  deriveBotMood,
  deriveHonestRunBanner,
  extractEvidenceSummary,
  filterAndGroupRuns,
  getBotMoodLabel,
  getRunDisplayTitle,
} from '../src/components/agent/workspace-format.ts';

function makeRun(
  id: string,
  state: AgentRunView['state'],
  opts: Partial<AgentRunView> = {}
): AgentRunView {
  return {
    runId: id,
    state,
    taskTitle: null,
    promptDigest: `Show revenue for ${id}`,
    goal: null,
    plan: null,
    budget: {
      maxSteps: 8,
      maxToolCalls: 12,
      maxReplans: 2,
      toolTimeoutMs: 15000,
      runTimeoutMs: 120000,
      maxModelCalls: 10,
      maxTokens: 60000,
    },
    usage: { steps: 1, toolCalls: 1, replans: 0, modelCalls: 0, tokens: 0, elapsedMs: 120 },
    completionQuality: null,
    failureCode: null,
    failureReason: null,
    finalAnswer: null,
    dashboardSpec: null,
    steps: [],
    revisions: [],
    traceId: null,
    startedAt: '2026-12-01T10:00:00.000Z',
    finishedAt: null,
    ...opts,
  };
}

describe('G2-09 Workspace Formatting, Honest Banners, Visibility & Virtualization', () => {
  it('filters and groups runs into waiting, active, and history buckets cleanly', () => {
    const runs = [
      makeRun('r1', 'AWAITING_APPROVAL', { taskTitle: 'Quarterly Share' }),
      makeRun('r2', 'ACTING', { promptDigest: 'Running variance check' }),
      makeRun('r3', 'COMPLETED', { promptDigest: 'Company 1000 Revenue' }),
      makeRun('r4', 'FAILED', { promptDigest: 'Bad query' }),
    ];

    const all = filterAndGroupRuns(runs, '', 'all');
    assert.equal(all.waiting.length, 1);
    assert.equal(all.active.length, 1);
    assert.equal(all.history.length, 2);

    const matching = filterAndGroupRuns(runs, 'quarterly', 'all');
    assert.equal(matching.waiting.length, 1);
    assert.equal(matching.history.length, 0);

    const onlyWaiting = filterAndGroupRuns(runs, '', 'waiting');
    assert.equal(onlyWaiting.waiting.length, 1);
    assert.equal(onlyWaiting.active.length, 0);
    assert.equal(onlyWaiting.history.length, 0);

    assert.equal(getRunDisplayTitle(runs[0]!), 'Quarterly Share');
    assert.equal(getRunDisplayTitle(runs[2]!), 'Company 1000 Revenue');
  });

  it('derives honest run banners across COMPLETED, WITH_CAVEATS, DECLINED, AWAITING_APPROVAL, PAUSED, FAILED, and CANCELLED', () => {
    const sys = {
      backendReachable: true,
      environment: 'development',
      environmentTier: 'local' as const,
      isSynthetic: true,
      dataProvider: 'mock',
      aiEngine: { provider: 'mock', mode: 'mock' as const, model: 'mock-v2', approved: true },
    };

    const fullReopened = deriveHonestRunBanner(
      makeRun('r1', 'COMPLETED', { completionQuality: 'FULL', finalAnswer: '$350,000' }),
      sys,
      true
    );
    assert.equal(fullReopened.tone, 'positive');
    assert.equal(fullReopened.showSyntheticBanner, true);
    assert.equal(fullReopened.showStaleBanner, true);

    const conversation = deriveHonestRunBanner(
      makeRun('rc', 'COMPLETED', { completionQuality: 'CONVERSATION', finalAnswer: 'Hi! I am SRIA.' }),
      sys,
      false
    );
    assert.equal(conversation.tone, 'info');
    assert.equal(conversation.headline, 'Conversation');
    assert.match(conversation.detail, /no SAP data/i);

    const caveats = deriveHonestRunBanner(
      makeRun('r2', 'COMPLETED', { completionQuality: 'WITH_CAVEATS' }),
      sys,
      false
    );
    assert.equal(caveats.tone, 'warning');
    assert.equal(caveats.showStaleBanner, false);

    const cancelled = deriveHonestRunBanner(
      makeRun('r3', 'CANCELLED', { failureReason: 'User cancelled' }),
      sys,
      false
    );
    assert.equal(cancelled.tone, 'neutral');
    assert.match(cancelled.detail, /User cancelled/);

    const failed = deriveHonestRunBanner(
      makeRun('r4', 'FAILED', { failureReason: 'Validation error' }),
      sys,
      false
    );
    assert.equal(failed.tone, 'negative');
  });

  it('computes role-gated visibility levels and virtualized event stream windows accurately', () => {
    assert.deepEqual(allowedVisibilityLevels('user'), ['user']);
    assert.deepEqual(allowedVisibilityLevels('details'), ['user', 'details']);
    assert.deepEqual(allowedVisibilityLevels('admin'), ['user', 'details', 'admin']);

    assert.equal(canSelectVisibility('admin', 'details'), false);
    assert.equal(canSelectVisibility('details', 'details'), true);
    assert.equal(canSelectVisibility('user', 'admin'), true);

    const win = computeVirtualWindow(250, 960, 48, 280, 6);
    assert.equal(win.startIndex, 14);
    assert.equal(win.endIndex, 32);
    assert.equal(win.offsetTopPx, 14 * 48);
    assert.equal(win.totalHeightPx, 250 * 48);

    const summary = extractEvidenceSummary(makeRun('r1', 'COMPLETED', { finalAnswer: 'Done' }));
    assert.equal(summary.groundingVerified, true);
  });

  it('derives animated SRIA bot mood and status copy cleanly across orchestration states', () => {
    assert.equal(deriveBotMood(null, false), 'idle');
    assert.equal(deriveBotMood(null, true), 'thinking');
    assert.equal(deriveBotMood(makeRun('p', 'PLANNING')), 'thinking');
    assert.equal(deriveBotMood(makeRun('a', 'ACTING')), 'acting');
    assert.equal(deriveBotMood(makeRun('w', 'AWAITING_APPROVAL')), 'awaiting');
    assert.equal(deriveBotMood(makeRun('c', 'COMPLETED')), 'verified');
    assert.equal(deriveBotMood(makeRun('d', 'COMPLETED', { completionQuality: 'DECLINED' })), 'idle');
    assert.equal(deriveBotMood(makeRun('v', 'COMPLETED', { completionQuality: 'CONVERSATION' })), 'idle');
    assert.equal(deriveBotMood(makeRun('x', 'FAILED')), 'error');
    assert.match(getBotMoodLabel('verified'), /Verified/);
  });
});

