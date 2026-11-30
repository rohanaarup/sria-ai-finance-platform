import React, { useState } from 'react';
import { ChevronDown, ChevronRight, Database, Layers } from 'lucide-react';
import type { ContextUsedDisclosure } from '@sria/contracts';
import { CONTEXT_SECTION_LABELS, formatContextBudgetSummary } from './memory-format';

export interface ContextUsedProps {
  contextUsed: ContextUsedDisclosure | null | undefined;
}

/**
 * 'Context used' disclosure in the Run Inspector (G2-07).
 * Strictly exposes section names, token budgets/usage, and referenced IDs — never raw text content.
 */
export const ContextUsed: React.FC<ContextUsedProps> = ({ contextUsed }) => {
  const [expanded, setExpanded] = useState(false);

  if (!contextUsed) return null;

  const { label: budgetLabel } = formatContextBudgetSummary(contextUsed);

  return (
    <div
      data-testid="agent-context-used"
      style={{
        border: '1px solid var(--border)',
        borderRadius: 8,
        background: 'var(--surface-subtle)',
        padding: '8px 10px',
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          data-testid="agent-context-used-toggle"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            background: 'none',
            border: 'none',
            padding: 0,
            cursor: 'pointer',
            color: 'var(--text-primary)',
            fontSize: 11.5,
            fontWeight: 700,
          }}
        >
          {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          <Layers size={13} style={{ color: 'var(--accent)' }} />
          <span>Context Used (IDs &amp; Sections Only)</span>
        </button>

        <div className="font-mono" style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 10.5, color: 'var(--text-secondary)' }}>
          {contextUsed.conversationId && (
            <span>thread {contextUsed.conversationId.slice(0, 8)}</span>
          )}
          <span>
            {budgetLabel}
          </span>
          {contextUsed.compactedSummaryUsed && (
            <span
              style={{
                padding: '1px 6px',
                borderRadius: 999,
                background: 'var(--positive-subtle)',
                color: 'var(--positive)',
                border: '1px solid var(--positive-border)',
                fontWeight: 650,
              }}
            >
              Compacted
            </span>
          )}
          {!contextUsed.memoryEnabled && (
            <span
              style={{
                padding: '1px 6px',
                borderRadius: 999,
                background: 'var(--warning-subtle)',
                color: 'var(--warning)',
                border: '1px solid var(--warning-border)',
                fontWeight: 650,
              }}
            >
              Stateless
            </span>
          )}
        </div>
      </div>

      {expanded && (
        <div
          data-testid="agent-context-used-details"
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
            paddingTop: 6,
            borderTop: '1px solid var(--border)',
          }}
        >
          {contextUsed.sections.map((sec) => (
            <div
              key={sec.section}
              style={{
                display: 'grid',
                gridTemplateColumns: '170px 110px 1fr',
                gap: 8,
                alignItems: 'center',
                fontSize: 11,
                color: 'var(--text-secondary)',
              }}
            >
              <span style={{ fontWeight: 600, color: 'var(--text-primary)' }}>
                {CONTEXT_SECTION_LABELS[sec.section] ?? sec.section}
              </span>
              <span className="font-mono" style={{ fontSize: 10.5 }}>
                {sec.tokensUsed}/{sec.tokensAllocated} tok
                {sec.truncated ? ' (trimmed)' : ''}
              </span>
              <span className="font-mono" style={{ fontSize: 10.5, color: 'var(--text-tertiary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {sec.itemIds.length > 0 ? sec.itemIds.join(', ') : '—'}
              </span>
            </div>
          ))}

          {(contextUsed.preferenceKeysApplied.length > 0 || contextUsed.referenceIds.length > 0) && (
            <div
              className="font-mono"
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                gap: 10,
                fontSize: 10.5,
                color: 'var(--text-tertiary)',
                paddingTop: 4,
                borderTop: '1px dashed var(--border)',
              }}
            >
              {contextUsed.preferenceKeysApplied.length > 0 && (
                <span>
                  <Database size={10} style={{ display: 'inline', marginRight: 4 }} />
                  Preferences: {contextUsed.preferenceKeysApplied.join(', ')}
                </span>
              )}
              {contextUsed.referenceIds.length > 0 && (
                <span>Refs: {contextUsed.referenceIds.join(', ')}</span>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
