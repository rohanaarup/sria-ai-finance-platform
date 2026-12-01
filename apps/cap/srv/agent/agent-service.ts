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
  type DashboardSpec,
  type RunApprovalStatus
} from '@sria/contracts';
import { AuthGuard } from '../lib/auth/auth-guard.ts';
import { ensureSemanticLoaded } from '../semantic/runtime.ts';
import { ApprovalError } from './approvals/approval-service.ts';
import {
  getRunEngine,
  RunConcurrencyError,
  RunNotFoundError,
  RunRateLimitError
} from './runtime/run-engine.ts';

export default class AgentServiceHandler extends cds.ApplicationService {
  async init() {
    const engine = getRunEngine();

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
        return { runJson: JSON.stringify(view) };
      } catch (err) {
        if (err instanceof RunConcurrencyError || err instanceof RunRateLimitError) {
          return req.error(429, err.message);
        }
        return req.error(400, (err as Error).message);
      }
    });

    this.on('GetRun', async (req: Request) => {
      const verified = AuthGuard.tenantContext(req, 'FinanceAnalyst');
      const { runId } = req.data as { runId: string };
      if (!runId) return req.error(400, 'runId is required.');

      try {
        const view = await engine.getRun(runId, {
          organizationId: verified.organizationId,
          userId: verified.userId,
          userRoles: verified.roles
        });
        return { runJson: JSON.stringify(view) };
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

      const views = await engine.listRuns(
        {
          organizationId: verified.organizationId,
          userId: verified.userId,
          userRoles: verified.roles
        },
        limit ?? 20
      );
      return { runsJson: JSON.stringify(views) };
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
        return { runJson: JSON.stringify(view) };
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
        return { runJson: JSON.stringify(view) };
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
        return { runJson: JSON.stringify(view) };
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
          runJson: JSON.stringify(res.run)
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
          runJson: JSON.stringify(res.run)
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
        return { runJson: JSON.stringify(view) };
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
        return { runJson: JSON.stringify(view) };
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
        return { runJson: JSON.stringify(view) };
      } catch (err) {
        if (err instanceof RunNotFoundError) return req.error(404, err.message);
        return req.error(400, (err as Error).message);
      }
    });

    return super.init();
  }
}

