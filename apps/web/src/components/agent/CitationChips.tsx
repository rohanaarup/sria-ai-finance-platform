import React from 'react';
import { FileText } from 'lucide-react';
import { extractCitations } from '../../pages/admin/capabilities-helpers';

/** G2-17: shows where a non-numeric answer came from. Plain text only; a web address is shown, never auto-opened. */
export const CitationChips: React.FC<{ digest: unknown }> = ({ digest }) => {
  const cites = extractCitations(digest);
  if (cites.length === 0) return null;
  return (
    <div role="list" aria-label="Sources" data-testid="citation-chips" style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
      {cites.map((c) => (
        <span key={c.key} role="listitem" title={c.detail} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, padding: '2px 8px', borderRadius: 999, border: '1px solid var(--border)', background: 'var(--bg-subtle)', color: 'var(--text-secondary)' }}>
          <FileText size={11} aria-hidden="true" />
          {c.label}
        </span>
      ))}
    </div>
  );
};
