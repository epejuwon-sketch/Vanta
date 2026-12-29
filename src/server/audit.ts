import type { VantaDatabase } from './db/database.js';
import { nowIso, uid } from './db/database.js';
import { redactObject, redactSecrets } from './crypto.js';

export function recordAuditEvent(
  db: VantaDatabase,
  params: {
    actorId: string;
    actorType: 'user' | 'agent' | 'system' | 'policy';
    action: string;
    resourceType: string;
    resourceId?: string | null;
    outcome: 'allowed' | 'denied' | 'pending' | 'success' | 'failure';
    metadata?: Record<string, unknown>;
  },
): void {
  const safeMeta = params.metadata ? JSON.stringify(redactObject(params.metadata)) : '{}';
  db.raw.prepare(`
    INSERT INTO audit_events (
      id, actor_id, actor_type, action, resource_type, resource_id, outcome, metadata_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    uid(),
    params.actorId,
    params.actorType,
    params.action,
    params.resourceType,
    params.resourceId ?? null,
    params.outcome,
    safeMeta,
    nowIso(),
  );
}

export function recordExecutionLog(
  db: VantaDatabase,
  params: {
    taskId?: string | null;
    agentId?: string | null;
    level: 'debug' | 'info' | 'warn' | 'error';
    event: string;
    details?: Record<string, unknown>;
  },
): void {
  const safeDetails = params.details ? JSON.stringify(redactObject(params.details)) : '{}';
  db.raw.prepare(`
    INSERT INTO execution_logs (id, task_id, agent_id, level, event, details_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    uid(),
    params.taskId ?? null,
    params.agentId ?? null,
    params.level,
    params.event,
    safeDetails,
    nowIso(),
  );
}

export function createNotification(
  db: VantaDatabase,
  params: {
    userId?: string | null;
    severity: 'info' | 'warning' | 'critical';
    title: string;
    message: string;
  },
): void {
  db.raw.prepare(`
    INSERT INTO notifications (id, user_id, severity, title, message, read, created_at)
    VALUES (?, ?, ?, ?, ?, 0, ?)
  `).run(uid(), params.userId ?? null, params.severity, params.title, redactSecrets(params.message), nowIso());
}
