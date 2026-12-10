import React, { useMemo, useState } from 'react';
import {
  Activity,
  FileSearch,
  GitBranch,
  Lock,
  PanelRightClose,
  Radio,
  Shield,
  Terminal,
  X,
} from 'lucide-react';
import type {
  AgentEvent,
  AgentRunView,
  VisibilityLevel,
} from '@sria/contracts';
import { ToolCard } from './ToolCard';
import { RunControls } from './RunControls';
import { ModelBadge, RunFailureNotice, SafeModeBanner } from './ModelInfoPanel';
import { ContextUsed } from '../memory/ContextUsed';
import {
  allowedVisibilityLevels,
  collectStepRationales,
  computeVirtualWindow,
} from './workspace-format';
import { WORKSPACE_STRINGS } from '../../i18n/en';

export interface ActivityPanelProps {
  run: AgentRunView | null;
  events: AgentEvent[];
  streamMode: 'sse' | 'polling' | 'idle';
  visibility: VisibilityLevel;
  maxVisibility: VisibilityLevel;
  isDrawer?: boolean;
  onChangeVisibility: (next: VisibilityLevel) => void;
  onCloseOrCollapse: () => void;
  onOpenEvidence: () => void;
  onPause?: (runId: string) => void;
  onResume?: (runId: string) => void;
  onCancel?: (runId: string) => void;
  onRetry?: (runId: string) => void;
  onRetryStep?: (runId: string, stepId: string) => void;
}

const VIRTUAL_THRESHOLD = 40;
const VIRTUAL_ITEM_HEIGHT = 48;
const VIRTUAL_VIEWPORT_HEIGHT = 280;

/**
 * G2-09 Right Panel: Collapsible Agent Activity Inspector (Drawer on <= 1180px).
 * Enforces role-bounded User | Details | Admin views and virtualizes long timelines.
 */
export const ActivityPanel: React.FC<ActivityPanelProps> = ({
  run,
  events,
  streamMode,
  visibility,
  maxVisibility,
  isDrawer = false,
  onChangeVisibility,
  onCloseOrCollapse,
  onOpenEvidence,
  onPause,
  onResume,
  onCancel,
  onRetry,
  onRetryStep,
}) => {
  const [activeTab, setActiveTab] = useState<'timeline' | 'governance' | 'admin'>('timeline');
  const [scrollTop, setScrollTop] = useState(0);

  const permittedLevels = useMemo(
    () => allowedVisibilityLevels(maxVisibility),
    [maxVisibility]
  );

  const argsByStep = useMemo(() => {
    const map = new Map<string, Record<string, unknown>>();
    for (const ev of events) {
      if (ev.stepId && ev.tool?.argsRedacted) {
        map.set(ev.stepId, ev.tool.argsRedacted);
      }
    }
    return map;
  }, [events]);

  const rationales = useMemo(() => collectStepRationales(run, events), [run, events]);

  const effectiveTab =
    activeTab === 'admin' && visibility !== 'admin'
      ? 'timeline'
      : activeTab === 'governance' && visibility === 'user'
        ? 'timeline'
        : activeTab;

  const useVirtual = events.length > VIRTUAL_THRESHOLD;
  const vWin = useVirtual
    ? computeVirtualWindow(events.length, scrollTop, VIRTUAL_ITEM_HEIGHT, VIRTUAL_VIEWPORT_HEIGHT, 6)
    : { startIndex: 0, endIndex: events.length, offsetTopPx: 0, totalHeightPx: 0 };

  const visibleEvents = events.slice(vWin.startIndex, vWin.endIndex);

  return (
    <aside
      aria-label="Agent Activity Inspector"
      data-testid="agent-activity-panel"
      className={`sria-activity-panel ${isDrawer ? 'sria-activity-panel--drawer' : 'sria-activity-panel--desktop'}`}
    >
      <div className="sria-activity-panel__header">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
            <Activity size={15} style={{ color: 'var(--accent)' }} />
            <span style={{ fontSize: 13.5, fontWeight: 750, color: 'var(--text-primary)' }}>
              Agent Activity
            </span>
            <span
              title={streamMode === 'sse' ? 'Streaming live via SSE' : 'Synced'}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                fontSize: 10.5,
                color: streamMode === 'sse' ? 'var(--positive)' : 'var(--text-secondary)',
              }}
            >
              <Radio size={11} />
              <span>{streamMode === 'sse' ? 'Live' : streamMode === 'polling' ? 'Polling' : 'Synced'}</span>
            </span>
          </div>

          <button
            type="button"
            onClick={onCloseOrCollapse}
            aria-label={isDrawer ? 'Close activity drawer' : 'Collapse activity panel'}
            data-testid="activity-collapse-btn"
            style={{
              padding: 5,
              borderRadius: 6,
              border: '1px solid var(--border-strong)',
              background: 'var(--surface-subtle)',
              color: 'var(--text-primary)',
            }}
          >
            {isDrawer ? <X size={14} /> : <PanelRightClose size={14} />}
          </button>
        </div>

        {/* Role-gated visibility mode selector */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, flexWrap: 'wrap' }}>
          <div
            role="group"
            aria-label="Inspector visibility level"
            style={{ display: 'inline-flex', borderRadius: 7, border: '1px solid var(--border)', overflow: 'hidden' }}
          >
            {permittedLevels.map((lvl) => {
              const selected = visibility === lvl;
              const label =
                lvl === 'user'
                  ? WORKSPACE_STRINGS.visibility.user
                  : lvl === 'details'
                    ? WORKSPACE_STRINGS.visibility.details
                    : WORKSPACE_STRINGS.visibility.admin;
              return (
                <button
                  key={lvl}
                  type="button"
                  data-testid={`visibility-mode-${lvl}`}
                  aria-pressed={selected}
                  onClick={() => onChangeVisibility(lvl)}
                  style={{
                    padding: '4px 9px',
                    fontSize: 11,
                    fontWeight: 650,
                    border: 'none',
                    background: selected ? 'var(--accent)' : 'var(--surface-subtle)',
                    color: selected ? 'var(--accent-contrast)' : 'var(--text-primary)',
                  }}
                >
                  {label}
                </button>
              );
            })}
          </div>

          {run && (
            <button
              type="button"
              data-testid="activity-open-evidence-btn"
              onClick={onOpenEvidence}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                padding: '4px 8px',
                borderRadius: 6,
                border: '1px solid var(--border-strong)',
                background: 'var(--surface-subtle)',
                color: 'var(--text-primary)',
                fontSize: 11,
                fontWeight: 650,
              }}
            >
              <FileSearch size={12} />
              <span>Evidence</span>
            </button>
          )}
        </div>

        {/* Sub-tabs inside Activity Panel */}
        <div role="tablist" aria-label="Activity sections" style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <button
            type="button"
            role="tab"
            aria-selected={effectiveTab === 'timeline'}
            onClick={() => setActiveTab('timeline')}
            style={{
              padding: '3px 9px',
              borderRadius: 6,
              fontSize: 11,
              fontWeight: 650,
              border: `1px solid ${effectiveTab === 'timeline' ? 'var(--accent)' : 'var(--border)'}`,
              background: effectiveTab === 'timeline' ? 'var(--accent-subtle)' : 'var(--surface-subtle)',
              color: 'var(--text-primary)',
            }}
          >
            Timeline &amp; Tools
          </button>

          {visibility !== 'user' && (
            <button
              type="button"
              role="tab"
              data-testid="activity-tab-governance"
              aria-selected={effectiveTab === 'governance'}
              onClick={() => setActiveTab('governance')}
              style={{
                padding: '3px 9px',
                borderRadius: 6,
                fontSize: 11,
                fontWeight: 650,
                border: `1px solid ${effectiveTab === 'governance' ? 'var(--accent)' : 'var(--border)'}`,
                background: effectiveTab === 'governance' ? 'var(--accent-subtle)' : 'var(--surface-subtle)',
                color: 'var(--text-primary)',
              }}
            >
              Policy &amp; Context
            </button>
          )}

          {visibility === 'admin' && (
            <button
              type="button"
              role="tab"
              data-testid="activity-tab-admin"
              aria-selected={effectiveTab === 'admin'}
              onClick={() => setActiveTab('admin')}
              style={{
                padding: '3px 9px',
                borderRadius: 6,
                fontSize: 11,
                fontWeight: 650,
                border: `1px solid ${effectiveTab === 'admin' ? 'var(--accent)' : 'var(--border)'}`,
                background: effectiveTab === 'admin' ? 'var(--accent-subtle)' : 'var(--surface-subtle)',
                color: 'var(--text-primary)',
              }}
            >
              Admin
            </button>
          )}
        </div>
      </div>

      <div className="sria-activity-panel__body">
        {!run && events.length === 0 ? (
          <div style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.5, padding: '14px 4px' }}>
            Submit a task or select a run from history to watch step execution, policy checks, evidence, and live events.
            <div style={{ marginTop: 8, fontSize: 11, color: 'var(--text-secondary)' }}>
              {WORKSPACE_STRINGS.visibility.cotNotice}
            </div>
          </div>
        ) : (
          <>
            {/* Run Controls + Live ARIA Region */}
            {run && (
              <RunControls
                run={run}
                onPause={onPause}
                onResume={onResume}
                onCancel={onCancel}
                onRetry={onRetry}
                onRetryStep={onRetryStep}
              />
            )}

            {/* G2-16: MOCK / REPLAY / LIVE badge, provider, models, cost estimate */}
            {run && <ModelBadge run={run} />}
            <SafeModeBanner run={run} events={events} />
            {run && <RunFailureNotice run={run} />}

            {/* Compact Budget Meter */}
            {run && (
              <div
                className="font-mono"
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  gap: 8,
                  padding: '7px 9px',
                  borderRadius: 7,
                  background: 'var(--surface-subtle)',
                  border: '1px solid var(--border)',
                  fontSize: 10.5,
                  color: 'var(--text-secondary)',
                }}
              >
                <span>Steps {run.usage.steps}/{run.budget.maxSteps}</span>
                <span>Tools {run.usage.toolCalls}/{run.budget.maxToolCalls}</span>
                <span>Replans {run.usage.replans}/{run.budget.maxReplans}</span>
                <span>{run.usage.elapsedMs}ms</span>
                {visibility === 'admin' && (
                  <>
                    <span>Models {run.usage.modelCalls}/{run.budget.maxModelCalls}</span>
                    <span>Tokens {run.usage.tokens}/{run.budget.maxTokens}</span>
                  </>
                )}
              </div>
            )}

            {effectiveTab === 'timeline' && (
              <>
                {run && run.steps.length > 0 && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                    <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--text-secondary)' }}>
                      Tool Steps ({run.steps.length})
                    </div>
                    {run.steps.map((step) => (
                      <ToolCard
                        key={`${step.revision}-${step.stepId}`}
                        step={step}
                        argsRedacted={argsByStep.get(step.stepId) ?? null}
                        canInspectDetails={visibility !== 'user'}
                        rationale={rationales.get(step.stepId) ?? null}
                      />
                    ))}
                  </div>
                )}

                {run && run.revisions.length > 0 && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 11, fontWeight: 700, color: 'var(--warning)' }}>
                      <GitBranch size={12} />
                      <span>Plan Revisions ({run.revisions.length})</span>
                    </div>
                    {run.revisions.map((rev) => (
                      <div
                        key={rev.revision}
                        style={{
                          padding: '6px 9px',
                          borderRadius: 7,
                          fontSize: 11.5,
                          background: 'var(--warning-subtle)',
                          border: '1px solid var(--warning-border)',
                          color: 'var(--text-primary)',
                        }}
                      >
                        <strong>Rev #{rev.revision}:</strong> {rev.reason}
                      </div>
                    ))}
                  </div>
                )}

                {events.length > 0 && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--text-secondary)' }}>
                      Event Stream ({events.length}){useVirtual ? ' · Virtualized' : ''}
                    </div>
                    {useVirtual ? (
                      <div
                        data-testid="virtualized-event-stream"
                        role="log"
                        aria-label="Agent event log"
                        onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
                        style={{
                          height: VIRTUAL_VIEWPORT_HEIGHT,
                          overflowY: 'auto',
                          border: '1px solid var(--border)',
                          borderRadius: 8,
                          padding: '0 8px',
                          position: 'relative',
                        }}
                      >
                        <div style={{ height: vWin.totalHeightPx, position: 'relative' }}>
                          <div style={{ transform: `translateY(${vWin.offsetTopPx}px)` }}>
                            {visibleEvents.map((ev) => (
                              <div
                                key={ev.seq}
                                style={{
                                  height: VIRTUAL_ITEM_HEIGHT,
                                  display: 'flex',
                                  flexDirection: 'column',
                                  justifyContent: 'center',
                                  borderBottom: '1px solid var(--border)',
                                  fontSize: 11,
                                  overflow: 'hidden',
                                }}
                              >
                                <div className="font-mono" style={{ fontSize: 10, color: 'var(--text-secondary)' }}>
                                  #{ev.seq} [{ev.type}] · {ev.visibility}
                                </div>
                                <div style={{ color: 'var(--text-primary)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                  {ev.summary}
                                </div>
                              </div>
                            ))}
                          </div>
                        </div>
                      </div>
                    ) : (
                      <div role="log" aria-label="Agent event log">
                        <ol
                          data-testid="agent-event-list"
                          style={{
                            margin: 0,
                            padding: '0 0 0 16px',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 5,
                            fontSize: 11.5,
                          }}
                        >
                          {events.map((ev) => (
                            <li key={ev.seq} style={{ color: 'var(--text-primary)', lineHeight: 1.4 }}>
                              <span className="font-mono" style={{ fontSize: 10, color: 'var(--text-secondary)' }}>
                                #{ev.seq} [{ev.type}]
                              </span>{' '}
                              <span>{ev.summary}</span>
                            </li>
                          ))}
                        </ol>
                      </div>
                    )}
                  </div>
                )}
              </>
            )}

            {effectiveTab === 'governance' && visibility !== 'user' && run && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {run.contextUsed && <ContextUsed contextUsed={run.contextUsed} />}

                {run.policyDecisions && run.policyDecisions.length > 0 && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 11.5, fontWeight: 700, color: 'var(--text-primary)' }}>
                      <Shield size={13} style={{ color: 'var(--accent)' }} />
                      <span>Policy Decisions ({run.policyDecisions.length})</span>
                    </div>
                    {run.policyDecisions.map((pd, i) => (
                      <div
                        key={i}
                        style={{
                          padding: '7px 9px',
                          borderRadius: 7,
                          border: '1px solid var(--border)',
                          background: 'var(--surface-subtle)',
                          fontSize: 11,
                        }}
                      >
                        <div className="font-mono" style={{ fontWeight: 700, color: 'var(--text-primary)' }}>
                          {pd.tool} → {pd.decision} ({pd.reasonCode})
                        </div>
                        <div style={{ color: 'var(--text-secondary)', marginTop: 2 }}>{pd.reason}</div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {effectiveTab === 'admin' && visibility === 'admin' && run && (
              <div
                data-testid="admin-diagnostics-panel"
                style={{
                  padding: 11,
                  borderRadius: 8,
                  border: '1px solid var(--border-strong)',
                  background: 'var(--surface-subtle)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                  fontSize: 11.5,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 700, color: 'var(--text-primary)' }}>
                  <Terminal size={13} style={{ color: 'var(--accent)' }} />
                  <span>TenantAdmin Diagnostics</span>
                </div>
                <div className="font-mono" style={{ color: 'var(--text-secondary)' }}>
                  traceId: {run.traceId ?? 'none'}
                </div>
                <div className="font-mono" style={{ color: 'var(--text-secondary)' }}>
                  failureCode: {run.failureCode ?? 'none'}
                </div>
                <div className="font-mono" style={{ color: 'var(--text-secondary)' }}>
                  modelCalls: {run.usage.modelCalls} · tokens: {run.usage.tokens}
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 11, color: 'var(--text-secondary)', marginTop: 2 }}>
                  <Lock size={11} />
                  <span>{WORKSPACE_STRINGS.visibility.cotNotice}</span>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </aside>
  );
};

