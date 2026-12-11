/**
 * AgentService Handler (G2-05).
 *
 * Enforces fail-closed auth via AuthGuard.tenantContext and delegates run
 * orchestration to RunEngine. Never exposes runs across tenants or users.
 */
import cds from '@sap/cds';
import type { Request } from '@sap/cds';
import {
  DashboardSpecSchema,
  PlanEditPatchSchema,
  RunApprovalStatusEnum,
  RunBudgetSchema,
  RunStateEnum,
  ViewerContextSchema,
  VisibilityLevelEnum,
  type AgentRunView,
  type DashboardSpec,
  type RunApprovalStatus,
  type RunState,
  type VisibilityLevel
} from '@sria/contracts';
import { AuthGuard } from '../lib/auth/auth-guard.ts';
import { getTelemetryRuntime, runAuditCompletenessCheck } from '../lib/telemetry/index.ts';
import { ensureSemanticLoaded } from '../semantic/runtime.ts';
import { ApprovalError } from './approvals/approval-service.ts';
import { getCapabilityRuntime } from './capabilities/runtime.ts';
import { CAPABILITY_CLASSES, type CapabilityClass } from './capabilities/capability-switches.ts';
import { persistSwitch, persistDomains, persistDocument, deletePersistedDocument, loadCapabilityState } from './capabilities/capability-persistence.ts';
import { ScheduleError } from './scheduler/schedule-service.ts';
import { createEngineRunner, startScheduler } from './scheduler/schedule-runner.ts';
import { loadConfig } from '../lib/config/app-config.ts';
import { validateDocumentInput, parseResearchDomains } from './capabilities/admin-validation.ts';
import type { Sensitivity } from './capabilities/document-index.ts';
import {
  clampVisibility,
  projectRunViewForVisibility,
  resolveMaxVisibility
} from './visibility.ts';
import {
  getRunEngine,
  RunConcurrencyError,
  RunNotFoundError,
  RunRateLimitError
} from './runtime/run-engine.ts';

function parseOptionalVisibility(raw: string | undefined): VisibilityLevel | undefined {
  if (!raw) return undefined;
  const parsed = VisibilityLevelEnum.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}

function serializeRunForViewer(
  view: AgentRunView,
  roles: readonly string[],
  requested?: VisibilityLevel
): string {
  const effective = clampVisibility(requested, resolveMaxVisibility(roles));
  return JSON.stringify(projectRunViewForVisibility(view, effective));
}

export default class AgentServiceHandler extends cds.ApplicationService {
  async init() {
    const engine = getRunEngine();
    // G2-17: restore TenantAdmin-set capability state (switches, research domains, approved documents); never blocks start-up
    await loadCapabilityState(getCapabilityRuntime()).catch((e) => console.warn(`[G2-17] capability state not restored: ${e instanceof Error ? e.message : String(e)}`));
    // G2-17: recurring tasks fire only when the host opts in (AI_SCHEDULER=on); each firing is an ordinary governed run
    if (loadConfig().ai.scheduler) startScheduler(getCapabilityRuntime().schedules, createEngineRunner(engine));

    this.on('StartRun', async (req: Request) => {
      await ensureSemanticLoaded();
      const verified = AuthGuard.tenantContext(req, 'FinanceAnalyst');
      const data = req.data as {
        prompt?: string;
        conversationId?: string;
        requestJson?: string;
        currentSpecJson?: string;
        idempotencyKey?: string;
        budgetJson?: string;
        useLlmPlanner?: boolean;
        sync?: boolean;
      };

      if (!data.prompt && !data.requestJson) {
        return req.error(400, 'Either prompt or requestJson is required.');
      }

      let requestObj: any;
      if (data.requestJson) {
        try {
          requestObj = JSON.parse(data.requestJson);
          requestObj.organizationId = verified.organizationId;
          requestObj.userId = verified.userId;
        } catch {
          return req.error(400, 'Invalid requestJson payload.');
        }
      }

      let currentSpecObj: DashboardSpec | undefined;
      if (data.currentSpecJson) {
        try {
          currentSpecObj = DashboardSpecSchema.parse(JSON.parse(data.currentSpecJson));
          currentSpecObj.organizationId = verified.organizationId;
        } catch (err) {
          return req.error(400, `Invalid currentSpecJson: ${(err as Error).message}`);
        }
      }

      let budgetObj: any;
      if (data.budgetJson) {
        try {
          budgetObj = RunBudgetSchema.partial().parse(JSON.parse(data.budgetJson));
        } catch (err) {
          return req.error(400, `Invalid budgetJson: ${(err as Error).message}`);
        }
      }

      try {
        const view = await engine.startRun({
          prompt: data.prompt,
          conversationId: data.conversationId,
          request: requestObj,
          currentSpec: currentSpecObj,
          idempotencyKey: data.idempotencyKey,
          budget: budgetObj,
          useLlmPlanner: Boolean(data.useLlmPlanner),
          sync: Boolean(data.sync),
          ctx: {
            organizationId: verified.organizationId,
            userId: verified.userId,
            userRoles: verified.roles
          }
        });
        return { runJson: serializeRunForViewer(view, verified.roles) };
      } catch (err) {
        if (err instanceof RunConcurrencyError || err instanceof RunRateLimitError) {
          return req.error(429, err.message);
        }
        return req.error(400, (err as Error).message);
      }
    });

    this.on('GetRun', async (req: Request) => {
      const verified = AuthGuard.tenantContext(req, 'FinanceAnalyst');
      const { runId, visibility } = req.data as { runId: string; visibility?: string };
      if (!runId) return req.error(400, 'runId is required.');

      try {
        const view = await engine.getRun(runId, {
          organizationId: verified.organizationId,
          userId: verified.userId,
          userRoles: verified.roles
        });
        return { runJson: serializeRunForViewer(view, verified.roles, parseOptionalVisibility(visibility)) };
      } catch (err) {
        if (err instanceof RunNotFoundError) {
          return req.error(404, err.message);
        }
        return req.error(400, (err as Error).message);
      }
    });

    this.on('ListRuns', async (req: Request) => {
      const verified = AuthGuard.tenantContext(req, 'FinanceAnalyst');
      const { limit } = (req.data as { limit?: number }) ?? {};
      const maxVis = resolveMaxVisibility(verified.roles);

      const views = await engine.listRuns(
        {
          organizationId: verified.organizationId,
          userId: verified.userId,
          userRoles: verified.roles
        },
        limit ?? 20
      );
      return { runsJson: JSON.stringify(views.map((v) => projectRunViewForVisibility(v, maxVis))) };
    });

    this.on('CancelRun', async (req: Request) => {
      const verified = AuthGuard.tenantContext(req, 'FinanceAnalyst');
      const { runId, reason } = req.data as { runId: string; reason?: string };
      if (!runId) return req.error(400, 'runId is required.');

      try {
        const view = await engine.cancelRun(
          runId,
          {
            organizationId: verified.organizationId,
            userId: verified.userId,
            userRoles: verified.roles
          },
          reason || 'Cancelled by user.'
        );
        return { runJson: serializeRunForViewer(view, verified.roles) };
      } catch (err) {
        if (err instanceof RunNotFoundError) {
          return req.error(404, err.message);
        }
        return req.error(400, (err as Error).message);
      }
    });

    this.on('ProvideClarification', async (req: Request) => {
      await ensureSemanticLoaded();
      const verified = AuthGuard.tenantContext(req, 'FinanceAnalyst');
      const { runId, clarification } = req.data as { runId: string; clarification: string };
      if (!runId || !clarification) {
        return req.error(400, 'runId and clarification are required.');
      }

      try {
        const view = await engine.provideClarification(runId, clarification, {
          organizationId: verified.organizationId,
          userId: verified.userId,
          userRoles: verified.roles
        });
        return { runJson: serializeRunForViewer(view, verified.roles) };
      } catch (err) {
        if (err instanceof RunNotFoundError) {
          return req.error(404, err.message);
        }
        return req.error(400, (err as Error).message);
      }
    });

    this.on('RetryRun', async (req: Request) => {
      await ensureSemanticLoaded();
      const verified = AuthGuard.tenantContext(req, 'FinanceAnalyst');
      const { runId } = req.data as { runId: string };
      if (!runId) return req.error(400, 'runId is required.');

      try {
        const view = await engine.retryRun(runId, {
          organizationId: verified.organizationId,
          userId: verified.userId,
          userRoles: verified.roles
        });
        return { runJson: serializeRunForViewer(view, verified.roles) };
      } catch (err) {
        if (err instanceof RunNotFoundError) {
          return req.error(404, err.message);
        }
        if (err instanceof RunConcurrencyError || err instanceof RunRateLimitError) {
          return req.error(429, err.message);
        }
        return req.error(400, (err as Error).message);
      }
    });

    // ── G2-08: Policy & Human-in-the-Loop Operations ─────────────────────────

    this.on('ListApprovals', async (req: Request) => {
      const verified = AuthGuard.tenantContext(req, 'FinanceAnalyst');
      const { runId, status, limit } = (req.data as {
        runId?: string;
        status?: string;
        limit?: number;
      }) ?? {};

      let parsedStatus: RunApprovalStatus | undefined;
      if (status) {
        try {
          parsedStatus = RunApprovalStatusEnum.parse(status);
        } catch {
          return req.error(400, `Invalid approval status filter: '${status}'.`);
        }
      }

      const approvals = await engine.listApprovals(
        {
          organizationId: verified.organizationId,
          userId: verified.userId,
          userRoles: verified.roles
        },
        { runId, status: parsedStatus, limit: limit ?? 50 }
      );
      return { approvalsJson: JSON.stringify(approvals) };
    });

    this.on('ApproveStep', async (req: Request) => {
      await ensureSemanticLoaded();
      const verified = AuthGuard.tenantContext(req, 'FinanceAnalyst');
      const { approvalId, comment, sync } = req.data as {
        approvalId: string;
        comment?: string;
        sync?: boolean;
      };
      if (!approvalId) return req.error(400, 'approvalId is required.');

      try {
        const res = await engine.approveStep(
          approvalId,
          {
            organizationId: verified.organizationId,
            userId: verified.userId,
            userRoles: verified.roles
          },
          comment,
          { sync: Boolean(sync) }
        );
        return {
          approvalJson: JSON.stringify(res.approval),
          runJson: serializeRunForViewer(res.run, verified.roles)
        };
      } catch (err) {
        if (err instanceof ApprovalError) {
          return req.error(err.statusCode, err.message);
        }
        if (err instanceof RunNotFoundError) {
          return req.error(404, err.message);
        }
        return req.error(400, (err as Error).message);
      }
    });

    this.on('RejectStep', async (req: Request) => {
      const verified = AuthGuard.tenantContext(req, 'FinanceAnalyst');
      const { approvalId, comment } = req.data as {
        approvalId: string;
        comment?: string;
      };
      if (!approvalId) return req.error(400, 'approvalId is required.');

      try {
        const res = await engine.rejectStep(
          approvalId,
          {
            organizationId: verified.organizationId,
            userId: verified.userId,
            userRoles: verified.roles
          },
          comment
        );
        return {
          approvalJson: JSON.stringify(res.approval),
          runJson: serializeRunForViewer(res.run, verified.roles)
        };
      } catch (err) {
        if (err instanceof ApprovalError) {
          return req.error(err.statusCode, err.message);
        }
        if (err instanceof RunNotFoundError) {
          return req.error(404, err.message);
        }
        return req.error(400, (err as Error).message);
      }
    });

    this.on('PauseRun', async (req: Request) => {
      const verified = AuthGuard.tenantContext(req, 'FinanceAnalyst');
      const { runId, reason } = req.data as { runId: string; reason?: string };
      if (!runId) return req.error(400, 'runId is required.');

      try {
        const view = await engine.pauseRun(
          runId,
          {
            organizationId: verified.organizationId,
            userId: verified.userId,
            userRoles: verified.roles
          },
          reason || 'Paused by user at step boundary.'
        );
        return { runJson: JSON.stringify(view) };
      } catch (err) {
        if (err instanceof RunNotFoundError) return req.error(404, err.message);
        return req.error(400, (err as Error).message);
      }
    });

    this.on('ResumeRun', async (req: Request) => {
      await ensureSemanticLoaded();
      const verified = AuthGuard.tenantContext(req, 'FinanceAnalyst');
      const { runId, sync } = req.data as { runId: string; sync?: boolean };
      if (!runId) return req.error(400, 'runId is required.');

      try {
        const view = await engine.resumeRun(
          runId,
          {
            organizationId: verified.organizationId,
            userId: verified.userId,
            userRoles: verified.roles
          },
          { sync: Boolean(sync) }
        );
        return { runJson: serializeRunForViewer(view, verified.roles) };
      } catch (err) {
        if (err instanceof RunNotFoundError) return req.error(404, err.message);
        return req.error(400, (err as Error).message);
      }
    });

    this.on('RetryStep', async (req: Request) => {
      await ensureSemanticLoaded();
      const verified = AuthGuard.tenantContext(req, 'FinanceAnalyst');
      const { runId, stepId, sync } = req.data as { runId: string; stepId: string; sync?: boolean };
      if (!runId || !stepId) return req.error(400, 'runId and stepId are required.');

      try {
        const view = await engine.retryStep(
          runId,
          stepId,
          {
            organizationId: verified.organizationId,
            userId: verified.userId,
            userRoles: verified.roles
          },
          { sync: Boolean(sync) }
        );
        return { runJson: serializeRunForViewer(view, verified.roles) };
      } catch (err) {
        if (err instanceof RunNotFoundError) return req.error(404, err.message);
        return req.error(400, (err as Error).message);
      }
    });

    this.on('EditPlan', async (req: Request) => {
      await ensureSemanticLoaded();
      const verified = AuthGuard.tenantContext(req, 'FinanceAnalyst');
      const { runId, patchJson, sync } = req.data as {
        runId: string;
        patchJson: string;
        sync?: boolean;
      };
      if (!runId || !patchJson) return req.error(400, 'runId and patchJson are required.');

      let patchObj: any;
      try {
        patchObj = PlanEditPatchSchema.parse(JSON.parse(patchJson));
      } catch (err) {
        return req.error(400, `Invalid patchJson: ${(err as Error).message}`);
      }

      try {
        const view = await engine.editPlan(
          runId,
          patchObj,
          {
            organizationId: verified.organizationId,
            userId: verified.userId,
            userRoles: verified.roles
          },
          { sync: Boolean(sync) }
        );
        return { runJson: serializeRunForViewer(view, verified.roles) };
      } catch (err) {
        if (err instanceof RunNotFoundError) return req.error(404, err.message);
        return req.error(400, (err as Error).message);
      }
    });

    // ── G2-09: AGENT SRIA Workspace, Search, Visibility & Non-Sensitive Feedback ─

    this.on('GetViewerContext', async (req: Request) => {
      const verified = AuthGuard.tenantContext(req, 'FinanceAnalyst');
      const payload = ViewerContextSchema.parse({
        userId: verified.userId,
        organizationId: verified.organizationId,
        roles: [...verified.roles],
        maxVisibility: resolveMaxVisibility(verified.roles)
      });
      return { viewerJson: JSON.stringify(payload) };
    });

    this.on('SearchRuns', async (req: Request) => {
      const verified = AuthGuard.tenantContext(req, 'FinanceAnalyst');
      const { query, state, limit } = (req.data as {
        query?: string;
        state?: string;
        limit?: number;
      }) ?? {};

      let parsedState: RunState | undefined;
      if (state) {
        try {
          parsedState = RunStateEnum.parse(state);
        } catch {
          return req.error(400, `Invalid run state filter: '${state}'.`);
        }
      }

      const maxVis = resolveMaxVisibility(verified.roles);
      const runs = await engine.searchRuns(
        {
          organizationId: verified.organizationId,
          userId: verified.userId,
          userRoles: verified.roles
        },
        { query, state: parsedState, limit: limit ?? 30 }
      );
      return { runsJson: JSON.stringify(runs.map((r) => projectRunViewForVisibility(r, maxVis))) };
    });

    this.on('GetRunEvents', async (req: Request) => {
      const verified = AuthGuard.tenantContext(req, 'FinanceAnalyst');
      const { runId, afterSeq, visibility } = req.data as {
        runId: string;
        afterSeq?: number;
        visibility?: string;
      };
      if (!runId) return req.error(400, 'runId is required.');

      try {
        const events = await engine.getRunEvents(
          runId,
          {
            organizationId: verified.organizationId,
            userId: verified.userId,
            userRoles: verified.roles
          },
          {
            afterSeq: afterSeq ?? 0,
            requestedVisibility: parseOptionalVisibility(visibility)
          }
        );
        return { eventsJson: JSON.stringify(events) };
      } catch (err) {
        if (err instanceof RunNotFoundError) return req.error(404, err.message);
        return req.error(400, (err as Error).message);
      }
    });

    this.on('RenameTask', async (req: Request) => {
      const verified = AuthGuard.tenantContext(req, 'FinanceAnalyst');
      const { runId, title } = req.data as { runId: string; title: string };
      if (!runId || !title) return req.error(400, 'runId and title are required.');

      try {
        const view = await engine.renameTask(runId, title, {
          organizationId: verified.organizationId,
          userId: verified.userId,
          userRoles: verified.roles
        });
        return { runJson: serializeRunForViewer(view, verified.roles) };
      } catch (err) {
        if (err instanceof RunNotFoundError) return req.error(404, err.message);
        return req.error(400, (err as Error).message);
      }
    });

    this.on('SubmitFeedback', async (req: Request) => {
      const verified = AuthGuard.tenantContext(req, 'FinanceAnalyst');
      const { runId, rating, category, comment } = req.data as {
        runId: string;
        rating: string;
        category: string;
        comment?: string;
      };
      if (!runId || !rating || !category) {
        return req.error(400, 'runId, rating, and category are required.');
      }

      try {
        const fb = await engine.submitFeedback(
          {
            runId,
            rating: rating as any,
            category: category as any,
            ...(comment !== undefined ? { comment } : {})
          },
          {
            organizationId: verified.organizationId,
            userId: verified.userId,
            userRoles: verified.roles
          }
        );
        return { feedbackJson: JSON.stringify(fb) };
      } catch (err) {
        if (err instanceof RunNotFoundError) return req.error(404, err.message);
        return req.error(400, (err as Error).message);
      }
    });

    this.on('ListFeedback', async (req: Request) => {
      const verified = AuthGuard.tenantContext(req, 'FinanceAnalyst');
      const { runId } = req.data as { runId: string };
      if (!runId) return req.error(400, 'runId is required.');

      try {
        const list = await engine.listFeedback(runId, {
          organizationId: verified.organizationId,
          userId: verified.userId,
          userRoles: verified.roles
        });
        return { feedbacksJson: JSON.stringify(list) };
      } catch (err) {
        if (err instanceof RunNotFoundError) return req.error(404, err.message);
        return req.error(400, (err as Error).message);
      }
    });

    // G2-10: Read-only TenantAdmin Quality, §16 Telemetry & Audit Completeness endpoints
    this.on('GetQualityMetrics', async (req: Request) => {
      const verified = AuthGuard.tenantContext(req, 'TenantAdmin');
      const snapshot = await getTelemetryRuntime().buildAdminQualitySnapshot(verified.organizationId);
      return { qualityJson: JSON.stringify(snapshot) };
    });

    this.on('CheckAuditCompleteness', async (req: Request) => {
      const verified = AuthGuard.tenantContext(req, 'TenantAdmin');
      const { limit } = req.data as { limit?: number };
      const report = await runAuditCompletenessCheck({
        tenantId: verified.organizationId,
        limit: limit ?? 100
      });
      return { auditReportJson: JSON.stringify(report) };
    });

    // ── G2-17: capability switches and schedules ────────────────────────────────
    const capJson = (tenantId: string) => {
      const rt = getCapabilityRuntime();
      return JSON.stringify({ switches: rt.switches.snapshot(tenantId), audit: rt.switches.audit(tenantId), researchDomains: rt.research.allowlist.length });
    };
    const docsJson = (tenantId: string) => JSON.stringify(getCapabilityRuntime().documents.list(tenantId));

    this.on('AddDocument', async (req: Request) => {
      const verified = AuthGuard.tenantContext(req, 'TenantAdmin');
      const d = req.data as { documentId: string; title: string; text: string; owner: string; sensitivity: string; retentionDays: number };
      const problem = validateDocumentInput(d);
      if (problem) return req.error(400, problem);
      const doc = { documentId: d.documentId, title: d.title, text: d.text, owner: d.owner, sensitivity: d.sensitivity as Sensitivity, approved: true, retentionDays: d.retentionDays };
      getCapabilityRuntime().documents.add(verified.organizationId, doc);
      try { await persistDocument(verified.organizationId, doc); } catch (e) { getCapabilityRuntime().documents.remove(verified.organizationId, doc.documentId); throw e; }
      return { documentsJson: docsJson(verified.organizationId) };
    });
    this.on('ListDocuments', async (req: Request) => {
      const verified = AuthGuard.tenantContext(req, 'TenantAdmin');
      return { documentsJson: docsJson(verified.organizationId) };
    });
    this.on('RemoveDocument', async (req: Request) => {
      const verified = AuthGuard.tenantContext(req, 'TenantAdmin');
      const rid = (req.data as { documentId: string }).documentId;
      await deletePersistedDocument(verified.organizationId, rid);
      getCapabilityRuntime().documents.remove(verified.organizationId, rid);
      return { documentsJson: docsJson(verified.organizationId) };
    });
    this.on('SetResearchDomains', async (req: Request) => {
      const verified = AuthGuard.tenantContext(req, 'TenantAdmin');
      const parsed = parseResearchDomains((req.data as { domains?: string[] }).domains ?? []);
      if (typeof parsed === 'string') return req.error(400, parsed);
      const before = getCapabilityRuntime().research.allowlist;
      await persistDomains(parsed);
      getCapabilityRuntime().research.allowlist = parsed; void before;
      return { capabilitiesJson: capJson(verified.organizationId) };
    });

    const schedJson = (tenantId: string) => JSON.stringify(getCapabilityRuntime().schedules.list(tenantId));

    this.on('GetCapabilities', async (req: Request) => {
      const verified = AuthGuard.tenantContext(req, 'TenantAdmin');
      return { capabilitiesJson: capJson(verified.organizationId) };
    });

    this.on('SetCapability', async (req: Request) => {
      const verified = AuthGuard.tenantContext(req, 'TenantAdmin');
      const { capability, enabled } = req.data as { capability: string; enabled: boolean };
      if (!(CAPABILITY_CLASSES as readonly string[]).includes(capability)) return req.error(400, `Unknown capability "${capability}".`);
      const sw = getCapabilityRuntime().switches;
      sw.set(verified.organizationId, capability as CapabilityClass, Boolean(enabled), verified.userId, verified.roles);
      const last = sw.audit(verified.organizationId).at(-1)!;
      try { await persistSwitch(verified.organizationId, capability as CapabilityClass, Boolean(enabled), verified.userId, last.at); }
      catch (e) { sw.set(verified.organizationId, capability as CapabilityClass, !enabled, verified.userId, verified.roles); throw e; }
      return { capabilitiesJson: capJson(verified.organizationId) };
    });

    this.on('ListSchedules', async (req: Request) => {
      const verified = AuthGuard.tenantContext(req, 'FinanceAnalyst');
      return { schedulesJson: schedJson(verified.organizationId) };
    });

    const scheduleOp = (op: 'pause' | 'delete') => async (req: Request) => {
      const verified = AuthGuard.tenantContext(req, 'FinanceAnalyst');
      const { scheduleId } = req.data as { scheduleId: string };
      try { getCapabilityRuntime().schedules[op](verified.organizationId, scheduleId, verified.userId, verified.roles); }
      catch (e) { if (e instanceof ScheduleError) return req.error(e.code === 'FORBIDDEN' ? 403 : 404, e.message); throw e; }
      return { schedulesJson: schedJson(verified.organizationId) };
    };
    this.on('PauseSchedule', scheduleOp('pause'));
    this.on('DeleteSchedule', scheduleOp('delete'));

    return super.init();
  }
}

