import React, { useEffect, useState } from 'react';
import { RefreshCw, ShieldCheck, X } from 'lucide-react';
import type { ApprovalRequestView } from '@sria/contracts';
import { ApprovalCard } from './ApprovalCard';
import { filterInboxApprovals } from './hitl-format';

export interface ApprovalInboxProps {
  open: boolean;
  onClose: () => void;
  approvals: ApprovalRequestView[];
  isLoading?: boolean;
  onRefresh: () => void;
  onApprove: (approvalId: string, comment?: string) => Promise<void>;
  onReject: (approvalId: string, comment?: string) => Promise<void>;
}

/**
 * Global Approval Inbox modal (G2-08):
 * Lists pending and historical policy approvals in the caller's tenant.
 */
export const ApprovalInbox: React.FC<ApprovalInboxProps> = ({
  open,
  onClose,
  approvals,
  isLoading = false,
  onRefresh,
  onApprove,
  onReject,
}) => {
  const [filter, setFilter] = useState<'PENDING' | 'ALL'>('PENDING');

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const visible = filterInboxApprovals(approvals, filter);
  const pendingCount = approvals.filter((a) => a.status === 'PENDING').length;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="approval-inbox-title"
      data-testid="approval-inbox-dialog"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 60,
        background: 'rgba(15, 23, 42, 0.45)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 20,
      }}
    >
      <div
        style={{
          width: '100%',
          maxWidth: 720,
          maxHeight: '85vh',
          background: 'var(--surface)',
          border: '1px solid var(--border-strong)',
          borderRadius: 12,
          boxShadow: 'var(--shadow-lg)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        }}
      >
        <div
          style={{
            padding: '14px 18px',
            borderBottom: '1px solid var(--border)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <ShieldCheck size={18} style={{ color: 'var(--accent)' }} />
            <h2 id="approval-inbox-title" style={{ margin: 0, fontSize: 15, fontWeight: 700, color: 'var(--text-primary)' }}>
              Policy Approval Inbox ({pendingCount} pending)
            </h2>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <button
              type="button"
              onClick={onRefresh}
              disabled={isLoading}
              aria-label="Refresh approval inbox"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                padding: '4px 9px',
                borderRadius: 6,
                border: '1px solid var(--border)',
                background: 'var(--surface-subtle)',
                color: 'var(--text-secondary)',
                fontSize: 11.5,
                cursor: 'pointer',
              }}
            >
              <RefreshCw size={12} />
              <span>Refresh</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close approval inbox"
              style={{
                background: 'none',
                border: 'none',
                color: 'var(--text-secondary)',
                padding: 4,
                cursor: 'pointer',
              }}
            >
              <X size={16} />
            </button>
          </div>
        </div>

        <div
          style={{
            padding: '8px 18px',
            borderBottom: '1px solid var(--border)',
            display: 'flex',
            gap: 8,
          }}
        >
          {(['PENDING', 'ALL'] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => setFilter(tab)}
              style={{
                padding: '4px 10px',
                borderRadius: 6,
                fontSize: 11.5,
                fontWeight: 650,
                cursor: 'pointer',
                border: '1px solid var(--border)',
                background: filter === tab ? 'var(--accent)' : 'var(--surface-subtle)',
                color: filter === tab ? 'var(--accent-contrast)' : 'var(--text-secondary)',
              }}
            >
              {tab === 'PENDING' ? `Pending (${pendingCount})` : `All (${approvals.length})`}
            </button>
          ))}
        </div>

        <div style={{ padding: 16, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 10 }}>
          {visible.length === 0 ? (
            <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', padding: '20px 0', textAlign: 'center' }}>
              No {filter === 'PENDING' ? 'pending' : 'recorded'} approval requests for your organization.
            </div>
          ) : (
            visible.map((a) => (
              <ApprovalCard
                key={a.approvalId}
                approval={a}
                onApprove={onApprove}
                onReject={onReject}
              />
            ))
          )}
        </div>
      </div>
    </div>
  );
};

