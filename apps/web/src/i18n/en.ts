import { HONEST_STATE_LABELS } from '../components/agent/workspace-format';

/**
 * i18n-Ready UI String Catalog (English Default — G2-09).
 */
export const WORKSPACE_STRINGS = {
  brand: {
    title: 'AGENT SRIA',
    subtitle: 'Governed SAP Finance Intelligence',
    heroTitle: 'Ask SRIA to analyze SAP finance performance',
    heroSubtitle:
      'Goal-driven orchestration across governed metrics, deterministic comparisons, variance drivers, and human-approved actions.',
  },
  nav: {
    agentWorkspace: 'AGENT SRIA',
    legacyStudio: 'Quick Studio',
    activeCanvas: 'Dashboard Canvas',
    dashboards: 'My Dashboards',
    memory: 'What SRIA remembers',
    approvals: 'Approvals',
    tasksDrawer: 'Tasks & History',
    activityDrawer: 'Agent Activity',
  },
  honestStates: HONEST_STATE_LABELS,
  visibility: {
    user: 'User',
    details: 'Details',
    admin: 'Admin',
    cotNotice: 'Private chain-of-thought is never stored or displayed.',
  },
  feedback: {
    title: 'Rate this run',
    helpful: 'Helpful',
    needsWork: 'Needs work',
    commentPlaceholder: 'Optional UX/quality note (no monetary amounts or account numbers)...',
    submit: 'Send Feedback',
    submitted: 'Thank you — feedback recorded cleanly without financial data.',
  },
} as const;
