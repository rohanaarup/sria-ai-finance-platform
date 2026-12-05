/**
 * Typed Policy Table (G2-08, Decisions D-14 & D-15).
 *
 * Pure declarative policy rules over trusted metadata:
 *   (tool name / category, tool manifest risk & approval, verified roles, environment tier,
 *    data class, entity authorization, scope expansion, cost estimate) -> ALLOW | REQUIRE_APPROVAL | DENY
 *
 * Security invariant: Free-text user prompts, LLM prose, or model-supplied goal flags
 * NEVER enter this table. Only verified code/token/manifest attributes are evaluated.
 */
import type {
  PolicyDecision,
  PolicyReasonCode,
  ToolApproval,
  ToolDataClass,
  ToolRisk
} from '@sria/contracts';
import type { EnvironmentTier } from '../../lib/config/app-config.ts';

export interface PolicyRuleSpec {
  ruleId: string;
  description: string;
  priority: number;
  tools?: readonly string[];
  tiers?: readonly EnvironmentTier[];
  risks?: readonly ToolRisk[];
  dataClasses?: readonly ToolDataClass[];
  approvals?: readonly ToolApproval[];
  requireScopeExpansion?: boolean;
  decision: PolicyDecision;
  reasonCode: PolicyReasonCode;
  orgWide: boolean;
  requiresSeparateApprover: boolean;
}

export const WRITE_BACK_TOOL_PATTERNS: readonly RegExp[] = [
  /^(post|write|update|patch|insert|book|reverse)_/i,
  /^sap_write/i,
  /^modify_erp/i,
  /^delete_ledger/i,
  /^post_journal/i,
  /^post_accounting/i
];

export const EXTERNAL_EXFIL_TOOLS: ReadonlySet<string> = new Set([
  'send_email',
  'post_webhook',
  'external_export'
]);

/**
 * Typed policy table rules ordered by deterministic evaluation precedence.
 * Decisions D-14 and D-15 provisional defaults are marked explicitly.
 */
export const POLICY_RULES: readonly PolicyRuleSpec[] = [
  {
    ruleId: 'POL-SENSITIVE-SHARE',
    description: 'D-14/D-15: share_dashboard grants workspace/org access and requires separate second-person approval.',
    priority: 100,
    tools: ['share_dashboard'],
    decision: 'REQUIRE_APPROVAL',
    reasonCode: 'APPROVAL_SENSITIVE_SHARE',
    orgWide: true,
    requiresSeparateApprover: true
  },
  {
    ruleId: 'POL-SENSITIVE-DELETE',
    description: 'D-14/D-15: delete_dashboard archives persisted tenant dashboard and requires second-person approval.',
    priority: 101,
    tools: ['delete_dashboard'],
    decision: 'REQUIRE_APPROVAL',
    reasonCode: 'APPROVAL_SENSITIVE_DELETE',
    orgWide: true,
    requiresSeparateApprover: true
  },
  {
    ruleId: 'POL-SENSITIVE-EXPORT',
    description: 'D-14: export_report materializes portable financial artifacts and requires bound human approval.',
    priority: 102,
    tools: ['export_report'],
    decision: 'REQUIRE_APPROVAL',
    reasonCode: 'APPROVAL_SENSITIVE_EXPORT',
    orgWide: false,
    requiresSeparateApprover: false
  },
  {
    ruleId: 'POL-MANIFEST-APPROVAL',
    description: 'Any §11 manifest declaring approval=always or on-share or risk=high requires human approval.',
    priority: 110,
    approvals: ['always', 'on-share'],
    decision: 'REQUIRE_APPROVAL',
    reasonCode: 'APPROVAL_HIGH_RISK_TOOL',
    orgWide: false,
    requiresSeparateApprover: false
  },
  {
    ruleId: 'POL-HIGH-RISK',
    description: 'Any high-risk tool requires human approval.',
    priority: 111,
    risks: ['high'],
    decision: 'REQUIRE_APPROVAL',
    reasonCode: 'APPROVAL_HIGH_RISK_TOOL',
    orgWide: false,
    requiresSeparateApprover: false
  },
  {
    ruleId: 'POL-PROD-WORKSPACE-PERSIST',
    description: 'Workspace mutation tools (save_dashboard, refresh_dashboard) require approval in production tier.',
    priority: 120,
    tools: ['save_dashboard', 'refresh_dashboard'],
    tiers: ['production'],
    decision: 'REQUIRE_APPROVAL',
    reasonCode: 'APPROVAL_ELEVATED_TIER',
    orgWide: false,
    requiresSeparateApprover: false
  },
  {
    ruleId: 'POL-PROD-ANOMALY',
    description: 'Provisional detect_anomalies requires approval in pilot/production until D-11 Finance sign-off.',
    priority: 121,
    tools: ['detect_anomalies'],
    tiers: ['pilot', 'production'],
    decision: 'REQUIRE_APPROVAL',
    reasonCode: 'APPROVAL_ELEVATED_TIER',
    orgWide: false,
    requiresSeparateApprover: false
  },
  {
    ruleId: 'POL-ALLOW-ANOMALY-DEV',
    description: 'Allow provisional detect_anomalies in mock/local tiers for permitted Finance roles.',
    priority: 200,
    tools: ['detect_anomalies'],
    tiers: ['mock', 'local'],
    decision: 'ALLOW',
    reasonCode: 'ALLOW_PROVISIONAL_READ',
    orgWide: false,
    requiresSeparateApprover: false
  },
  {
    ruleId: 'POL-ALLOW-WORKSPACE-PERSIST-NONPROD',
    description: 'Allow save_dashboard and refresh_dashboard in mock/local/pilot for authorized manager/admin roles.',
    priority: 210,
    tools: ['save_dashboard', 'refresh_dashboard'],
    tiers: ['mock', 'local', 'pilot'],
    decision: 'ALLOW',
    reasonCode: 'ALLOW_PERSIST_WORKSPACE',
    orgWide: false,
    requiresSeparateApprover: false
  },
  {
    ruleId: 'POL-ALLOW-PRESENTATION',
    description: 'Allow local presentation/layout dashboard edits with zero external side effects.',
    priority: 220,
    tools: ['modify_dashboard', 'create_dashboard'],
    decision: 'ALLOW',
    reasonCode: 'ALLOW_PRESENTATION_LOCAL',
    orgWide: false,
    requiresSeparateApprover: false
  },
  {
    ruleId: 'POL-ALLOW-ANALYTIC',
    description: 'Allow deterministic comparative, variance, and trend analytic tools for authorized roles.',
    priority: 230,
    tools: ['compare_entities', 'compare_periods', 'explain_variance', 'analyze_trend', 'get_variance_vs_plan'],
    decision: 'ALLOW',
    reasonCode: 'ALLOW_ANALYTIC_LOW_RISK',
    orgWide: false,
    requiresSeparateApprover: false
  },
  {
    ruleId: 'POL-ALLOW-READ',
    description: 'Allow read-only governed finance & platform tools for authorized roles.',
    priority: 240,
    tools: [
      'get_finance_metrics',
      'get_finance_breakdown',
      'reopen_dashboard',
      'get_metric_definition',
      'search_glossary',
      'get_data_provenance',
      'get_run_status',
      'build_report',
      'list_data_sources',
      'open_bi_report'
    ],
    decision: 'ALLOW',
    reasonCode: 'ALLOW_READ_LOW_RISK',
    orgWide: false,
    requiresSeparateApprover: false
  }
];

