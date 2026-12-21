import { NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { ensureDatabaseSchema, sanitizeJsonPayload } from '@/lib/dbInit';
import { requirePermission } from '@/lib/auth';
import { recordAuditLog } from '@/lib/audit';
import { getClientIp } from '@/lib/rateLimit';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const auth = await requirePermission(request, 'pos:sell');
  if (auth.response) return auth.response;

  try {
    await ensureDatabaseSchema();

    const body = await request.json();
    const { items, customerName, customerIdNumber, customerPhone, paymentMethod, paymentRef, totalVes, bcvRate } = body;

    if (!items || !Array.isArray(items) || items.length === 0) {
      return NextResponse.json({ error: 'El carrito del Punto de Venta está vacío.' }, { status: 400 });
    }

    // Attach POS order to the authenticated staff operator
    const operatorUserId = auth.session.user.id;

    // Calculate total USD
    let totalUSD = 0;
    for (const item of items) {
      totalUSD += (Number(item.price) || 0) * (Number(item.quantity) || 1);
    }

    const numTotalVes = totalVes ? Number(totalVes) : null;
    const numBcvRate = bcvRate ? Number(bcvRate) : null;

    // Create Order and decrement product stock in a transaction
    const order = await prisma.$transaction(async (tx) => {
      const resolvedItems: Array<{ productId: number; quantity: number; price: number }> = [];

      for (const item of items) {
        const pId = Number(item.productId ?? item.id);
        const qty = Math.max(1, Number(item.quantity) || 1);
        const price = Number(item.price) || 0;

        const prod = await tx.product.findUnique({ where: { id: pId } });
        if (prod) {
          await tx.product.update({
            where: { id: pId },
            data: { stock: Math.max(0, (prod.stock || 0) - qty) },
          });
          resolvedItems.push({
            productId: pId,
            quantity: qty,
            price,
          });
        }
      }

      const createdOrder = await tx.order.create({
        data: {
          userId: operatorUserId,
          total: Number.isFinite(totalUSD) ? totalUSD : 0,
          totalVes: numTotalVes !== null && Number.isFinite(numTotalVes) ? numTotalVes : null,
          bcvRate: numBcvRate !== null && Number.isFinite(numBcvRate) ? numBcvRate : null,
          customerName: customerName || 'Cliente Mostrador (POS)',
          customerIdNumber: customerIdNumber || 'N/A',
          customerPhone: customerPhone || 'N/A',
          status: 'COMPLETADA',
          agency: 'Punto de Venta Físico (Mostrador)',
          paymentRef: `POS:${paymentMethod || 'Efectivo'}${paymentRef ? ` - Ref: ${paymentRef}` : ''}`,
          items: {
            create: resolvedItems,
          },
        },
        include: {
          items: {
            include: { product: true },
          },
        },
      });

      return createdOrder;
    });

    await recordAuditLog({
      actor: auth.session.user,
      action: 'POS_SALE_CREATED',
      resource: 'Order',
      resourceId: order.id,
      details: { totalUsd: order.total, itemsCount: order.items.length },
      ipAddress: getClientIp(request),
    });

    return NextResponse.json(sanitizeJsonPayload(order), { status: 201 });
  } catch (error: unknown) {
    console.error('[API POS POST ERROR]:', error instanceof Error ? error.message : error);
    return NextResponse.json(
      { error: 'Error al procesar venta en POS.' },
      { status: 500 }
    );
  }
}
