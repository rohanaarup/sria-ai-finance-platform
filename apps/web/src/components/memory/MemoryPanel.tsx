import React, { useState } from 'react';
import {
  Brain,
  Check,
  MessageSquare,
  Plus,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import type { MemorySnapshot, PreferenceKey } from '@sria/contracts';

export interface MemoryPanelProps {
  open: boolean;
  onClose: () => void;
  snapshot: MemorySnapshot | null;
  activeConversationId: string | null;
  isLoading?: boolean;
  onRefresh: () => void;
  onToggleMemory: (enabled: boolean) => Promise<void>;
  onSavePreference: (key: PreferenceKey, value: string, enabled?: boolean) => Promise<void>;
  onDeletePreference: (key: PreferenceKey) => Promise<void>;
  onSelectConversation: (conversationId: string) => Promise<void>;
  onStartNewConversation: () => void;
  onDeleteConversation: (conversationId: string) => Promise<void>;
  onForgetAll: () => Promise<void>;
}

/**
 * 'What SRIA remembers' Governance & Memory Control Panel (G2-07, §15).
 * Allows users to inspect, edit, toggle, or permanently delete explicit preferences
 * and conversation threads. Never stores raw financial figures.
 */
export const MemoryPanel: React.FC<MemoryPanelProps> = ({
  open,
  onClose,
  snapshot,
  activeConversationId,
  isLoading = false,
  onToggleMemory,
  onSavePreference,
  onDeletePreference,
  onSelectConversation,
  onStartNewConversation,
  onDeleteConversation,
  onForgetAll,
}) => {
  const [selectedKey, setSelectedKey] = useState<PreferenceKey>('defaultCompanyCode');
  const [prefInput, setPrefInput] = useState('');
  const [confirmForgetAll, setConfirmForgetAll] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  if (!open) return null;

  const memoryEnabled = snapshot?.memoryEnabled ?? true;
  const whitelist = snapshot?.whitelist ?? [];
  const preferences = snapshot?.preferences ?? [];
  const conversations = snapshot?.conversations ?? [];
  const activeMeta = whitelist.find((w) => w.key === selectedKey);

  const handleAddPref = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    if (!prefInput.trim()) {
      setLocalError('Enter a value to save.');
      return;
    }
    try {
      await onSavePreference(selectedKey, prefInput.trim(), true);
      setPrefInput('');
    } catch (err) {
      setLocalError((err as Error).message);
    }
  };

  return (
    <div
      data-testid="memory-panel-dialog"
      role="dialog"
      aria-modal="true"
      aria-label="What SRIA remembers"
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 65,
        background: 'rgba(15, 23, 42, 0.45)',
        display: 'flex',
        justifyContent: 'flex-end',
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: 'min(540px, 95vw)',
          height: '100%',
          background: 'var(--surface)',
          borderLeft: '1px solid var(--border-strong)',
          boxShadow: 'var(--shadow-lg, 0 20px 40px rgba(0,0,0,0.2))',
          padding: '18px 20px',
          overflowY: 'auto',
          display: 'flex',
          flexDirection: 'column',
          gap: 16,
        }}
      >
        {/* Header */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', borderBottom: '1px solid var(--border)', paddingBottom: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
            <Brain size={18} style={{ color: 'var(--accent)' }} />
            <div>
              <h3 style={{ margin: 0, fontSize: 15, fontWeight: 700, color: 'var(--text-primary)' }}>
                What SRIA Remembers
              </h3>
              <div style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
                Explicit preferences &amp; bounded thread continuity (no raw ledger rows)
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close memory panel"
            style={{
              background: 'var(--surface-subtle)',
              border: '1px solid var(--border)',
              borderRadius: 6,
              padding: 6,
              cursor: 'pointer',
              color: 'var(--text-secondary)',
            }}
          >
            <X size={16} />
          </button>
        </div>

        {/* Enable / Disable Memory Switch */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            padding: '10px 12px',
            borderRadius: 9,
            background: 'var(--surface-subtle)',
            border: '1px solid var(--border)',
          }}
        >
          <div>
            <div style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--text-primary)' }}>
              Conversation &amp; Preference Memory
            </div>
            <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 2 }}>
              {memoryEnabled
                ? 'Active: carries confirmed task parameters and whitelisted defaults.'
                : 'Disabled: requests run statelessly with zero persisted turns or defaults.'}
            </div>
          </div>
          <button
            type="button"
            data-testid="memory-toggle-btn"
            disabled={isLoading}
            onClick={() => void onToggleMemory(!memoryEnabled)}
            style={{
              padding: '5px 12px',
              borderRadius: 999,
              fontSize: 11.5,
              fontWeight: 700,
              cursor: 'pointer',
              border: `1px solid ${memoryEnabled ? 'var(--positive-border)' : 'var(--warning-border)'}`,
              background: memoryEnabled ? 'var(--positive-subtle)' : 'var(--warning-subtle)',
              color: memoryEnabled ? 'var(--positive)' : 'var(--warning)',
            }}
          >
            {memoryEnabled ? 'Enabled' : 'Disabled'}
          </button>
        </div>

        {/* Whitelisted User Preferences */}
        <section style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--text-primary)' }}>
              Saved Preferences ({preferences.length})
            </span>
            <span style={{ fontSize: 10.5, color: 'var(--text-tertiary)' }}>
              Provisional whitelist (D-18)
            </span>
          </div>

          {preferences.length === 0 ? (
            <div style={{ fontSize: 11.5, color: 'var(--text-tertiary)', padding: '8px 10px', borderRadius: 7, border: '1px dashed var(--border)' }}>
              No saved preferences yet. Preferences are only written when you explicitly save them below.
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {preferences.map((p) => (
                <div
                  key={p.id}
                  data-testid={`memory-pref-${p.key}`}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    padding: '8px 10px',
                    borderRadius: 8,
                    background: 'var(--surface-subtle)',
                    border: '1px solid var(--border)',
                  }}
                >
                  <div>
                    <div className="font-mono" style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--text-primary)' }}>
                      {p.key}: <span style={{ color: 'var(--accent)' }}>{p.value}</span>
                    </div>
                    <div style={{ fontSize: 10.5, color: 'var(--text-tertiary)' }}>
                      {p.enabled ? 'Applied when omitted (shown as assumption)' : 'Paused'} · Confirmed by user
                    </div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <button
                      type="button"
                      onClick={() => void onSavePreference(p.key, p.value, !p.enabled)}
                      style={{
                        fontSize: 11,
                        padding: '3px 8px',
                        borderRadius: 6,
                        background: 'var(--surface)',
                        border: '1px solid var(--border)',
                        color: 'var(--text-secondary)',
                        cursor: 'pointer',
                      }}
                    >
                      {p.enabled ? 'Pause' : 'Enable'}
                    </button>
                    <button
                      type="button"
                      aria-label={`Delete preference ${p.key}`}
                      data-testid={`memory-pref-delete-${p.key}`}
                      onClick={() => void onDeletePreference(p.key)}
                      style={{
                        fontSize: 11,
                        padding: '4px 7px',
                        borderRadius: 6,
                        background: 'var(--negative-subtle)',
                        border: '1px solid var(--negative-border)',
                        color: 'var(--negative)',
                        cursor: 'pointer',
                      }}
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Add / Update Explicit Preference Form */}
          <form
            onSubmit={handleAddPref}
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
              padding: 10,
              borderRadius: 8,
              border: '1px solid var(--border)',
              background: 'var(--surface)',
            }}
          >
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <select
                value={selectedKey}
                onChange={(e) => {
                  setSelectedKey(e.target.value as PreferenceKey);
                  setPrefInput('');
                  setLocalError(null);
                }}
                aria-label="Preference key"
                style={{
                  flex: '1 1 180px',
                  fontSize: 12,
                  padding: '6px 8px',
                  borderRadius: 6,
                  border: '1px solid var(--border-strong)',
                  background: 'var(--surface)',
                  color: 'var(--text-primary)',
                }}
              >
                {whitelist.map((w) => (
                  <option key={w.key} value={w.key}>
                    {w.label}
                  </option>
                ))}
              </select>

              {activeMeta?.allowedValues ? (
                <select
                  value={prefInput}
                  onChange={(e) => setPrefInput(e.target.value)}
                  aria-label="Preference value"
                  style={{
                    flex: '1 1 130px',
                    fontSize: 12,
                    padding: '6px 8px',
                    borderRadius: 6,
                    border: '1px solid var(--border-strong)',
                    background: 'var(--surface)',
                    color: 'var(--text-primary)',
                  }}
                >
                  <option value="">Select value...</option>
                  {activeMeta.allowedValues.map((v) => (
                    <option key={v} value={v}>
                      {v}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  type="text"
                  value={prefInput}
                  onChange={(e) => setPrefInput(e.target.value)}
                  placeholder={activeMeta?.patternDescription ?? 'Value'}
                  aria-label="Preference value"
                  style={{
                    flex: '1 1 130px',
                    fontSize: 12,
                    padding: '6px 8px',
                    borderRadius: 6,
                    border: '1px solid var(--border-strong)',
                    background: 'var(--surface)',
                    color: 'var(--text-primary)',
                  }}
                />
              )}

              <button
                type="submit"
                disabled={isLoading}
                data-testid="memory-pref-save-btn"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                  fontSize: 12,
                  fontWeight: 650,
                  padding: '6px 12px',
                  borderRadius: 6,
                  background: 'var(--accent)',
                  color: 'var(--accent-contrast)',
                  border: 'none',
                  cursor: 'pointer',
                }}
              >
                <Check size={13} />
                <span>Confirm &amp; Save</span>
              </button>
            </div>
            {localError && (
              <div style={{ fontSize: 11, color: 'var(--negative)' }}>{localError}</div>
            )}
          </form>
        </section>

        {/* Conversation Threads */}
        <section style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--text-primary)' }}>
              Conversation Threads ({conversations.length})
            </span>
            <button
              type="button"
              onClick={onStartNewConversation}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                fontSize: 11,
                fontWeight: 650,
                padding: '4px 9px',
                borderRadius: 6,
                background: 'var(--surface-subtle)',
                border: '1px solid var(--border)',
                color: 'var(--text-primary)',
                cursor: 'pointer',
              }}
            >
              <Plus size={12} />
              <span>New Thread</span>
            </button>
          </div>

          {conversations.length === 0 ? (
            <div style={{ fontSize: 11.5, color: 'var(--text-tertiary)', padding: '8px 10px', borderRadius: 7, border: '1px dashed var(--border)' }}>
              No saved conversation threads yet.
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {conversations.map((c) => {
                const isActive = c.conversationId === activeConversationId;
                return (
                  <div
                    key={c.conversationId}
                    data-testid={`memory-conv-${c.conversationId}`}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                      padding: '8px 10px',
                      borderRadius: 8,
                      background: isActive ? 'var(--accent-subtle)' : 'var(--surface-subtle)',
                      border: `1px solid ${isActive ? 'var(--accent-border)' : 'var(--border)'}`,
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => void onSelectConversation(c.conversationId)}
                      style={{
                        background: 'none',
                        border: 'none',
                        padding: 0,
                        textAlign: 'left',
                        flex: 1,
                        cursor: 'pointer',
                        color: 'var(--text-primary)',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 650 }}>
                        <MessageSquare size={12} style={{ color: 'var(--accent)' }} />
                        <span>{c.title}</span>
                      </div>
                      <div className="font-mono" style={{ fontSize: 10.5, color: 'var(--text-tertiary)', marginTop: 2 }}>
                        {c.lastTurnNumber} turns · {c.pinnedFacts.length} pinned ·{' '}
                        {c.lastCompactedTurn > 0 ? `compacted ≤T${c.lastCompactedTurn}` : 'uncompacted'}
                      </div>
                    </button>
                    <button
                      type="button"
                      aria-label={`Delete conversation ${c.title}`}
                      onClick={() => void onDeleteConversation(c.conversationId)}
                      style={{
                        padding: '4px 7px',
                        borderRadius: 6,
                        background: 'var(--negative-subtle)',
                        border: '1px solid var(--negative-border)',
                        color: 'var(--negative)',
                        cursor: 'pointer',
                      }}
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Governance & Forget All */}
        <section
          style={{
            marginTop: 'auto',
            paddingTop: 10,
            borderTop: '1px solid var(--border)',
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 7, fontSize: 11, color: 'var(--text-tertiary)' }}>
            <ShieldCheck size={14} style={{ color: 'var(--positive)', flexShrink: 0, marginTop: 1 }} />
            <span>
              Retention policy (provisional pending D-13): threads expire after{' '}
              {snapshot?.retentionPolicy.conversationRetentionDays ?? 30} days; preferences stay until deleted. Zero raw financial rows are persisted.
            </span>
          </div>

          {!confirmForgetAll ? (
            <button
              type="button"
              data-testid="memory-forget-all-btn"
              onClick={() => setConfirmForgetAll(true)}
              style={{
                padding: '7px 12px',
                borderRadius: 7,
                fontSize: 12,
                fontWeight: 650,
                background: 'var(--negative-subtle)',
                border: '1px solid var(--negative-border)',
                color: 'var(--negative)',
                cursor: 'pointer',
              }}
            >
              Forget Everything SRIA Remembers
            </button>
          ) : (
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <span style={{ fontSize: 11.5, color: 'var(--negative)', flex: 1 }}>
                Permanently erase all saved preferences &amp; threads?
              </span>
              <button
                type="button"
                onClick={() => {
                  setConfirmForgetAll(false);
                  void onForgetAll();
                }}
                style={{
                  padding: '5px 10px',
                  borderRadius: 6,
                  fontSize: 11.5,
                  fontWeight: 700,
                  background: 'var(--negative)',
                  color: '#fff',
                  border: 'none',
                  cursor: 'pointer',
                }}
              >
                Confirm Erase
              </button>
              <button
                type="button"
                onClick={() => setConfirmForgetAll(false)}
                style={{
                  padding: '5px 10px',
                  borderRadius: 6,
                  fontSize: 11.5,
                  background: 'var(--surface-subtle)',
                  border: '1px solid var(--border)',
                  color: 'var(--text-secondary)',
                  cursor: 'pointer',
                }}
              >
                Cancel
              </button>
            </div>
          )}
        </section>
      </div>
    </div>
  );
};

