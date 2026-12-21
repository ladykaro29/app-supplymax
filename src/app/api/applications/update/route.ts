import { NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { ensureDatabaseSchema, sanitizeJsonPayload } from '@/lib/dbInit';
import { requirePermission } from '@/lib/auth';
import { recordAuditLog } from '@/lib/audit';
import { getClientIp } from '@/lib/rateLimit';

export const dynamic = 'force-dynamic';

const ALLOWED_STATUSES = new Set(['PENDIENTE', 'ACEPTADA', 'RECHAZADA']);

export async function PATCH(req: Request) {
  const auth = await requirePermission(req, 'applications:update');
  if (auth.response) return auth.response;

  try {
    await ensureDatabaseSchema();
    const body = await req.json();
    const { id, status } = body;

    const normalizedStatus = String(status || '').trim().toUpperCase();
    if (!id || !ALLOWED_STATUSES.has(normalizedStatus)) {
      return NextResponse.json({ error: 'ID y estado válido son requeridos.' }, { status: 400 });
    }

    const application = await prisma.application.update({
      where: { id },
      data: { status: normalizedStatus },
    });

    await recordAuditLog({
      actor: auth.session.user,
      action: 'APPLICATION_STATUS_UPDATED',
      resource: 'Application',
      resourceId: id,
      details: { status: normalizedStatus },
      ipAddress: getClientIp(req),
    });

    return NextResponse.json(sanitizeJsonPayload(application));
  } catch (error) {
    console.error('[APPLICATION UPDATE ERROR]:', error instanceof Error ? error.message : error);
    return NextResponse.json({ error: 'Failed to update application' }, { status: 500 });
  }
}
