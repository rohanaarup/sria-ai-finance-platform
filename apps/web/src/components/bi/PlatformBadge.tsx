import React from 'react';
import { Badge } from '../ui/Badge';
import { badgeParts } from './bi-presentation';

interface PlatformBadgeProps {
  /** Provenance v2 (or the parts of it that exist). */
  provenance: { sourceType?: unknown; isSynthetic?: unknown; dataVersion?: unknown } | undefined;
}

/** Names the platform AND the data version behind a number. A plan version is visually distinct from actuals. */
export const PlatformBadge: React.FC<PlatformBadgeProps> = ({ provenance }) => {
  const p = badgeParts(provenance);
  return (
    <span className="bi-platform-badge" role="group" aria-label={`Data platform ${p.platform}, ${p.version} data${p.synthetic ? ', synthetic' : ''}`}>
      <Badge tone={p.synthetic ? 'warning' : 'positive'}>{p.platform}</Badge>
      <Badge tone={p.planData ? 'info' : 'neutral'}>{p.version}</Badge>
    </span>
  );
};
