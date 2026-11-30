/**
 * G2-07 Frontend Memory Contracts, Disclosure & ApiClient Context Tests.
 */
import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import {
  ContextUsedDisclosureSchema,
  MemorySnapshotSchema,
  PreferenceKeyEnum,
  StructuredSummarySchema,
  validatePreferenceValue
} from '@sria/contracts';

process.env.NODE_ENV = 'test';

import { ApiClient } from '../src/services/api-client.ts';
import {
  CONTEXT_SECTION_LABELS,
  formatContextBudgetSummary,
  formatRetentionGovernanceNotice
} from '../src/components/memory/memory-format.ts';

ApiClient.setDemoMode(true);

describe('G2-07 Frontend Memory Panel & ContextUsed Contracts', () => {
  it('formats ContextUsed disclosure metadata, retention notice, and MemorySnapshot in demo mode', async () => {
    assert.ok(CONTEXT_SECTION_LABELS.compacted_summary);

    const snapshot = await ApiClient.getMemory();
    const parsed = MemorySnapshotSchema.parse(snapshot);
    assert.equal(parsed.memoryEnabled, true);
    assert.equal(parsed.retentionPolicy.provisionalAwaitingD13, true);
    assert.equal(parsed.retentionPolicy.provisionalAwaitingD18, true);
    assert.equal(parsed.whitelist.length, 4);
    assert.match(formatRetentionGovernanceNotice(parsed), /30 days/);
  });

  it('validates ContextUsedDisclosure strictly exposes section metadata & IDs only', () => {
    const disclosure = ContextUsedDisclosureSchema.parse({
      conversationId: 'conv-1',
      memoryEnabled: true,
      compactedSummaryUsed: true,
      totalTokensAllocated: 6700,
      totalTokensUsed: 1840,
      sections: [
        {
          section: 'system_policy',
          tokensAllocated: 1200,
          tokensUsed: 110,
          itemIds: ['policy:core'],
          truncated: false
        },
        {
          section: 'compacted_summary',
          tokensAllocated: 1100,
          tokensUsed: 240,
          itemIds: ['summary:sum-1'],
          truncated: false
        }
      ],
      preferenceKeysApplied: ['defaultCompanyCode'],
      referenceIds: ['run-1', 'dash-1']
    });
    assert.equal(disclosure.totalTokensUsed, 1840);
    assert.equal(disclosure.sections.length, 2);
    const summary = formatContextBudgetSummary(disclosure);
    assert.equal(summary.pctUsed, 27);
    assert.equal(summary.sectionCount, 2);
  });

  it('enforces preference whitelist validation on client/contracts boundary', () => {
    assert.equal(PreferenceKeyEnum.safeParse('defaultCompanyCode').success, true);
    assert.equal(PreferenceKeyEnum.safeParse('secretKey').success, false);
    assert.equal(validatePreferenceValue('defaultCompanyCode', '1000').valid, true);
    assert.equal(validatePreferenceValue('preferredChartStyle', 'bar').valid, true);
    assert.equal(validatePreferenceValue('preferredChartStyle', 'invalid_3d_pie').valid, false);

    assert.equal(
      StructuredSummarySchema.safeParse({
        summaryVersion: '1',
        fromTurn: 1,
        toTurn: 4,
        goals: ['Review revenue'],
        confirmedParameters: {
          entities: ['1000'],
          metrics: ['total_revenue'],
          fiscalYears: [2026],
          periods: ['Q1'],
          dimensions: [],
          currency: 'USD'
        },
        decisions: ['Confirmed entity 1000'],
        openQuestions: [],
        artifactRefs: [],
        pinnedFacts: []
      }).success,
      true
    );
  });
});
