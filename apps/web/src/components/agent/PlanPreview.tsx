import React, { useState } from 'react';
import {
  AlertTriangle,
  Check,
  Clock,
  Coins,
  Database,
  Edit3,
  Layers,
  ShieldAlert,
  X,
} from 'lucide-react';
import type { ApprovalRequestView, PlanEditPatch, PlanPreviewView } from '@sria/contracts';
import {
  buildSingleStepEditPatch,
  formatCostUsd,
  formatDurationEstimate,
  summarizePlanPreviewChanges,
} from './hitl-format';
import { StepRationale } from './ModelInfoPanel';

export interface PlanPreviewProps {
  runId: string;
  revision?: number;
  preview: PlanPreviewView;
  planApproval?: ApprovalRequestView | null;
  canApprove?: boolean;
  onApprove?: (approvalId: string, comment?: string) => Promise<void> | void;
  onReject?: (approvalId: string, comment?: string) => Promise<void> | void;
  onEditPlan?: (runId: string, patch: PlanEditPatch) => Promise<void> | void;
  onCancel?: (runId: string) => Promise<void> | void;
  /** G2-16: stepId -> redacted, display-only 'why' (plain text). Optional; absent for template plans/old runs. */
  rationales?: ReadonlyMap<string, string>;
}

/**
 * G2-08 Plan Preview card:
 * Shows planned steps, tools, entities/data touched, estimated duration/cost,
 * and exact impact (`whatChanges`) with Approve / Edit / Cancel actions.
 */
export const PlanPreview: React.FC<PlanPreviewProps> = ({
  runId,
  revision = 0,
  preview,
  planApproval,
  canApprove = true,
  onApprove,
  onReject,
  onEditPlan,
  onCancel,
  rationales,
}) => {
  const [editing, setEditing] = useState(false);
  const firstStep = preview.steps[0];
  const [editStepId, setEditStepId] = useState<string>(firstStep?.stepId ?? '');
  const [editCompanyCode, setEditCompanyCode] = useState<string>(preview.distinctEntities[0] ?? '1000');
  const [editFiscalYear, setEditFiscalYear] = useState<number>(2026);
  const [submitting, setSubmitting] = useState(false);

  const changes = summarizePlanPreviewChanges(preview);
  const pendingApproval = planApproval && planApproval.status === 'PENDING' ? planApproval : null;
  const dataClasses = [...new Set(preview.steps.map((s) => s.dataClass))];

  const handleEditSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onEditPlan || !editStepId) return;
    setSubmitting(true);
    try {
      await onEditPlan(
        runId,
        buildSingleStepEditPatch(editStepId, editCompanyCode, editFiscalYear)
      );
      setEditing(false);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section
      data-testid="agent-plan-preview"
      aria-label="Execution Plan Preview"
      style={{
        padding: '12px 14px',
        borderRadius: 9,
        background: 'var(--surface-subtle)',
        border: pendingApproval ? '1px solid var(--warning-border)' : '1px solid var(--border)',
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <Layers size={15} style={{ color: pendingApproval ? 'var(--warning)' : 'var(--accent)' }} />
          <span style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--text-primary)' }}>
            Plan Preview (Rev #{revision})
          </span>
          {preview.required && (
            <span
              style={{
                fontSize: 10.5,
                fontWeight: 650,
                padding: '2px 8px',
                borderRadius: 999,
                background: 'var(--warning-subtle)',
                color: 'var(--warning)',
                border: '1px solid var(--warning-border)',
              }}
            >
              Preview Gate Triggered
            </span>
          )}
        </div>

        <div
          className="font-mono"
          style={{ display: 'flex', alignItems: 'center', gap: 12, fontSize: 11, color: 'var(--text-secondary)' }}
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <Clock size={12} />
            {formatDurationEstimate(preview.estimatedDurationMs)}
          </span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <Coins size={12} />
            {formatCostUsd(preview.estimatedCostUsd)}
          </span>
          <span>{preview.stepCount} {preview.stepCount === 1 ? 'step' : 'steps'}</span>
        </div>
      </div>

      {/* Data Touched */}
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: 10,
          alignItems: 'center',
          fontSize: 11.5,
          color: 'var(--text-secondary)',
        }}
      >
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontWeight: 600 }}>
          <Database size={12} />
          Data touched:
        </span>
        <span>
          Entities: <strong>{preview.distinctEntities.length > 0 ? preview.distinctEntities.join(', ') : 'workspace only'}</strong>
        </span>
        {dataClasses.length > 0 && (
          <>
            <span>·</span>
            <span>
              Classes: <strong>{dataClasses.join(', ')}</strong>
            </span>
          </>
        )}
        {preview.metricsTouched.length > 0 && (
          <>
            <span>·</span>
            <span>Metrics: {preview.metricsTouched.join(', ')}</span>
          </>
        )}
      </div>

      {/* What Changes */}
      <div
        style={{
          padding: '7px 10px',
          borderRadius: 7,
          background: 'var(--surface)',
          border: '1px solid var(--border)',
          fontSize: 11.5,
          color: 'var(--text-primary)',
        }}
      >
        <div style={{ fontWeight: 650, fontSize: 11, color: 'var(--text-secondary)', marginBottom: 3 }}>
          What will change
        </div>
        <ul style={{ margin: 0, paddingLeft: 16, display: 'flex', flexDirection: 'column', gap: 2 }}>
          {changes.map((line, i) => (
            <li key={i}>{line}</li>
          ))}
        </ul>
      </div>

      {/* Planned steps summary */}
      <ol style={{ margin: 0, paddingLeft: 18, display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12 }}>
        {preview.steps.map((s) => (
          <li key={s.stepId} style={{ color: 'var(--text-primary)' }}>
            <span className="font-mono" style={{ fontSize: 11, fontWeight: 650 }}>
              {s.tool}
            </span>{' '}
            <span style={{ color: 'var(--text-secondary)' }}>({s.risk} risk) — {s.purpose}</span>
            {s.decision === 'REQUIRE_APPROVAL' && (
              <span
                style={{
                  marginLeft: 6,
                  fontSize: 10,
                  fontWeight: 700,
                  padding: '1px 6px',
                  borderRadius: 999,
                  background: 'var(--warning-subtle)',
                  color: 'var(--warning)',
                }}
              >
                Approval Needed
              </span>
            )}
            <StepRationale text={rationales?.get(s.stepId)} stepLabel={`step ${s.stepNumber}, ${s.tool}`} />
          </li>
        ))}
      </ol>

      {preview.required && preview.reason && (
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 6, fontSize: 11.5, color: 'var(--warning)' }}>
          <AlertTriangle size={13} style={{ flexShrink: 0, marginTop: 2 }} />
          <span>{preview.reason}</span>
        </div>
      )}

      {/* Optional inline parameter editor */}
      {editing && onEditPlan && (
        <form
          onSubmit={handleEditSubmit}
          data-testid="plan-preview-edit-form"
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: 8,
            alignItems: 'flex-end',
            padding: 10,
            borderRadius: 7,
            background: 'var(--surface)',
            border: '1px solid var(--accent-border)',
          }}
        >
          <label style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 11 }}>
            Step
            <select
              value={editStepId}
              onChange={(e) => setEditStepId(e.target.value)}
              style={{ padding: '4px 8px', borderRadius: 5, border: '1px solid var(--border)' }}
            >
              {preview.steps.map((s) => (
                <option key={s.stepId} value={s.stepId}>
                  {s.stepId} ({s.tool})
                </option>
              ))}
            </select>
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 11 }}>
            Company Code
            <input
              type="text"
              value={editCompanyCode}
              onChange={(e) => setEditCompanyCode(e.target.value)}
              style={{ padding: '4px 8px', width: 95, borderRadius: 5, border: '1px solid var(--border)' }}
            />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 11 }}>
            Fiscal Year
            <input
              type="number"
              min={2000}
              max={2100}
              value={editFiscalYear}
              onChange={(e) => setEditFiscalYear(Number(e.target.value))}
              style={{ padding: '4px 8px', width: 85, borderRadius: 5, border: '1px solid var(--border)' }}
            />
          </label>
          <button
            type="submit"
            disabled={submitting}
            style={{
              padding: '5px 11px',
              borderRadius: 6,
              background: 'var(--accent)',
              color: 'var(--accent-contrast)',
              border: 'none',
              fontSize: 11.5,
              fontWeight: 650,
              cursor: 'pointer',
            }}
          >
            Re-validate &amp; Save
          </button>
          <button
            type="button"
            onClick={() => setEditing(false)}
            style={{
              padding: '5px 10px',
              borderRadius: 6,
              background: 'transparent',
              color: 'var(--text-secondary)',
              border: '1px solid var(--border)',
              fontSize: 11.5,
              cursor: 'pointer',
            }}
          >
            Close Editor
          </button>
        </form>
      )}

      {/* Action row: Approve / Edit / Cancel */}
      {(pendingApproval || onEditPlan || onCancel) && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', paddingTop: 2 }}>
          {pendingApproval && canApprove && onApprove && (
            <button
              type="button"
              data-testid="plan-preview-approve-btn"
              disabled={submitting}
              onClick={async () => {
                setSubmitting(true);
                try {
                  await onApprove(pendingApproval.approvalId, 'Approved via Plan Preview');
                } finally {
                  setSubmitting(false);
                }
              }}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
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
              <Check size={13} />
              <span>Approve Plan</span>
            </button>
          )}
          {onEditPlan && (
            <button
              type="button"
              data-testid="plan-preview-edit-btn"
              disabled={submitting}
              onClick={() => setEditing((v) => !v)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                padding: '5px 11px',
                borderRadius: 6,
                background: 'var(--surface)',
                color: 'var(--text-primary)',
                border: '1px solid var(--border)',
                fontSize: 11.5,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              <Edit3 size={12} />
              <span>Edit Parameters</span>
            </button>
          )}
          {pendingApproval && onReject && (
            <button
              type="button"
              data-testid="plan-preview-reject-btn"
              disabled={submitting}
              onClick={async () => {
                setSubmitting(true);
                try {
                  await onReject(pendingApproval.approvalId, 'Rejected in Plan Preview');
                } finally {
                  setSubmitting(false);
                }
              }}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                padding: '5px 11px',
                borderRadius: 6,
                background: 'var(--negative-subtle)',
                color: 'var(--negative)',
                border: '1px solid var(--negative-border)',
                fontSize: 11.5,
                fontWeight: 650,
                cursor: 'pointer',
              }}
            >
              <X size={13} />
              <span>Reject &amp; Cancel</span>
            </button>
          )}
          {!pendingApproval && onCancel && (
            <button
              type="button"
              data-testid="plan-preview-cancel-btn"
              onClick={() => onCancel(runId)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                padding: '5px 11px',
                borderRadius: 6,
                background: 'transparent',
                color: 'var(--text-secondary)',
                border: '1px solid var(--border)',
                fontSize: 11.5,
                cursor: 'pointer',
              }}
            >
              <ShieldAlert size={12} />
              <span>Cancel Run</span>
            </button>
          )}
        </div>
      )}
    </section>
  );
};
