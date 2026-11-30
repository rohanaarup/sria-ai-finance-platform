import React from 'react';
import { Copy, Check, FileText } from 'lucide-react';
import type { ReportDocument } from '@sria/contracts';

export interface ReportPreviewProps {
  report: ReportDocument;
  exportedContent?: { format: string; content: string; filename?: string } | null;
}

export const ReportPreview: React.FC<ReportPreviewProps> = ({ report, exportedContent }) => {
  const [format, setFormat] = React.useState<'preview' | 'markdown' | 'json'>('preview');
  const [copied, setCopied] = React.useState(false);

  const markdownText =
    exportedContent?.format === 'markdown'
      ? exportedContent.content
      : [
          `# ${report.title}`,
          '',
          `Generated: ${report.generatedAt} | Synthetic: ${report.isSynthetic ? 'Yes' : 'No'}`,
          '',
          report.summary,
          '',
          ...report.sections.flatMap((sec) => [`## ${sec.heading}`, sec.body, '']),
          `Source: ${report.citations.sourceSystem} (${report.citations.sourceType}) · Tier: ${report.citations.environmentTier}`,
        ].join('\n');

  const activeRaw = format === 'json' ? JSON.stringify(report, null, 2) : markdownText;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(activeRaw);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard may be unavailable in headless test environments
    }
  };

  return (
    <div
      data-testid="agent-report-preview"
      style={{
        background: 'var(--surface)',
        border: '1px solid var(--border-strong)',
        borderRadius: 10,
        padding: '12px 14px',
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
          <FileText size={14} style={{ color: 'var(--accent)' }} />
          <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--text-primary)' }}>{report.title}</span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          {(['preview', 'markdown', 'json'] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => setFormat(tab)}
              style={{
                fontSize: 11,
                fontWeight: 650,
                padding: '3px 8px',
                borderRadius: 6,
                border: '1px solid var(--border)',
                background: format === tab ? 'var(--accent)' : 'var(--surface-subtle)',
                color: format === tab ? 'var(--accent-contrast)' : 'var(--text-secondary)',
                cursor: 'pointer',
                textTransform: 'capitalize',
              }}
            >
              {tab}
            </button>
          ))}
          <button
            type="button"
            onClick={handleCopy}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              fontSize: 11,
              fontWeight: 600,
              padding: '3px 8px',
              borderRadius: 6,
              border: '1px solid var(--border)',
              background: 'var(--surface-subtle)',
              color: 'var(--text-secondary)',
              cursor: 'pointer',
            }}
          >
            {copied ? <Check size={11} style={{ color: 'var(--positive)' }} /> : <Copy size={11} />}
            <span>{copied ? 'Copied' : 'Copy'}</span>
          </button>
        </div>
      </div>

      {format === 'preview' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <p style={{ margin: 0, fontSize: 12.5, lineHeight: 1.5, color: 'var(--text-primary)' }}>
            {report.summary}
          </p>
          {report.sections.map((sec, idx) => (
            <div
              key={`${sec.heading}-${idx}`}
              style={{
                padding: '8px 10px',
                borderRadius: 7,
                background: 'var(--surface-subtle)',
                border: '1px solid var(--border)',
              }}
            >
              <div style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--text-primary)' }}>{sec.heading}</div>
              <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', marginTop: 2 }}>{sec.body}</div>
            </div>
          ))}
          <div className="font-mono" style={{ fontSize: 10.5, color: 'var(--text-tertiary)' }}>
            Source: {report.citations.sourceSystem} ({report.citations.sourceType}) · Tier: {report.citations.environmentTier} · Retrieved: {report.citations.retrievedAt}
          </div>
        </div>
      ) : (
        <pre
          className="font-mono"
          style={{
            margin: 0,
            padding: 10,
            borderRadius: 7,
            background: 'var(--surface-subtle)',
            border: '1px solid var(--border)',
            fontSize: 11,
            overflowX: 'auto',
            color: 'var(--text-secondary)',
            maxHeight: 280,
          }}
        >
          {activeRaw}
        </pre>
      )}
    </div>
  );
};
