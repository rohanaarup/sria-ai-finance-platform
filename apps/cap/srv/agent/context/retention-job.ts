/**
 * Retention & TTL Cleanup Job (G2-07, §10, Decision D-13).
 *
 * Purges expired Turns, ConversationSummaries, Conversations, and (if configured)
 * expired UserPreferences when `expiresAt <= asOf`.
 *
 * Supports an injected/controlled clock (`asOf?: Date`) for deterministic testing
 * and logs counts only (metadata-only) to `AuditEvents`.
 */
import { randomUUID } from 'node:crypto';
import { runDb } from '../runtime/db-helper.ts';

export interface RetentionCleanupReport {
  ranAt: string;
  deletedTurns: number;
  deletedSummaries: number;
  deletedConversations: number;
  deletedPreferences: number;
}

export async function runRetentionCleanup(opts: {
  asOf?: Date;
  tenantId?: string;
} = {}): Promise<RetentionCleanupReport> {
  const cutoffIso = (opts.asOf ?? new Date()).toISOString();
  const report: RetentionCleanupReport = {
    ranAt: cutoffIso,
    deletedTurns: 0,
    deletedSummaries: 0,
    deletedPreferences: 0,
    deletedConversations: 0
  };

  await runDb(async (db) => {
    // In SQL/SQLite, `expiresAt <= cutoffIso` strictly ignores NULL rows and compares ISO timestamps cleanly.
    const expiredWhere = {
      expiresAt: { '<=': cutoffIso },
      ...(opts.tenantId ? { tenantId: opts.tenantId } : {})
    };

    // 1. Identify expired Turns and delete them
    const expiredTurns: Array<{ ID: string }> = await db.run(
      SELECT.from('sria.finance.Turns').columns('ID').where(expiredWhere)
    );
    if (expiredTurns.length > 0) {
      const ids = expiredTurns.map((r) => r.ID);
      await db.run(DELETE.from('sria.finance.Turns').where({ ID: { in: ids } }));
      report.deletedTurns = ids.length;
    }

    // 2. Identify expired ConversationSummaries and delete them
    const expiredSummaries: Array<{ ID: string }> = await db.run(
      SELECT.from('sria.finance.ConversationSummaries').columns('ID').where(expiredWhere)
    );
    if (expiredSummaries.length > 0) {
      const ids = expiredSummaries.map((r) => r.ID);
      await db.run(DELETE.from('sria.finance.ConversationSummaries').where({ ID: { in: ids } }));
      report.deletedSummaries = ids.length;
    }

    // 3. Identify expired Conversations; purge any remaining child turns/summaries first, then parent rows
    const expiredConvs: Array<{ ID: string }> = await db.run(
      SELECT.from('sria.finance.Conversations').columns('ID').where(expiredWhere)
    );
    if (expiredConvs.length > 0) {
      const convIds = expiredConvs.map((r) => r.ID);
      const childTurns: Array<{ ID: string }> = await db.run(
        SELECT.from('sria.finance.Turns').columns('ID').where({ conversation_ID: { in: convIds } })
      );
      if (childTurns.length > 0) {
        await db.run(DELETE.from('sria.finance.Turns').where({ ID: { in: childTurns.map((c) => c.ID) } }));
        report.deletedTurns += childTurns.length;
      }
      const childSums: Array<{ ID: string }> = await db.run(
        SELECT.from('sria.finance.ConversationSummaries')
          .columns('ID')
          .where({ conversation_ID: { in: convIds } })
      );
      if (childSums.length > 0) {
        await db.run(
          DELETE.from('sria.finance.ConversationSummaries').where({
            ID: { in: childSums.map((c) => c.ID) }
          })
        );
        report.deletedSummaries += childSums.length;
      }
      await db.run(DELETE.from('sria.finance.Conversations').where({ ID: { in: convIds } }));
      report.deletedConversations = convIds.length;
    }

    // 4. Identify expired UserPreferences (default null unless policy sets PREFERENCE_RETENTION_DAYS > 0)
    const expiredPrefs: Array<{ ID: string }> = await db.run(
      SELECT.from('sria.finance.UserPreferences').columns('ID').where(expiredWhere)
    );
    if (expiredPrefs.length > 0) {
      const ids = expiredPrefs.map((r) => r.ID);
      await db.run(DELETE.from('sria.finance.UserPreferences').where({ ID: { in: ids } }));
      report.deletedPreferences = ids.length;
    }

    // 5. Metadata-only audit event if anything was purged
    const totalPurged =
      report.deletedTurns +
      report.deletedSummaries +
      report.deletedConversations +
      report.deletedPreferences;
    if (totalPurged > 0) {
      await db.run(
        INSERT.into('sria.finance.AuditEvents').entries({
          ID: randomUUID(),
          organizationId: opts.tenantId ?? 'SYSTEM_RETENTION',
          workspaceId: 'context-retention',
          userId: 'system-retention-job',
          action: 'CONTEXT_RETENTION_PURGE',
          targetId: cutoffIso,
          sourceSystem: 'ContextRetentionJob',
          metricVersion: 'g2-07',
          details: JSON.stringify(report)
        })
      );
    }
  });

  return report;
}
