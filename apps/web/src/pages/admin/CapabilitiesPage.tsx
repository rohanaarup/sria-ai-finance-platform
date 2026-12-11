import React, { useCallback, useEffect, useState } from 'react';
import { RefreshCw, ShieldCheck } from 'lucide-react';
import { Badge } from '../../components/ui/Badge';
import { ApiAuthError, ApiClient } from '../../services/api-client';
import { isAdminViewer } from './quality-helpers';
import { CAPABILITY_CLASSES, CAPABILITY_INFO, describeState, onCount, scheduleLine, type CapabilitiesSnapshot, type ScheduleRow } from './capabilities-helpers';

export const CapabilitiesPage: React.FC<{ maxVisibility: string }> = ({ maxVisibility }) => {
  const allowed = isAdminViewer(maxVisibility);
  const [snap, setSnap] = useState<CapabilitiesSnapshot | null>(null);
  const [schedules, setSchedules] = useState<ScheduleRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!allowed) return;
    setBusy(true); setError(null);
    try { setSnap(await ApiClient.getCapabilities()); setSchedules(await ApiClient.listSchedules()); }
    catch (e) { setError(e instanceof ApiAuthError ? 'TenantAdmin role is required to manage capabilities.' : e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }, [allowed]);
  useEffect(() => { void load(); }, [load]);

  if (!allowed) return <div role="alert" style={{ padding: 24 }}>Capability settings are visible to a TenantAdmin only.</div>;

  const toggle = async (c: (typeof CAPABILITY_CLASSES)[number], enabled: boolean) => {
    setBusy(true); setError(null);
    try { setSnap(await ApiClient.setCapability(c, enabled)); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  const act = async (fn: () => Promise<ScheduleRow[]>) => { setBusy(true); try { setSchedules(await fn()); } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); } };

  return (
    <div style={{ padding: 24, display: 'flex', flexDirection: 'column', gap: 16, maxWidth: 900 }} data-testid="capabilities-page">
      <header style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <ShieldCheck size={18} aria-hidden="true" />
        <h2 style={{ margin: 0, fontSize: 18 }}>Agent capabilities</h2>
        {snap && <Badge tone={onCount(snap) ? 'warning' : 'positive'}>{onCount(snap)} of {CAPABILITY_CLASSES.length} on</Badge>}
        <button type="button" onClick={() => void load()} disabled={busy} aria-label="Refresh" style={{ marginLeft: 'auto' }}><RefreshCw size={14} /></button>
      </header>
      <p style={{ margin: 0, fontSize: 13, color: 'var(--text-secondary)' }}>Every capability is off until you switch it on. Each change is recorded. Nothing here writes to SAP.</p>
      {error && <div role="alert" style={{ color: 'var(--negative, #b00020)' }}>{error}</div>}
      {snap && CAPABILITY_CLASSES.map((c) => {
        const info = CAPABILITY_INFO[c]; const on = snap.switches[c];
        return (
          <section key={c} style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 12 }} aria-label={info.label}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600 }}>
              <input type="checkbox" role="switch" checked={on} disabled={busy} onChange={(e) => void toggle(c, e.target.checked)} data-testid={`switch-${c}`} />
              {info.label} <Badge tone={on ? 'warning' : 'positive'}>{describeState(snap, c)}</Badge>
            </label>
            <div style={{ fontSize: 13, marginTop: 4 }}>{info.what}</div>
            <div style={{ fontSize: 12, marginTop: 4, color: 'var(--text-tertiary)' }}>Risk: {info.risk}</div>
          </section>
        );
      })}
      <section aria-label="Schedules">
        <h3 style={{ fontSize: 14 }}>Recurring tasks</h3>
        {schedules.length === 0 ? <div style={{ fontSize: 13, color: 'var(--text-tertiary)' }}>No recurring tasks.</div> : schedules.map((s) => (
          <div key={s.scheduleId} style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13, padding: '4px 0' }}>
            <span style={{ flex: 1 }}>{scheduleLine(s)}{s.stopReason ? ` (${s.stopReason})` : ''}</span>
            <Badge tone={s.status === 'ACTIVE' ? 'positive' : 'warning'}>{s.status}</Badge>
            <button type="button" disabled={busy || s.status !== 'ACTIVE'} onClick={() => void act(() => ApiClient.pauseSchedule(s.scheduleId))}>Pause</button>
            <button type="button" disabled={busy} onClick={() => void act(() => ApiClient.deleteSchedule(s.scheduleId))}>Delete</button>
          </div>
        ))}
      </section>
      {snap && snap.audit.length > 0 && (
        <section aria-label="Change log"><h3 style={{ fontSize: 14 }}>Recent changes</h3>
          {snap.audit.slice(-5).reverse().map((a, i) => <div key={i} style={{ fontSize: 12 }}>{a.at.slice(0, 16).replace('T', ' ')} · {CAPABILITY_INFO[a.capability].label} {a.enabled ? 'switched on' : 'switched off'}</div>)}
        </section>
      )}
    </div>
  );
};
