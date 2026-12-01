import React, { useState } from 'react';
import {
  AlertTriangle,
  Ban,
  Brain,
  Check,
  CheckCircle2,
  Clock,
  Edit2,
  Loader2,
  Plus,
  Search,
  ShieldCheck,
  X,
  XCircle,
} from 'lucide-react';
import type { AgentRunView } from '@sria/contracts';
import {
  filterAndGroupRuns,
  getRunDisplayTitle,
  type TaskFilterMode,
} from './workspace-format';
import { WORKSPACE_STRINGS } from '../../i18n/en';

export interface TaskRailProps {
  runs: AgentRunView[];
  activeRunId: string | null;
  pendingApprovalCount: number;
  isDrawer?: boolean;
  onCloseDrawer?: () => void;
  onNewTask: () => void;
  onSelectRun: (runId: string) => void;
  onRenameTask: (runId: string, title: string) => Promise<void>;
  onSearchServer?: (query: string) => void;
  onOpenMemory: () => void;
  onOpenApprovals: () => void;
}

function renderRunStateMeta(state: AgentRunView['state']): {
  icon: React.ReactNode;
  label: string;
  color: string;
} {
  if (state === 'COMPLETED') {
    return {
      icon: <CheckCircle2 size={12} style={{ color: 'var(--positive)' }} />,
      label: 'Completed',
      color: 'var(--positive)',
    };
  }
  if (state === 'FAILED') {
    return {
      icon: <XCircle size={12} style={{ color: 'var(--negative)' }} />,
      label: 'Failed',
      color: 'var(--negative)',
    };
  }
  if (state === 'CANCELLED') {
    return {
      icon: <Ban size={12} style={{ color: 'var(--text-secondary)' }} />,
      label: 'Cancelled',
      color: 'var(--text-secondary)',
    };
  }
  if (state === 'AWAITING_APPROVAL' || state === 'AWAITING_USER' || state === 'PAUSED') {
    return {
      icon: <AlertTriangle size={12} style={{ color: 'var(--warning)' }} />,
      label: state === 'AWAITING_APPROVAL' ? 'Needs Approval' : state === 'AWAITING_USER' ? 'Needs Input' : 'Paused',
      color: 'var(--warning)',
    };
  }
  return {
    icon: <Loader2 size={12} className="animate-spin" style={{ color: 'var(--accent)' }} />,
    label: 'Running',
    color: 'var(--accent)',
  };
}

/**
 * G2-09 Left Rail: Tasks, Run Search, Reopen History, Memory & Approval Shortcuts.
 */
export const TaskRail: React.FC<TaskRailProps> = ({
  runs,
  activeRunId,
  pendingApprovalCount,
  isDrawer = false,
  onCloseDrawer,
  onNewTask,
  onSelectRun,
  onRenameTask,
  onSearchServer,
  onOpenMemory,
  onOpenApprovals,
}) => {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<TaskFilterMode>('all');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');

  const grouped = filterAndGroupRuns(runs, query, filter);

  const handleSearchChange = (value: string) => {
    setQuery(value);
    onSearchServer?.(value);
  };

  const renderGroup = (title: string, items: AgentRunView[]) => {
    if (items.length === 0) return null;
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <div
          style={{
            fontSize: 10.5,
            fontWeight: 700,
            letterSpacing: '0.06em',
            textTransform: 'uppercase',
            color: 'var(--text-secondary)',
            padding: '0 4px',
          }}
        >
          {title} ({items.length})
        </div>
        {items.map((r) => {
          const meta = renderRunStateMeta(r.state);
          const isActive = r.runId === activeRunId;
          const displayTitle = getRunDisplayTitle(r);

          if (editingId === r.runId) {
            return (
              <form
                key={r.runId}
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (editTitle.trim()) {
                    await onRenameTask(r.runId, editTitle.trim());
                  }
                  setEditingId(null);
                }}
                style={{
                  padding: 8,
                  borderRadius: 8,
                  border: '1px solid var(--accent)',
                  background: 'var(--surface-subtle)',
                  display: 'flex',
                  gap: 6,
                }}
              >
                <input
                  type="text"
                  value={editTitle}
                  onChange={(e) => setEditTitle(e.target.value)}
                  aria-label="Rename task title"
                  autoFocus
                  style={{
                    flex: 1,
                    minWidth: 0,
                    fontSize: 12,
                    padding: '4px 7px',
                    borderRadius: 5,
                    border: '1px solid var(--border-strong)',
                    background: 'var(--surface)',
                    color: 'var(--text-primary)',
                  }}
                />
                <button
                  type="submit"
                  aria-label="Save task name"
                  style={{
                    padding: '4px 7px',
                    borderRadius: 5,
                    border: 'none',
                    background: 'var(--accent)',
                    color: 'var(--accent-contrast)',
                  }}
                >
                  <Check size={13} />
                </button>
              </form>
            );
          }

          return (
            <div
              key={r.runId}
              className={`sria-task-card ${isActive ? 'sria-task-card--active' : ''}`}
              style={{ position: 'relative' }}
            >
              <button
                type="button"
                data-testid={`task-rail-item-${r.runId}`}
                onClick={() => {
                  onSelectRun(r.runId);
                  onCloseDrawer?.();
                }}
                style={{
                  background: 'transparent',
                  border: 'none',
                  padding: 0,
                  textAlign: 'left',
                  width: '100%',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 4,
                }}
              >
                <div
                  style={{
                    fontSize: 12.5,
                    fontWeight: 650,
                    color: 'var(--text-primary)',
                    lineHeight: 1.35,
                    paddingRight: 32,
                    display: '-webkit-box',
                    WebkitLineClamp: 2,
                    WebkitBoxOrient: 'vertical',
                    overflow: 'hidden',
                  }}
                >
                  {displayTitle}
                </div>

                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, fontWeight: 650, color: meta.color }}>
                    {meta.icon}
                    <span>{meta.label}</span>
                  </span>
                  {r.startedAt && (
                    <span className="font-mono" style={{ fontSize: 10, color: 'var(--text-secondary)' }}>
                      <Clock size={10} style={{ display: 'inline', marginRight: 2 }} />
                      {new Date(r.startedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                    </span>
                  )}
                </div>
              </button>

              <button
                type="button"
                aria-label={`Rename ${displayTitle}`}
                data-testid={`rename-task-btn-${r.runId}`}
                onClick={(e) => {
                  e.stopPropagation();
                  setEditingId(r.runId);
                  setEditTitle(displayTitle);
                }}
                style={{
                  position: 'absolute',
                  top: 6,
                  right: 6,
                  minWidth: 26,
                  minHeight: 26,
                  padding: 5,
                  borderRadius: 5,
                  border: 'none',
                  background: 'transparent',
                  color: 'var(--text-secondary)',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <Edit2 size={12} />
              </button>
            </div>
          );
        })}
      </div>
    );
  };

  return (
    <aside
      aria-label="Tasks and Run History"
      data-testid="agent-task-rail"
      className={`sria-task-rail ${isDrawer ? 'sria-task-rail--drawer' : 'sria-task-rail--desktop'}`}
    >
      <div className="sria-task-rail__header">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <span style={{ fontSize: 13.5, fontWeight: 750, color: 'var(--text-primary)' }}>
            Tasks &amp; History
          </span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <button
              type="button"
              data-testid="new-agent-task-btn"
              onClick={() => {
                onNewTask();
                onCloseDrawer?.();
              }}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                padding: '4px 10px',
                borderRadius: 7,
                border: 'none',
                background: 'var(--accent)',
                color: 'var(--accent-contrast)',
                fontSize: 11.5,
                fontWeight: 650,
              }}
            >
              <Plus size={13} />
              <span>New Task</span>
            </button>
            {isDrawer && onCloseDrawer && (
              <button
                type="button"
                onClick={onCloseDrawer}
                aria-label="Close tasks drawer"
                style={{
                  padding: 5,
                  borderRadius: 6,
                  border: '1px solid var(--border-strong)',
                  background: 'var(--surface-subtle)',
                  color: 'var(--text-primary)',
                }}
              >
                <X size={14} />
              </button>
            )}
          </div>
        </div>

        <div style={{ position: 'relative' }}>
          <Search
            size={13}
            style={{
              position: 'absolute',
              left: 9,
              top: '50%',
              transform: 'translateY(-50%)',
              color: 'var(--text-secondary)',
            }}
          />
          <input
            type="search"
            data-testid="task-rail-search"
            aria-label="Search agent tasks and runs"
            placeholder="Search runs & history..."
            value={query}
            onChange={(e) => handleSearchChange(e.target.value)}
            style={{
              width: '100%',
              padding: '6px 10px 6px 28px',
              borderRadius: 7,
              border: '1px solid var(--border-strong)',
              background: 'var(--surface-subtle)',
              color: 'var(--text-primary)',
              fontSize: 12,
            }}
          />
        </div>

        <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }} role="tablist" aria-label="Filter runs by status">
          {(
            [
              ['all', 'All'],
              ['waiting', 'Waiting'],
              ['active', 'Active'],
              ['done', 'Done'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={filter === id}
              onClick={() => setFilter(id)}
              style={{
                padding: '3px 9px',
                borderRadius: 999,
                fontSize: 11,
                fontWeight: 650,
                border: `1px solid ${filter === id ? 'var(--accent)' : 'var(--border)'}`,
                background: filter === id ? 'var(--accent-subtle)' : 'var(--surface-subtle)',
                color: 'var(--text-primary)',
              }}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="sria-task-rail__list">
        {grouped.waiting.length === 0 && grouped.active.length === 0 && grouped.history.length === 0 ? (
          <div style={{ padding: '24px 8px', textAlign: 'center', fontSize: 12, color: 'var(--text-secondary)' }}>
            No matching tasks yet. Start a finance question on the canvas to track execution history.
          </div>
        ) : (
          <>
            {renderGroup('Waiting for You', grouped.waiting)}
            {renderGroup('In Progress', grouped.active)}
            {renderGroup('History', grouped.history)}
          </>
        )}
      </div>

      <div className="sria-task-rail__footer">
        <button
          type="button"
          data-testid="rail-approvals-btn"
          onClick={onOpenApprovals}
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '7px 10px',
            borderRadius: 7,
            border: '1px solid var(--border)',
            background: 'var(--surface)',
            color: 'var(--text-primary)',
            fontSize: 12,
            fontWeight: 650,
          }}
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
            <ShieldCheck size={14} style={{ color: 'var(--accent)' }} />
            <span>{WORKSPACE_STRINGS.nav.approvals}</span>
          </span>
          {pendingApprovalCount > 0 && (
            <span
              className="font-mono"
              style={{
                fontSize: 10.5,
                padding: '1px 7px',
                borderRadius: 999,
                background: 'var(--warning-subtle)',
                color: 'var(--warning)',
                border: '1px solid var(--warning-border)',
              }}
            >
              {pendingApprovalCount}
            </span>
          )}
        </button>

        <button
          type="button"
          data-testid="rail-memory-btn"
          onClick={onOpenMemory}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 7,
            padding: '7px 10px',
            borderRadius: 7,
            border: '1px solid var(--border)',
            background: 'var(--surface)',
            color: 'var(--text-primary)',
            fontSize: 12,
            fontWeight: 650,
          }}
        >
          <Brain size={14} style={{ color: 'var(--accent)' }} />
          <span>{WORKSPACE_STRINGS.nav.memory}</span>
        </button>
      </div>
    </aside>
  );
};

