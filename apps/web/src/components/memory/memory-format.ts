import type { ContextUsedDisclosure, MemorySnapshot } from '@sria/contracts';

export const CONTEXT_SECTION_LABELS: Record<string, string> = {
  system_policy: 'System Policy',
  user_role: 'User & Role',
  workspace: 'Workspace (Token-Derived)',
  active_task_state: 'Active Task State & Pins',
  compacted_summary: 'Compacted Summary',
  recent_turns: 'Recent Turns (Filtered)',
  retrieved_definitions: 'Semantic Definitions',
  tool_result_digests: 'Tool-Result Digests',
};

export function formatContextBudgetSummary(disclosure: ContextUsedDisclosure): {
  pctUsed: number;
  label: string;
  sectionCount: number;
} {
  const pctUsed =
    disclosure.totalTokensAllocated > 0
      ? Math.min(100, Math.round((disclosure.totalTokensUsed / disclosure.totalTokensAllocated) * 100))
      : 0;
  return {
    pctUsed,
    label: `${disclosure.totalTokensUsed}/${disclosure.totalTokensAllocated} tok (${pctUsed}%)`,
    sectionCount: disclosure.sections.length,
  };
}

export function formatRetentionGovernanceNotice(snapshot: MemorySnapshot | null): string {
  const days = snapshot?.retentionPolicy.conversationRetentionDays ?? 30;
  return `Retention policy (provisional pending D-13): threads expire after ${days} days; preferences stay until deleted. Zero raw financial rows are persisted.`;
}

