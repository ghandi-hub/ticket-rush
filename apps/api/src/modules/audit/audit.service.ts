// Audit log helper (docs/03_TDD.md §3.1). Called inside admin transactions.
import { auditLogs } from '@ticketrush/db';
import type { Database } from '@ticketrush/db';

export type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];
export type Executor = Database | Tx;

export interface AuditLogInput {
  actorUserId: string | null;
  action: string;
  entityType: string;
  entityId: string;
  beforeState?: unknown;
  afterState?: unknown;
  requestId?: string | null;
  ipAddress?: string | null;
}

export type AuditLogRow = typeof auditLogs.$inferInsert;

/** Write one audit_logs row using the given DB executor (inside a TX when provided). */
export async function writeAuditLog(tx: Executor, input: AuditLogInput): Promise<void> {
  await tx.insert(auditLogs).values({
    actorUserId: input.actorUserId,
    action: input.action,
    entityType: input.entityType,
    entityId: input.entityId,
    beforeState: input.beforeState ?? null,
    afterState: input.afterState ?? null,
    requestId: input.requestId ?? null,
    ipAddress: input.ipAddress ?? null,
  });
}
