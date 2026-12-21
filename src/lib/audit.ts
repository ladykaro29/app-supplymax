import prisma from '@/lib/prisma';
import { ensureDatabaseSchema } from '@/lib/dbInit';

export interface AuditActor {
  id?: string | null;
  email?: string | null;
  role_id?: string | null;
}

export interface RecordAuditParams {
  actor?: AuditActor | null;
  action: string;
  resource: string;
  resourceId?: string | number | null;
  details?: Record<string, unknown> | string | null;
  ipAddress?: string | null;
}

const SENSITIVE_KEYS = /password|token|secret|authorization|cookie|api[-_]?key/i;

function sanitizeDetails(details: Record<string, unknown> | string | null | undefined): string | null {
  if (!details) return null;
  if (typeof details === 'string') return details.slice(0, 1000);

  const safe: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(details)) {
    if (SENSITIVE_KEYS.test(k)) {
      safe[k] = '[REDACTED]';
    } else {
      safe[k] = v;
    }
  }
  try {
    return JSON.stringify(safe).slice(0, 2000);
  } catch {
    return null;
  }
}

export async function recordAuditLog(params: RecordAuditParams): Promise<void> {
  try {
    await ensureDatabaseSchema();
    await prisma.auditLog.create({
      data: {
        actorId: params.actor?.id || null,
        actorEmail: params.actor?.email || null,
        actorRole: params.actor?.role_id || null,
        action: params.action,
        resource: params.resource,
        resourceId:
          params.resourceId !== undefined && params.resourceId !== null
            ? String(params.resourceId)
            : null,
        details: sanitizeDetails(params.details),
        ipAddress: params.ipAddress || null,
      },
    });
  } catch (err) {
    // Audit logging must not crash main business flows, only warn without secrets
    console.warn('[AUDIT] Could not write audit record:', params.action, err instanceof Error ? err.message : err);
  }
}
