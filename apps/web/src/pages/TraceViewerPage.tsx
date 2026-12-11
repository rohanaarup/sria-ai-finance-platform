import React, { useState } from 'react';
import { ChevronLeft, ChevronRight, Route } from 'lucide-react';
import { RECORDED_TRACES } from '../trace/traces';
import { explain, moveIndex, stepLabel, systemsUsed } from '../trace/trace-helpers';

/** G2-19: replay a recorded run one event at a time. Works offline: it reads bundled recordings, never the backend or a model. */
export const TraceViewerPage: React.FC = () => {
  const [ti, setTi] = useState(0);
  const [ei, setEi] = useState(0);
  const [learn, setLearn] = useState(true);
  const trace = RECORDED_TRACES[ti]!;
  const ev = trace.events[ei]!;
  const ex = explain(ev);
  return (
    <div style={{ padding: 24, maxWidth: 900, display: 'flex', flexDirection: 'column', gap: 12 }} data-testid="trace-viewer">
      <header style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <Route size={18} aria-hidden="true" />
        <h2 style={{ margin: 0, fontSize: 18 }}>Trace viewer</h2>
        <label style={{ marginLeft: 'auto', fontSize: 13 }}>
          <input type="checkbox" checked={learn} onChange={(e) => setLearn(e.target.checked)} data-testid="learn-toggle" /> Learn mode
        </label>
      </header>
      <p style={{ margin: 0, fontSize: 13, color: 'var(--text-secondary)' }}>Replays a recorded run step by step. Recorded with {trace.source}. Figures are not part of the recording.</p>
      <label style={{ fontSize: 13 }}>Scenario{' '}
        <select value={ti} onChange={(e) => { setTi(Number(e.target.value)); setEi(0); }} aria-label="Scenario">
          {RECORDED_TRACES.map((t, i) => <option key={t.scenario} value={i}>{t.title}</option>)}
        </select>
      </label>
      <div style={{ fontSize: 13 }}><b>Request:</b> {trace.request}</div>
      <div style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>Final state: {trace.state}. Tools: {trace.steps.map((s) => s.tool).join(', ')}. Systems touched: {systemsUsed(trace).join(', ')}.</div>
      <div role="status" aria-live="polite" style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 12 }} data-testid="trace-step">
        <div style={{ fontWeight: 600 }}>Step {ei + 1} of {trace.events.length}: {stepLabel(ev)}</div>
        <div style={{ fontSize: 14, marginTop: 6 }}>{ex.caption}</div>
        {learn && <div style={{ fontSize: 12, marginTop: 6, color: 'var(--text-tertiary)' }}>System: {ex.system}. File: {ex.file}</div>}
      </div>
      <div style={{ display: 'flex', gap: 8 }}>
        <button type="button" onClick={() => setEi((i) => moveIndex(i, -1, trace.events.length))} disabled={ei === 0}><ChevronLeft size={14} aria-hidden="true" /> Previous</button>
        <button type="button" onClick={() => setEi((i) => moveIndex(i, 1, trace.events.length))} disabled={ei >= trace.events.length - 1}>Next <ChevronRight size={14} aria-hidden="true" /></button>
      </div>
    </div>
  );
};
