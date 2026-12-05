import React, { useEffect, useState } from 'react';
import type { BiLink, DataSourceInfo } from '@sria/contracts';
import { ApiClient } from '../../services/api-client';
import { EmbeddedReport } from './EmbeddedReport';
import { sourceOptionLabel, versionLabel } from './bi-presentation';

type EmbedStatus = { enabled: boolean; stubProvider: boolean } | null;

/**
 * Read-only "Data sources and BI" summary: where this workspace's numbers can come from, which data
 * versions each source can serve, and the BI reports the signed-in user may open.
 *
 * It does NOT choose the source or version of a question: the agent's goal cannot carry them yet (the
 * goal gains a data-version slot together with its evaluation, see the G2-14 gap register), so a
 * control here would imply influence it does not have. Everything shown is fetched for the caller's own
 * tenant; the backend decides, this component only displays.
 */
export const DataAndBiPanel: React.FC = () => {
  const [sources, setSources] = useState<DataSourceInfo[] | null>(null);
  const [reports, setReports] = useState<BiLink[]>([]);
  const [status, setStatus] = useState<EmbedStatus>(null);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const [s, r, e] = await Promise.all([ApiClient.getDataSources(), ApiClient.getBiReports(), ApiClient.getBiEmbedStatus()]);
        if (alive) { setSources(s); setReports(r); setStatus(e); }
      } catch (err) {
        if (alive) setProblem(err instanceof Error ? err.message : 'Data sources could not be loaded.');
      }
    })();
    return () => { alive = false; };
  }, []);

  if (problem) return <p className="bi-note" role="status">Data sources and BI: {problem}</p>;
  if (!sources) return null;
  return (
    <section className="bi-panel" aria-label="Data sources and BI">
      <h3 className="bi-panel__title">Data sources and BI</h3>
      <ul className="bi-panel__list">
        {sources.filter((s) => s.status === 'ACTIVE').map((s) => (
          <li key={s.alias}>
            <strong>{s.alias}</strong> — {sourceOptionLabel(s)}. Data versions: {s.dataVersions.map(versionLabel).join(', ')}.
          </li>
        ))}
      </ul>
      {reports.length === 0
        ? <p className="bi-note">No BI report is registered for this workspace. Dashboards here work without one.</p>
        : <ul className="bi-panel__list">{reports.map((r) => <li key={r.reportId}><EmbeddedReport link={r} status={status} /></li>)}</ul>}
    </section>
  );
};
