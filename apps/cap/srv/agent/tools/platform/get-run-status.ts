/**
 * Approved Tool P1: get_run_status (§11 Manifest).
 *
 * Reads the persisted state, step summary, budget usage, and traceId of an
 * AgentRun owned by the requesting `(tenantId, userId)`. Never returns cross-tenant
 * or cross-user runs.
 */
import { z } from 'zod';
import { RunBudgetUsageSchema } from '@sria/contracts';
import type { ExecutionContext } from '../../../ai/tool-registry.ts';
import { runDb } from '../../runtime/db-helper.ts';
import type { ToolManifest } from '../manifest.ts';

export const GetRunStatusInputSchema = z.object({
  runId: z.string().min(1).max(80)
}).strict();

export type GetRunStatusInput = z.infer<typeof GetRunStatusInputSchema>;

export const GetRunStatusOutputSchema = z.object({
  found: z.boolean(),
  runId: z.string(),
  state: z.string(),
  stepCount: z.number().int().nonnegative(),
  usage: RunBudgetUsageSchema,
  traceId: z.string().nullable(),
  failureCode: z.string().nullable()
});
export type GetRunStatusOutput = z.infer<typeof GetRunStatusOutputSchema>;

export function createGetRunStatusTool(): ToolManifest<GetRunStatusInput, GetRunStatusOutput> {
  return {
    name: 'get_run_status',
    version: '1.0.0',
    family: 'platform',
    priority: 'P1',
    purpose: 'Inspect the current persisted status, step count, budget usage, and traceId of an agent run.',
    input: GetRunStatusInputSchema,
    output: GetRunStatusOutputSchema,
    permissions: ['FinanceAnalyst', 'FinanceManager', 'TenantAdmin'],
    risk: 'low',
    approval: 'never',
    idempotency: 'pure',
    timeoutMs: 5_000,
    retry: { max: 1, on: ['TRANSIENT'] },
    dataClass: 'metadata',
    digestFields: ['found', 'runId', 'state', 'stepCount', 'usage', 'traceId', 'failureCode'],
    audit: {
      action: 'TOOL_GET_RUN_STATUS',
      fields: ['runId', 'state', 'found']
    },
    failure: {
      userMessage: 'Unable to look up the requested agent run status.',
      recoverable: true
    },
    outputDigest: (o) => ({
      found: o.found,
      runId: o.runId,
      state: o.state,
      stepCount: o.stepCount,
      usage: o.usage,
      traceId: o.traceId,
      failureCode: o.failureCode
    }),
    async execute(input, ctx: ExecutionContext): Promise<GetRunStatusOutput> {
      const targetRunId = input.runId;
      const row = await runDb(async (db) => {
        const rows = await db.run(
          SELECT.from('sria.finance.AgentRuns')
            .columns('ID', 'state', 'usageJson', 'traceId', 'failureCode')
            .where({ ID: targetRunId, tenantId: ctx.organizationId, userId: ctx.userId })
            .limit(1)
        );
        return rows?.[0] ?? null;
      });

      if (!row) {
        return {
          found: false,
          runId: targetRunId,
          state: 'NOT_FOUND',
          stepCount: 0,
          usage: { steps: 0, toolCalls: 0, replans: 0, modelCalls: 0, tokens: 0, elapsedMs: 0 },
          traceId: null,
          failureCode: null
        };
      }

      const steps = await runDb(async (db) => {
        const rows = await db.run(
          SELECT.from('sria.finance.AgentSteps')
            .columns('ID')
            .where({ run_ID: targetRunId, tenantId: ctx.organizationId })
        );
        return Array.isArray(rows) ? rows.length : 0;
      });

      const usage = RunBudgetUsageSchema.parse(
        row.usageJson ? JSON.parse(row.usageJson) : {}
      );

      return {
        found: true,
        runId: String(row.ID),
        state: String(row.state),
        stepCount: typeof steps === 'number' ? steps : 0,
        usage,
        traceId: row.traceId ?? null,
        failureCode: row.failureCode ?? null
      };
    }
  };
}

