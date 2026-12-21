import path from 'node:path';
import { NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { ensureDatabaseSchema, sanitizeJsonPayload } from '@/lib/dbInit';
import { requireAuth } from '@/lib/auth';
import { hasPermission } from '@/lib/rbac';
import { recordAuditLog } from '@/lib/audit';
import { getClientIp } from '@/lib/rateLimit';
import { PRIVATE_RECEIPTS_DIR } from '@/lib/fileSecurity';
import { sendTelegramPaymentNotification } from '@/lib/telegram';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const auth = await requireAuth(request);
  if (auth.response) return auth.response;

  try {
    await ensureDatabaseSchema();

    const { searchParams } = new URL(request.url);
    const requestedUserId = searchParams.get('userId');
    const actor = auth.session.user;

    let targetUserId = actor.id;
    if (requestedUserId && requestedUserId !== actor.id) {
      if (!hasPermission(actor.role_id, 'orders:read_all')) {
        return NextResponse.json(
          { error: 'Acceso denegado. Solo puedes consultar tus propios pedidos.' },
          { status: 403 }
        );
      }
      targetUserId = requestedUserId;
    }

    const orders = await prisma.order.findMany({
      where: { userId: targetUserId },
      include: {
        items: {
          include: {
            product: true,
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    return NextResponse.json(sanitizeJsonPayload(orders));
  } catch (error) {
    console.error('[GET /api/orders ERROR]:', error instanceof Error ? error.message : error);
    return NextResponse.json({ error: 'Error al obtener pedidos' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const auth = await requireAuth(request);
  if (auth.response) return auth.response;

  try {
    await ensureDatabaseSchema();

    const body = await request.json();
    const {
      items,
      total,
      totalVes,
      bcvRate,
      customerName,
      customerIdNumber,
      customerPhone,
      customerEmail,
      referralCode,
      agency,
      paymentRef,
      paymentProofUrl,
      aiVerification,
    } = body;

    if (!items || !Array.isArray(items) || items.length === 0) {
      return NextResponse.json(
        { error: 'El carrito está vacío o los datos son incompletos' },
        { status: 400 }
      );
    }

    // SECURITY: Always bind order to the authenticated user (ignore any client-sent userId)
    const resolvedUserId = auth.session.user.id;

    // Validate optional paymentProofUrl points strictly to private receipts owned by user
    let safePaymentProofUrl: string | null = null;
    if (typeof paymentProofUrl === 'string' && paymentProofUrl.trim()) {
      const candidate = paymentProofUrl.trim();
      const userPrefix = resolvedUserId.replace(/[^a-zA-Z0-9_-]/g, '');
      if (candidate.startsWith(`/api/private-files/receipts/${userPrefix}_`)) {
        safePaymentProofUrl = candidate;
      } else {
        return NextResponse.json(
          { error: 'La referencia del comprobante de pago no es válida.' },
          { status: 400 }
        );
      }
    }

    const result = await prisma.$transaction(async (tx) => {
      const resolvedItems: Array<{ productId: number; quantity: number; price: number }> = [];

      for (const item of items) {
        const rawId = Number(item.id ?? item.productId);
        const qty = Math.max(1, Number(item.quantity) || 1);
        const itemPrice = Number(item.price) || 0;

        let prod =
          !Number.isNaN(rawId) && rawId > 0
            ? await tx.product.findUnique({ where: { id: rawId } })
            : null;

        if (!prod && item.name) {
          prod = await tx.product.findFirst({ where: { name: String(item.name) } });
        }

        if (!prod) {
          prod = await tx.product.create({
            data: {
              name: String(item.name || 'Producto SupplyMax'),
              category: String(item.category || 'Suplementos'),
              goal: String(item.goal || ''),
              price: itemPrice,
              image: String(item.image || '/protein.png'),
              description: String(item.description || item.name || 'Producto SupplyMax'),
              stock: Math.max(0, 10 - qty),
            },
          });
        } else {
          await tx.product.update({
            where: { id: prod.id },
            data: { stock: Math.max(0, (prod.stock || 0) - qty) },
          });
        }

        resolvedItems.push({
          productId: prod.id,
          quantity: qty,
          price: itemPrice,
        });
      }

      if (customerPhone || customerIdNumber) {
        try {
          await tx.user.update({
            where: { id: resolvedUserId },
            data: {
              ...(customerPhone ? { phone: String(customerPhone).trim() } : {}),
              ...(customerIdNumber ? { idNumber: String(customerIdNumber).trim() } : {}),
            },
          });
        } catch {
          // ignore non-critical update
        }
      }

      const numTotal = Number(total) || 0;
      const numTotalVes = totalVes !== undefined && totalVes !== null ? Number(totalVes) : null;
      const numBcvRate = bcvRate !== undefined && bcvRate !== null ? Number(bcvRate) : null;

      const newOrder = await tx.order.create({
        data: {
          userId: resolvedUserId,
          total: Number.isFinite(numTotal) ? numTotal : 0,
          totalVes: numTotalVes !== null && Number.isFinite(numTotalVes) ? numTotalVes : null,
          bcvRate: numBcvRate !== null && Number.isFinite(numBcvRate) ? numBcvRate : null,
          customerName: customerName ? String(customerName).trim() : auth.session.user.name,
          customerIdNumber: customerIdNumber ? String(customerIdNumber).trim() : null,
          customerPhone: customerPhone ? String(customerPhone).trim() : null,
          customerEmail: customerEmail ? String(customerEmail).trim() : auth.session.user.email,
          status: 'PENDIENTE',
          referralCode: referralCode ? String(referralCode).trim() : null,
          agency: agency ? String(agency).trim() : null,
          paymentRef: paymentRef ? String(paymentRef).trim() : null,
          paymentProofUrl: safePaymentProofUrl,
          items: {
            create: resolvedItems,
          },
        },
        include: {
          items: {
            include: {
              product: true,
            },
          },
        },
      });

      if (referralCode) {
        const influencer = await tx.user.findUnique({
          where: { affiliate_code: String(referralCode).trim() },
        });

        if (influencer && influencer.role_id === 'Influencer') {
          const settings = await tx.setting.findMany();
          const config = settings.reduce((acc: Record<string, string>, curr) => {
            acc[curr.key] = curr.value;
            return acc;
          }, {});

          let rate = 0.05;
          if (influencer.sub_level === 'Platino') rate = (parseFloat(config.inf_plat_comm) || 10) / 100;
          else if (influencer.sub_level === 'Oro') rate = (parseFloat(config.inf_gold_comm) || 7) / 100;
          else rate = (parseFloat(config.inf_base_comm) || 5) / 100;

          const commission = (Number.isFinite(numTotal) ? numTotal : 0) * rate;

          await tx.user.update({
            where: { id: influencer.id },
            data: {
              tokens: {
                increment: commission,
              },
            },
          });
        }
      }

      return newOrder;
    });

    await recordAuditLog({
      actor: auth.session.user,
      action: 'ORDER_CREATED',
      resource: 'Order',
      resourceId: result.id,
      details: {
        total: result.total,
        hasReceipt: Boolean(safePaymentProofUrl),
        aiStatus: aiVerification?.status || null,
      },
      ipAddress: getClientIp(request),
    });

    // Notify administration via Telegram with the payment receipt & Gemini verdict (non-blocking error handling)
    try {
      const receiptFilePath = safePaymentProofUrl
        ? path.join(PRIVATE_RECEIPTS_DIR, path.basename(safePaymentProofUrl))
        : null;

      const telegramRes = await sendTelegramPaymentNotification({
        orderId: result.id,
        customerName: result.customerName || auth.session.user.name,
        customerIdNumber: result.customerIdNumber,
        customerPhone: result.customerPhone,
        customerEmail: result.customerEmail,
        totalUsd: result.total,
        totalVes: result.totalVes,
        bcvRate: result.bcvRate,
        paymentRef: result.paymentRef,
        agency: result.agency,
        items: (result.items || []).map((it: any) => ({
          name: it.product?.name || 'Producto SupplyMax',
          quantity: it.quantity,
          price: it.price,
        })),
        receiptFilePath,
        verification: aiVerification && typeof aiVerification === 'object' ? aiVerification : null,
      });

      if (telegramRes.sent) {
        await recordAuditLog({
          actor: auth.session.user,
          action: 'TELEGRAM_NOTIFICATION_SENT',
          resource: 'Order',
          resourceId: result.id,
          details: { recipients: telegramRes.sentCount || 1 },
          ipAddress: getClientIp(request),
        });
      }
    } catch (tgErr) {
      console.warn('[ORDER TELEGRAM WARNING]:', tgErr instanceof Error ? tgErr.message : tgErr);
    }

    return NextResponse.json(sanitizeJsonPayload(result));
  } catch (error) {
    console.error('[Order Error]:', error instanceof Error ? error.message : error);
    return NextResponse.json(
      { error: 'Error al procesar el pedido' },
      { status: 500 }
    );
  }
}
