import React from 'react';
import type { BiLink } from '@sria/contracts';
import { BiReportLink } from './BiReportLink';
import { embedPlan } from './bi-presentation';

interface EmbeddedReportProps {
  link: BiLink;
  /** From the server: is embedding on, and is the only provider the development stub? null = not known yet. */
  status: { enabled: boolean; stubProvider: boolean } | null;
}

/**
 * Embedded report, behind the server capability flag. With the flag off (the default), for a link-only
 * report, or with the development stub, this shows the deep link and says why: nothing fails and
 * nothing pretends to be embedded. The real embedded view needs paid capacity and a verified model
 * (decision D-24) and is NOT built; this component never requests a token itself, so no token can
 * reach the page until that view exists.
 */
export const EmbeddedReport: React.FC<EmbeddedReportProps> = ({ link, status }) => {
  const plan = embedPlan(status, link);
  return (
    <div className="bi-embed" data-embed-mode={plan.mode}>
      <BiReportLink link={link} />
      <p className="bi-note" role="status">{plan.note}</p>
    </div>
  );
};
