/**
 * @sria/contracts Root Barrel Export
 * Central exports for schemas, types, enums, and baseline catalogs.
 */

// Health & System
export * from './health.js';

// Finance Domain Vocabulary & Registry Contracts
export * from './finance-metrics.js';

// Requests & Clarifications
export * from './dashboard-request.js';

// Planning & Execution Contracts
export * from './data-plan.js';

// Results & DTOs
export * from './metric-result.js';

// Compiled Dashboard Specifications
export * from './dashboard-spec.js';

// Synthetic Golden Fixtures
export * from './fixtures/synthetic-fixtures.js';
export * from './fixtures/synthetic-fixtures-v2.js';
export * from './fixtures/synthetic-plan-v1.js';

// Semantic layer (G2-01): metric versions, formulas, lineage, glossary
export * from './semantic.js';

// Data product (G2-02): FinancialPerformance query/result, provenance v2, quality flags, adapter capabilities
export * from './data-product.js';
export * from './platform.js';
export * from './data-version.js';
export * from './variance.js';
export * from './bi.js';

// G2-04: AgentGoal and evaluation case formats
export * from './agent-goal.js';
export * from './eval-case.js';

// G2-05: Agent runtime, plans, and structured event stream
export * from './agent-run.js';
export * from './rationale.js';
export * from './plan.js';
export * from './agent-event.js';

// G2-06: Governed tool manifests, analytical results, and skills
export * from './tool-manifest.js';

// G2-07: Context, Memory & Compaction
export * from './context-memory.js';

// G2-08: Policy Engine & Human-in-the-Loop Approvals
export * from './policy-approval.js';

// G2-09: AGENT SRIA Workspace, Visibility & Feedback
export * from './workspace-feedback.js';

// G2-10: Quality, Observability & Reliability Gate
export * from './quality-telemetry.js';
