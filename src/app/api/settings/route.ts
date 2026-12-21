import { NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { ensureDatabaseSchema } from '@/lib/dbInit';
import { requirePermission } from '@/lib/auth';
import { recordAuditLog } from '@/lib/audit';
import { getClientIp } from '@/lib/rateLimit';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

const PUBLIC_SETTING_KEYS = new Set([
  'exchange_rate',
  'bcv_rate',
  'bcv_date',
  'coach_silver_discount',
  'coach_gold_discount',
  'affiliate_commission',
]);

const WRITABLE_SETTING_KEYS = new Set([
  'exchange_rate',
  'bcv_rate',
  'bcv_date',
  'coach_silver_discount',
  'coach_gold_discount',
  'affiliate_commission',
  'inf_base_comm',
  'inf_gold_comm',
  'inf_plat_comm',
]);

export async function GET() {
  try {
    await ensureDatabaseSchema();
    const settings = await prisma.setting.findMany();
    const config = settings.reduce<Record<string, string>>((acc, curr) => {
      if (PUBLIC_SETTING_KEYS.has(curr.key)) {
        acc[curr.key] = curr.value;
      }
      return acc;
    }, {});

    if (!config.exchange_rate) {
      config.exchange_rate = '60.00';
    }

    return NextResponse.json(config, {
      headers: {
        'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
        Pragma: 'no-cache',
        Expires: '0',
      },
    });
  } catch {
    return NextResponse.json({ error: 'Error fetching settings' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const auth = await requirePermission(request, 'settings:write');
  if (auth.response) return auth.response;

  try {
    await ensureDatabaseSchema();
    const { key, value } = await request.json();
    const cleanKey = String(key || '').trim();

    if (!cleanKey || !WRITABLE_SETTING_KEYS.has(cleanKey)) {
      return NextResponse.json(
        { error: 'La clave de configuración no es válida o no está permitida.' },
        { status: 400 }
      );
    }

    const cleanValue = String(value ?? '').trim().slice(0, 120);

    const setting = await prisma.setting.upsert({
      where: { key: cleanKey },
      update: { value: cleanValue },
      create: { key: cleanKey, value: cleanValue },
    });

    await recordAuditLog({
      actor: auth.session.user,
      action: 'SETTING_UPDATED',
      resource: 'Setting',
      resourceId: cleanKey,
      details: { value: cleanValue },
      ipAddress: getClientIp(request),
    });

    return NextResponse.json(setting);
  } catch (error) {
    console.error('[API SETTINGS POST ERROR]:', error instanceof Error ? error.message : error);
    return NextResponse.json(
      { error: 'Error al guardar configuración.' },
      { status: 500 }
    );
  }
}
