import React, { useId } from 'react';
import type { DataSourceInfo } from '@sria/contracts';
import { coerceVersion, sourceOptionLabel, versionChoices } from './bi-presentation';
import type { DataVersionName } from './bi-presentation';

interface SourceSelectorProps {
  sources: readonly DataSourceInfo[];
  /** alias of the chosen source */
  source: string | undefined;
  version: DataVersionName;
  onChange: (next: { source: string; version: DataVersionName }) => void;
  disabled?: boolean;
}

/**
 * Choose a data source and a data version. Both are validated again by the backend: this control only
 * avoids offering what a source cannot serve. A version the chosen source cannot serve is shown
 * disabled with the reason, and changing the source resets an unavailable version to Actual.
 */
export const SourceSelector: React.FC<SourceSelectorProps> = ({ sources, source, version, onChange, disabled }) => {
  const id = useId();
  const active = sources.filter((s) => s.status === 'ACTIVE');
  const chosen = active.find((s) => s.alias === source) ?? active.find((s) => s.isDefault) ?? active[0];
  if (!chosen) return <p className="bi-note" role="status">No data source is available for this workspace.</p>;
  const choices = versionChoices(chosen);
  const shownVersion = coerceVersion(version, chosen);
  return (
    <div className="bi-selector">
      <div className="bi-selector__field">
        <label htmlFor={`${id}-src`} className="bi-selector__label">Data source</label>
        <select
          id={`${id}-src`} className="bi-selector__select" value={chosen.alias} disabled={disabled || active.length < 2}
          onChange={(e) => {
            const next = active.find((s) => s.alias === e.target.value);
            if (next) onChange({ source: next.alias, version: coerceVersion(shownVersion, next) });
          }}
        >
          {active.map((s) => <option key={s.alias} value={s.alias}>{`${s.alias} — ${sourceOptionLabel(s)}`}</option>)}
        </select>
      </div>
      <fieldset className="bi-selector__field bi-selector__versions" disabled={disabled}>
        <legend className="bi-selector__label">Data version</legend>
        {choices.map((c) => (
          <label key={c.value} className={`bi-selector__radio${c.available ? '' : ' is-unavailable'}`} title={c.reason}>
            <input
              type="radio" name={`${id}-ver`} value={c.value} checked={shownVersion === c.value} disabled={!c.available}
              onChange={() => onChange({ source: chosen.alias, version: c.value })}
            />
            <span>{c.label}</span>
            {!c.available && <span className="bi-selector__why"> (not available from this source)</span>}
          </label>
        ))}
      </fieldset>
    </div>
  );
};
