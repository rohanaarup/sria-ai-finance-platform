import React, { useState } from 'react';
import { Check, Clock, Lock, ShieldCheck, X } from 'lucide-react';
import type { ApprovalRequestView } from '@sria/contracts';
import { approvalStatusLabel, formatRemainingTtl } from './hitl-format';

export interface ApprovalCardProps {
  approval: ApprovalRequestView;
  canDecide?: boolean;
  onApprove?: (approvalId: string, comment?: string) => Promise<void> | void;
  onReject?: (approvalId: string, comment?: string) => Promise<void> | void;
}

/**
 * In-run bound Approval Card (G2-08):
 * Displays bound `(runId, stepId, tool, argsHash)`, policy `reasonCode`, plain reason,
 * D-15 separation notice, and Approve/Reject controls.
 */
export const ApprovalCard: React.FC<ApprovalCardProps> = ({
  approval,
  canDecide = true,
  onApprove,
  onReject,
}) => {
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);

  const ttl = formatRemainingTtl(approval.expiresAt);
  const isPending = approval.status === 'PENDING' && !ttl.expired;

  const runDecision = async (kind: 'approve' | 'reject') => {
    setBusy(true);
    try {
      if (kind === 'approve' && onApprove) {
        await onApprove(approval.approvalId, comment.trim() || undefined);
      } else if (kind === 'reject' && onReject) {
        await onReject(approval.approvalId, comment.trim() || undefined);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <article
      data-testid={`approval-card-${approval.approvalId}`}
      aria-label={`Approval request for ${approval.tool}`}
      style={{
        padding: '11px 13px',
        borderRadius: 9,
        background: isPending ? 'var(--warning-subtle)' : 'var(--surface-subtle)',
        border: `1px solid ${isPending ? 'var(--warning-border)' : 'var(--border)'}`,
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
          <ShieldCheck size={15} style={{ color: isPending ? 'var(--warning)' : 'var(--text-secondary)' }} />
          <span className="font-mono" style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-primary)' }}>
            {approval.tool}
          </span>
          <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>({approval.scope})</span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11 }}>
          <span className="font-mono" style={{ color: 'var(--text-tertiary)' }} title={approval.argsHash}>
            hash:{approval.argsHash.slice(0, 10)}
          </span>
          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              fontWeight: 650,
              color: ttl.expired ? 'var(--negative)' : 'var(--warning)',
            }}
          >
            <Clock size={11} />
            {approval.status === 'PENDING' ? ttl.label : approvalStatusLabel(approval.status)}
          </span>
        </div>
      </div>

      <div style={{ fontSize: 12, color: 'var(--text-primary)', lineHeight: 1.45 }}>
        <span className="font-mono" style={{ fontSize: 10.5, fontWeight: 700, marginRight: 6 }}>
          [{approval.reasonCode}]
        </span>
        {approval.reason}
      </div>

      {approval.requiresSeparateApprover && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 11, color: 'var(--text-secondary)' }}>
          <Lock size={11} />
          <span>Decision D-15: Requires an independent second approver (different from requester {approval.requesterId}).</span>
        </div>
      )}

      {isPending && canDecide && (onApprove || onReject) && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', paddingTop: 2 }}>
          <input
            type="text"
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            placeholder="Optional audit comment..."
            aria-label="Approval decision comment"
            style={{
              flex: '1 1 180px',
              padding: '5px 8px',
              borderRadius: 6,
              border: '1px solid var(--border)',
              background: 'var(--surface)',
              color: 'var(--text-primary)',
              fontSize: 11.5,
            }}
          />
          {onApprove && (
            <button
              type="button"
              data-testid={`approve-btn-${approval.approvalId}`}
              disabled={busy}
              onClick={() => void runDecision('approve')}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                padding: '5px 12px',
                borderRadius: 6,
                background: 'var(--positive)',
                color: '#fff',
                border: 'none',
                fontSize: 11.5,
                fontWeight: 650,
                cursor: 'pointer',
              }}
            >
              <Check size={12} />
              <span>Approve</span>
            </button>
          )}
          {onReject && (
            <button
              type="button"
              data-testid={`reject-btn-${approval.approvalId}`}
              disabled={busy}
              onClick={() => void runDecision('reject')}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                padding: '5px 12px',
                borderRadius: 6,
                background: 'var(--negative-subtle)',
                color: 'var(--negative)',
                border: '1px solid var(--negative-border)',
                fontSize: 11.5,
                fontWeight: 650,
                cursor: 'pointer',
              }}
            >
              <X size={12} />
              <span>Reject</span>
            </button>
          )}
        </div>
      )}

      {approval.status !== 'PENDING' && approval.decidedBy && (
        <div className="font-mono" style={{ fontSize: 10.5, color: 'var(--text-secondary)' }}>
          Decision: {approval.status} by {approval.decidedBy}
          {approval.comment ? ` — "${approval.comment}"` : ''}
        </div>
      )}
    </article>
  );
};

