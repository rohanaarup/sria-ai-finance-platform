import React from 'react';
import { ExternalLink } from 'lucide-react';
import type { BiLink } from '@sria/contracts';
import { safeExternalHref } from './bi-presentation';

/** "Open in Power BI / SAC": always available when a report is registered; needs no licence or capacity. */
export const BiReportLink: React.FC<{ link: BiLink }> = ({ link }) => {
  const href = safeExternalHref(link.url);
  const where = link.platform === 'sac' ? 'SAP Analytics Cloud' : 'Power BI';
  if (!href) return <span className="bi-note" role="status">{link.title}: the registered link is not safe to open and was blocked.</span>;
  return (
    <a className="bi-link" href={href} target="_blank" rel="noopener noreferrer">
      <ExternalLink size={13} aria-hidden />
      <span>Open “{link.title}” in {where}</span>
      <span className="bi-link__sr"> (opens in a new tab)</span>
    </a>
  );
};
