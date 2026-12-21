import { NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { ensureDatabaseSchema, sanitizeJsonPayload } from '@/lib/dbInit';
import { requirePermission } from '@/lib/auth';
import { hasPermission } from '@/lib/rbac';
import { recordAuditLog } from '@/lib/audit';
import { getClientIp } from '@/lib/rateLimit';

export const dynamic = 'force-dynamic';

const DELIVERY_ALLOWED_STATUSES = new Set(['ENVIADO', 'ENTREGADO']);

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requirePermission(request, ['orders:update', 'orders:update_delivery']);
  if (auth.response) return auth.response;

  try {
    await ensureDatabaseSchema();
    const { status } = await request.json();
    const { id } = await params;

    if (!status) {
      return NextResponse.json({ error: 'El estado es requerido' }, { status: 400 });
    }

    const normalizedStatus = String(status).trim().toUpperCase();
    const canFullUpdate = hasPermission(auth.session.user.role_id, 'orders:update');
    if (!canFullUpdate && !DELIVERY_ALLOWED_STATUSES.has(normalizedStatus)) {
      return NextResponse.json(
        { error: 'Tu rol solo puede marcar pedidos como ENVIADO o ENTREGADO.' },
        { status: 403 }
      );
    }

    const existing = await prisma.order.findUnique({ where: { id }, select: { status: true } });
    if (!existing) {
      return NextResponse.json({ error: 'Pedido no encontrado' }, { status: 404 });
    }

    const updatedOrder = await prisma.order.update({
      where: { id },
      data: { status: normalizedStatus },
    });

    await recordAuditLog({
      actor: auth.session.user,
      action: 'ORDER_STATUS_UPDATED',
      resource: 'Order',
      resourceId: id,
      details: { previousStatus: existing.status, newStatus: normalizedStatus },
      ipAddress: getClientIp(request),
    });

    return NextResponse.json(sanitizeJsonPayload(updatedOrder));
  } catch (error) {
    console.error('[ADMIN ORDER ID PATCH ERROR]:', error instanceof Error ? error.message : error);
    return NextResponse.json({ error: 'Error al actualizar el pedido' }, { status: 500 });
  }
}
