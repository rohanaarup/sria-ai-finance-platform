import React from 'react';
import {
  ArrowRight,
  BarChart2,
  Bot,
  Brain,
  CheckCircle2,
  GitCompareArrows,
  LayoutGrid,
  ShieldCheck,
  Sparkles,
  TrendingUp,
} from 'lucide-react';
import type { SystemHealthStatus } from '../services/api-client';
import { SriaBotAvatar } from '../components/brand/SriaBotAvatar';

export interface HomeOverviewPageProps {
  systemStatus: SystemHealthStatus | null;
  recentRunCount: number;
  savedDashboardCount: number;
  pendingApprovalCount: number;
  onOpenAgentBot: () => void;
  onOpenTemplateStudio: () => void;
  onOpenActiveCanvas: () => void;
  onOpenDashboards: () => void;
  onOpenApprovals: () => void;
  onOpenMemory: () => void;
  onLaunchStarterPrompt: (prompt: string) => void;
}

const QUICK_LAUNCH_EXAMPLES = [
  {
    title: 'Executive P&L Summary',
    description: 'Revenue & net profit trajectory for Company 1000 in FY 2026.',
    prompt: 'Show revenue and net profit for company 1000 in 2026',
  },
  {
    title: 'Cross-Company Comparison',
    description: 'Compare performance between Company 1000 and Company 2000.',
    prompt: 'Compare revenue for company 1000 vs 2000 in FY 2026',
  },
  {
    title: 'Period Variance Driver Check',
    description: 'Investigate period 01 vs 02 revenue drivers with evidence.',
    prompt: 'Explain revenue variance for company 1000 between period 01 and 02 in 2026',
  },
];

/**
 * Guided Home Overview & Module Switchboard:
 * Prevents landing confusion by explaining each SRIA module and giving
 * immediate 1-click access to AGENT SRIA Bot, Template Studio, Dashboards & Governance.
 */
export const HomeOverviewPage: React.FC<HomeOverviewPageProps> = ({
  systemStatus,
  recentRunCount,
  savedDashboardCount,
  pendingApprovalCount,
  onOpenAgentBot,
  onOpenTemplateStudio,
  onOpenActiveCanvas,
  onOpenDashboards,
  onOpenApprovals,
  onOpenMemory,
  onLaunchStarterPrompt,
}) => {
  const backendUp = systemStatus?.backendReachable ?? false;
  const [botEngaged, setBotEngaged] = React.useState(false);

  return (
    <div className="sria-home-page animate-fade-in" data-testid="sria-home-overview">
      {/* Welcoming Animated Holographic Bot Command Deck */}
      <section className="sria-home-hero" aria-label="Welcome to AGENT SRIA">
        <div className="sria-home-hero__left">
          <div className="sria-home-hero__bot-row">
            <div
              className="sria-holo-stage"
              onMouseEnter={() => setBotEngaged(true)}
              onMouseLeave={() => setBotEngaged(false)}
            >
              <span className="sria-holo-stage__reticle sria-holo-stage__reticle--tl" />
              <span className="sria-holo-stage__reticle sria-holo-stage__reticle--tr" />
              <span className="sria-holo-stage__reticle sria-holo-stage__reticle--bl" />
              <span className="sria-holo-stage__reticle sria-holo-stage__reticle--br" />
              <SriaBotAvatar
                mood={botEngaged ? 'acting' : 'idle'}
                size="stage"
                speaking={botEngaged}
              />
              <div className="sria-holo-stage__chip font-mono">
                <span
                  style={{
                    width: 6,
                    height: 6,
                    borderRadius: '50%',
                    background: botEngaged ? '#38BDF8' : '#34D399',
                  }}
                />
                <span>{botEngaged ? 'Voice Link Active' : 'SRIA Core Ready'}</span>
              </div>
            </div>
            <div>
              <div
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '3px 10px',
                  borderRadius: 999,
                  background: 'var(--accent-subtle)',
                  border: '1px solid var(--accent-border)',
                  color: 'var(--accent)',
                  fontSize: 11,
                  fontWeight: 750,
                  letterSpacing: '0.04em',
                  marginBottom: 8,
                }}
              >
                <Sparkles size={12} />
                <span>GOVERNED SAP FINANCE PLATFORM</span>
              </div>
              <h1 style={{ margin: 0, fontSize: 27, fontWeight: 800, letterSpacing: '-0.025em', color: 'var(--text-primary)' }}>
                Welcome to Sria Analytics &amp; AGENT SRIA
              </h1>
              <p style={{ margin: '7px 0 0 0', fontSize: 14, color: 'var(--text-secondary)', maxWidth: '62ch', lineHeight: 1.55 }}>
                Choose the workspace that fits your task: converse with our animated{' '}
                <strong style={{ color: 'var(--text-primary)' }}>AGENT SRIA Bot</strong> for ad-hoc investigations,
                variance explanations &amp; approvals — or launch standardized KPI reports in{' '}
                <strong style={{ color: 'var(--text-primary)' }}>Template Studio</strong>.
              </p>
            </div>
          </div>

          <div className="sria-home-hero__actions">
            <button
              type="button"
              data-testid="home-open-agent-btn"
              onClick={onOpenAgentBot}
              className="sria-btn-hero-primary"
            >
              <Bot size={16} />
              <span>Start Chat with AGENT SRIA Bot</span>
              <ArrowRight size={15} />
            </button>

            <button
              type="button"
              data-testid="home-open-studio-btn"
              onClick={onOpenTemplateStudio}
              className="sria-btn-hero-secondary"
            >
              <LayoutGrid size={15} />
              <span>Browse Template Studio</span>
            </button>

            <span
              role="status"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                fontSize: 12,
                color: backendUp ? 'var(--positive)' : 'var(--warning)',
                fontWeight: 650,
                padding: '6px 10px',
                borderRadius: 8,
                background: backendUp ? 'var(--positive-subtle)' : 'var(--warning-subtle)',
                border: `1px solid ${backendUp ? 'var(--positive-border)' : 'var(--warning-border)'}`,
              }}
            >
              <CheckCircle2 size={14} />
              <span>
                {backendUp ? 'SAP CAP Runtime Online · Deterministic Math Verified' : 'Connecting to SAP CAP Runtime'}
              </span>
            </span>
          </div>
        </div>

        {/* 3-Step Visual Guide */}
        <aside className="sria-home-steps" aria-label="How SRIA works">
          <div style={{ fontSize: 11.5, fontWeight: 750, textTransform: 'uppercase', letterSpacing: '0.06em', color: 'var(--text-secondary)' }}>
            How AGENT SRIA Works
          </div>
          <ol className="sria-home-steps__list">
            <li>
              <span className="sria-step-num">1</span>
              <div>
                <strong>Ask or Pick a Scope</strong>
                <span>Type a finance question in AGENT SRIA Bot or choose a template in Studio.</span>
              </div>
            </li>
            <li>
              <span className="sria-step-num">2</span>
              <div>
                <strong>Inspect &amp; Approve Plan</strong>
                <span>SRIA validates entities against SAP catalog &amp; enforces policy gates.</span>
              </div>
            </li>
            <li>
              <span className="sria-step-num">3</span>
              <div>
                <strong>Verify Evidence</strong>
                <span>Every figure links directly to deterministic CAP query digests.</span>
              </div>
            </li>
          </ol>
        </aside>
      </section>

      {/* Clear Module Cards — Zero Ambiguity Between Modules */}
      <section aria-label="Workspace modules">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12, flexWrap: 'wrap', gap: 8 }}>
          <h2 style={{ margin: 0, fontSize: 16, fontWeight: 750, color: 'var(--text-primary)' }}>
            Explore Modules
          </h2>
          <span style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
            Every module runs on governed SAP CAP semantics and audit logging.
          </span>
        </div>

        <div className="sria-module-grid">
          <article className="sria-module-card sria-module-card--featured">
            <div className="sria-module-card__head">
              <SriaBotAvatar mood="idle" size="sm" />
              <span className="sria-module-pill">Recommended · Conversational AI</span>
            </div>
            <h3>AGENT SRIA Bot</h3>
            <p>
              Interactive AI finance agent workspace with animated assistant state, follow-up dialogue, cross-company
              comparisons, variance root-cause analysis, and live step telemetry.
            </p>
            <div className="sria-module-card__foot">
              <span className="font-mono" style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                {recentRunCount} tracked run(s)
              </span>
              <button type="button" onClick={onOpenAgentBot} className="sria-module-link">
                <span>Launch Agent Bot</span>
                <ArrowRight size={14} />
              </button>
            </div>
          </article>

          <article className="sria-module-card">
            <div className="sria-module-card__head">
              <SriaBotAvatar mood="verified" size="sm" />
              <span className="sria-module-pill sria-module-pill--neutral">Guided Builder · Powered by SRIA Bot</span>
            </div>
            <h3>Template Studio</h3>
            <p>
              Structured dashboard builder with pre-approved SAP templates and Company / Year / Metric pickers — zero
              prompt writing required. Powered by AGENT SRIA Bot under the hood.
            </p>
            <div className="sria-module-card__foot">
              <span className="font-mono" style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                5 certified templates
              </span>
              <button type="button" onClick={onOpenTemplateStudio} className="sria-module-link">
                <span>Open Studio</span>
                <ArrowRight size={14} />
              </button>
            </div>
          </article>

          <article className="sria-module-card">
            <div className="sria-module-card__head">
              <span className="sria-module-icon">
                <BarChart2 size={17} />
              </span>
              <span className="sria-module-pill sria-module-pill--neutral">BI Workspace</span>
            </div>
            <h3>Dashboards &amp; Canvas</h3>
            <p>
              Inspect your active KPI canvas with interactive Period/Company filters, toggle ledger breakdowns, export
              CSV/JSON, or open saved team reports.
            </p>
            <div className="sria-module-card__foot">
              <button type="button" onClick={onOpenActiveCanvas} className="sria-module-link">
                <span>Active Canvas</span>
                <ArrowRight size={13} />
              </button>
              <button type="button" onClick={onOpenDashboards} className="sria-module-link">
                <span>Saved ({savedDashboardCount})</span>
                <ArrowRight size={13} />
              </button>
            </div>
          </article>

          <article className="sria-module-card">
            <div className="sria-module-card__head">
              <span className="sria-module-icon">
                <ShieldCheck size={17} />
              </span>
              <span className="sria-module-pill sria-module-pill--neutral">Human-in-the-Loop</span>
            </div>
            <h3>Approvals &amp; Memory</h3>
            <p>
              Approve or reject high-impact execution plans before they run, and inspect or forget persistent workspace
              preferences remembered by SRIA Bot.
            </p>
            <div className="sria-module-card__foot">
              <button type="button" onClick={onOpenApprovals} className="sria-module-link">
                <span>Approvals ({pendingApprovalCount})</span>
                <ArrowRight size={13} />
              </button>
              <button type="button" onClick={onOpenMemory} className="sria-module-link">
                <Brain size={13} />
                <span>Memory</span>
              </button>
            </div>
          </article>
        </div>
      </section>

      {/* Instant 1-Click Examples into Agent Bot */}
      <section aria-label="Quick start financial questions" className="sria-home-examples">
        <div style={{ display: 'flex', alignItems: 'center', gap: 7, marginBottom: 10 }}>
          <TrendingUp size={15} style={{ color: 'var(--accent)' }} />
          <h2 style={{ margin: 0, fontSize: 14.5, fontWeight: 750, color: 'var(--text-primary)' }}>
            Or Jump Directly Into an Example with AGENT SRIA Bot
          </h2>
        </div>

        <div className="sria-home-examples__grid">
          {QUICK_LAUNCH_EXAMPLES.map((ex, i) => (
            <button
              key={i}
              type="button"
              data-testid={`home-quick-prompt-${i}`}
              onClick={() => onLaunchStarterPrompt(ex.prompt)}
              className="sria-example-card"
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <span style={{ fontWeight: 700, fontSize: 13, color: 'var(--text-primary)' }}>{ex.title}</span>
                <GitCompareArrows size={14} style={{ color: 'var(--accent)', flexShrink: 0 }} />
              </div>
              <span style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.4 }}>{ex.description}</span>
            </button>
          ))}
        </div>
      </section>
    </div>
  );
};

