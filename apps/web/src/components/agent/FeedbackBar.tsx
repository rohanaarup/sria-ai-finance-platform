import React, { useState } from 'react';
import { CheckCircle2, ThumbsDown, ThumbsUp } from 'lucide-react';
import type { FeedbackCategory, FeedbackEventView, FeedbackRating } from '@sria/contracts';
import { WORKSPACE_STRINGS } from '../../i18n/en';

export interface FeedbackBarProps {
  runId: string;
  feedbacks?: FeedbackEventView[];
  onSubmitFeedback: (input: {
    runId: string;
    rating: FeedbackRating;
    category: FeedbackCategory;
    comment?: string;
  }) => Promise<unknown>;
}

const CATEGORIES: Array<{ id: FeedbackCategory; label: string }> = [
  { id: 'clarity', label: 'Clarity' },
  { id: 'accuracy', label: 'Accuracy' },
  { id: 'speed', label: 'Speed' },
  { id: 'control', label: 'Control' },
  { id: 'trust', label: 'Trust' },
  { id: 'other', label: 'Other' },
];

/**
 * G2-09 Non-Sensitive Run Feedback Bar:
 * Captures rating + category + optional qualitative UX note (server rejects any monetary amounts/ledger fields).
 */
export const FeedbackBar: React.FC<FeedbackBarProps> = ({
  runId,
  feedbacks = [],
  onSubmitFeedback,
}) => {
  const [rating, setRating] = useState<FeedbackRating | null>(null);
  const [category, setCategory] = useState<FeedbackCategory>('clarity');
  const [comment, setComment] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [justSubmitted, setJustSubmitted] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rating) return;
    setSubmitting(true);
    setErrorMsg(null);
    try {
      await onSubmitFeedback({
        runId,
        rating,
        category,
        ...(comment.trim() ? { comment: comment.trim() } : {}),
      });
      setComment('');
      setJustSubmitted(true);
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section
      data-testid="agent-feedback-bar"
      aria-label="Run Quality Feedback"
      style={{
        padding: '12px 14px',
        borderRadius: 10,
        background: 'var(--surface)',
        border: '1px solid var(--border)',
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--text-primary)' }}>
          {WORKSPACE_STRINGS.feedback.title}
        </span>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <button
            type="button"
            data-testid="feedback-thumbs-up"
            aria-pressed={rating === 'up'}
            onClick={() => {
              setRating('up');
              setJustSubmitted(false);
            }}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              padding: '5px 11px',
              borderRadius: 999,
              fontSize: 12,
              fontWeight: 650,
              border: `1px solid ${rating === 'up' ? 'var(--positive)' : 'var(--border-strong)'}`,
              background: rating === 'up' ? 'var(--positive-subtle)' : 'var(--surface-subtle)',
              color: rating === 'up' ? 'var(--positive)' : 'var(--text-primary)',
            }}
          >
            <ThumbsUp size={13} />
            <span>{WORKSPACE_STRINGS.feedback.helpful}</span>
          </button>

          <button
            type="button"
            data-testid="feedback-thumbs-down"
            aria-pressed={rating === 'down'}
            onClick={() => {
              setRating('down');
              setJustSubmitted(false);
            }}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              padding: '5px 11px',
              borderRadius: 999,
              fontSize: 12,
              fontWeight: 650,
              border: `1px solid ${rating === 'down' ? 'var(--negative)' : 'var(--border-strong)'}`,
              background: rating === 'down' ? 'var(--negative-subtle)' : 'var(--surface-subtle)',
              color: rating === 'down' ? 'var(--negative)' : 'var(--text-primary)',
            }}
          >
            <ThumbsDown size={13} />
            <span>{WORKSPACE_STRINGS.feedback.needsWork}</span>
          </button>
        </div>
      </div>

      {rating && (
        <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 11.5, color: 'var(--text-secondary)', fontWeight: 600 }}>Reason:</span>
            {CATEGORIES.map((c) => (
              <button
                key={c.id}
                type="button"
                aria-pressed={category === c.id}
                onClick={() => setCategory(c.id)}
                style={{
                  padding: '3px 9px',
                  borderRadius: 6,
                  fontSize: 11.5,
                  fontWeight: 600,
                  border: `1px solid ${category === c.id ? 'var(--accent)' : 'var(--border)'}`,
                  background: category === c.id ? 'var(--accent-subtle)' : 'var(--surface-subtle)',
                  color: 'var(--text-primary)',
                }}
              >
                {c.label}
              </button>
            ))}
          </div>

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <input
              type="text"
              data-testid="feedback-comment-input"
              aria-label="Feedback comment without financial numbers"
              placeholder={WORKSPACE_STRINGS.feedback.commentPlaceholder}
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              maxLength={400}
              style={{
                flex: '1 1 220px',
                padding: '6px 10px',
                borderRadius: 7,
                border: '1px solid var(--border-strong)',
                background: 'var(--surface-subtle)',
                color: 'var(--text-primary)',
                fontSize: 12,
              }}
            />
            <button
              type="submit"
              data-testid="feedback-submit-btn"
              disabled={submitting}
              style={{
                padding: '6px 14px',
                borderRadius: 7,
                background: 'var(--accent)',
                color: 'var(--accent-contrast)',
                border: 'none',
                fontSize: 12,
                fontWeight: 650,
              }}
            >
              {submitting ? 'Saving...' : WORKSPACE_STRINGS.feedback.submit}
            </button>
          </div>
        </form>
      )}

      {errorMsg && (
        <div role="alert" style={{ fontSize: 11.5, color: 'var(--negative)' }}>
          {errorMsg}
        </div>
      )}

      {(justSubmitted || feedbacks.length > 0) && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          {justSubmitted && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, color: 'var(--positive)' }}>
              <CheckCircle2 size={13} />
              <span>{WORKSPACE_STRINGS.feedback.submitted}</span>
            </div>
          )}
          {feedbacks.slice(0, 3).map((fb) => (
            <div
              key={fb.feedbackId}
              className="font-mono"
              style={{ fontSize: 11, color: 'var(--text-secondary)' }}
            >
              [{fb.rating === 'up' ? '👍' : '👎'} {fb.category}]{fb.comment ? ` ${fb.comment}` : ''}
            </div>
          ))}
        </div>
      )}
    </section>
  );
};

