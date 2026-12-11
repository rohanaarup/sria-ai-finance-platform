import React, { useCallback, useEffect, useState } from 'react';
import { RefreshCw, ShieldCheck } from 'lucide-react';
import { Badge } from '../../components/ui/Badge';
import { ApiAuthError, ApiClient } from '../../services/api-client';
import { isAdminViewer } from './quality-helpers';
import { CAPABILITY_CLASSES, CAPABILITY_INFO, checkDocumentDraft, describeState, onCount, parseDomainList, scheduleLine, type CapabilitiesSnapshot, type DocumentDraft, type DocumentRow, type ScheduleRow } from './capabilities-helpers';

export const CapabilitiesPage: React.FC<{ maxVisibility: string }> = ({ maxVisibility }) => {
  const allowed = isAdminViewer(maxVisibility);
  const [snap, setSnap] = useState<CapabilitiesSnapshot | null>(null);
  const [schedules, setSchedules] = useState<ScheduleRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [docs, setDocs] = useState<DocumentRow[]>([]);
  const [domains, setDomains] = useState('');
  const [draft, setDraft] = useState<DocumentDraft>({ documentId: '', title: '', text: '', owner: '', sensitivity: 'internal', retentionDays: '90' });

  const load = useCallback(async () => {
    if (!allowed) return;
    setBusy(true); setError(null);
    try { setSnap(await ApiClient.getCapabilities()); setSchedules(await ApiClient.listSchedules()); setDocs(await ApiClient.listDocuments()); }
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
  const saveDomains = async () => { setBusy(true); setError(null); try { setSnap(await ApiClient.setResearchDomains(parseDomainList(domains))); } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); } };
  const addDoc = async () => {
    const problem = checkDocumentDraft(draft); if (problem) { setError(problem); return; }
    setBusy(true); setError(null);
    try { setDocs(await ApiClient.addDocument({ ...draft, retentionDays: Number(draft.retentionDays) })); setDraft({ ...draft, documentId: '', title: '', text: '' }); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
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
      <section aria-label="Research websites">
        <h3 style={{ fontSize: 14 }}>Websites research may read</h3>
        <p style={{ margin: '0 0 4px', fontSize: 12, color: 'var(--text-tertiary)' }}>Plain domain names, separated by commas or spaces (for example example.org). Empty means research reads nothing.</p>
        <input aria-label="Research domains" value={domains} onChange={(e) => setDomains(e.target.value)} style={{ width: '100%' }} placeholder="example.org, docs.example.org" />
        <button type="button" disabled={busy} onClick={() => void saveDomains()} style={{ marginTop: 4 }}>Save websites</button>
      </section>
      <section aria-label="Approved documents">
        <h3 style={{ fontSize: 14 }}>Approved documents</h3>
        {docs.length === 0 ? <div style={{ fontSize: 13, color: 'var(--text-tertiary)' }}>No approved documents. Adding one confirms you approve it for search and that the owner named is responsible for it.</div> : docs.map((d) => (
          <div key={d.documentId} style={{ display: 'flex', gap: 8, fontSize: 13, padding: '2px 0' }}>
            <span style={{ flex: 1 }}>{d.title} ({d.documentId}), owner {d.owner}, {d.sensitivity}, kept {d.retentionDays} days</span>
            <button type="button" disabled={busy} onClick={() => void act(async () => { setDocs(await ApiClient.removeDocument(d.documentId)); return schedules; })}>Remove</button>
          </div>
        ))}
        <div style={{ display: 'grid', gap: 4, marginTop: 8 }}>
          <input aria-label="Document id" placeholder="Document id" value={draft.documentId} onChange={(e) => setDraft({ ...draft, documentId: e.target.value })} />
          <input aria-label="Document title" placeholder="Title" value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
          <input aria-label="Document owner" placeholder="Owner (a named person or team)" value={draft.owner} onChange={(e) => setDraft({ ...draft, owner: e.target.value })} />
          <select aria-label="Sensitivity" value={draft.sensitivity} onChange={(e) => setDraft({ ...draft, sensitivity: e.target.value })}><option value="public">public</option><option value="internal">internal</option><option value="confidential">confidential</option></select>
          <input aria-label="Retention days" placeholder="Days to keep" value={draft.retentionDays} onChange={(e) => setDraft({ ...draft, retentionDays: e.target.value })} />
          <textarea aria-label="Document text" placeholder="Paste the approved text" rows={5} value={draft.text} onChange={(e) => setDraft({ ...draft, text: e.target.value })} />
          <button type="button" disabled={busy} onClick={() => void addDoc()}>Add approved document</button>
        </div>
      </section>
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
