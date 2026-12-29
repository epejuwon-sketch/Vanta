import type { QueryExecutor } from './db/types.js';
import { nowIso, uid } from './db/types.js';
import { redactObject, redactSecrets } from './crypto.js';

export async function recordAuditEvent(
  db: QueryExecutor,
  params: {
    actorId: string;
    actorType: 'user' | 'agent' | 'system' | 'policy';
    action: string;
    resourceType: string;
    resourceId?: string | null;
    outcome: 'allowed' | 'denied' | 'pending' | 'success' | 'failure';
    metadata?: Record<string, unknown>;
  },
): Promise<void> {
  const safeMeta = params.metadata ? JSON.stringify(redactObject(params.metadata)) : '{}';
  await db.execute(
    `INSERT INTO audit_events (
       id, actor_id, actor_type, action, resource_type, resource_id, outcome, metadata_json, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      uid(),
      params.actorId,
      params.actorType,
      params.action,
      params.resourceType,
      params.resourceId ?? null,
      params.outcome,
      safeMeta,
      nowIso(),
    ],
  );
}

export async function recordExecutionLog(
  db: QueryExecutor,
  params: {
    taskId?: string | null;
    agentId?: string | null;
    level: 'debug' | 'info' | 'warn' | 'error';
    event: string;
    details?: Record<string, unknown>;
  },
): Promise<void> {
  const safeDetails = params.details ? JSON.stringify(redactObject(params.details)) : '{}';
  await db.execute(
    `INSERT INTO execution_logs (id, task_id, agent_id, level, event, details_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [uid(), params.taskId ?? null, params.agentId ?? null, params.level, params.event, safeDetails, nowIso()],
  );
}

export async function createNotification(
  db: QueryExecutor,
  params: {
    userId?: string | null;
    severity: 'info' | 'warning' | 'critical';
    title: string;
    message: string;
  },
): Promise<void> {
  await db.execute(
    `INSERT INTO notifications (id, user_id, severity, title, message, read, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [uid(), params.userId ?? null, params.severity, params.title, redactSecrets(params.message), db.toBool(false), nowIso()],
  );
}
