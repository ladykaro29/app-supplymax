import { NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { checkRateLimit, getClientIp, rateLimitResponse } from '@/lib/rateLimit';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const ip = getClientIp(request);
  const rl = checkRateLimit(`coupon:${ip}`, 20, 5 * 60 * 1000);
  if (!rl.allowed) return rateLimitResponse(rl.retryAfterSeconds);

  try {
    const body = await request.json().catch(() => null);
    const code = String(body?.code || '').trim();

    if (!code) {
      return NextResponse.json({ error: 'Código requerido' }, { status: 400 });
    }

    // First check if it's a Coupon
    const coupon = await prisma.coupon.findUnique({
      where: { code, isActive: true },
    });

    if (coupon) {
      if (coupon.expiresAt && coupon.expiresAt < new Date()) {
        return NextResponse.json({ error: 'Cupón expirado' }, { status: 400 });
      }
      return NextResponse.json({
        valid: true,
        type: 'COUPON',
        discount: coupon.discount,
        discountType: coupon.type,
      });
    }

    // Then check if it's an Affiliate Code
    const affiliate = await prisma.user.findUnique({
      where: { affiliate_code: code },
      select: { id: true },
    });

    if (affiliate) {
      return NextResponse.json({
        valid: true,
        type: 'AFFILIATE',
        discount: 0.05,
        discountType: 'PERCENT',
      });
    }

    return NextResponse.json({ error: 'Código no válido' }, { status: 404 });
  } catch {
    return NextResponse.json({ error: 'Error al validar código' }, { status: 500 });
  }
}
