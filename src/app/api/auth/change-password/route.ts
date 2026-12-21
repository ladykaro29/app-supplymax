import { NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { requireAuth, revokeAllUserSessions } from '@/lib/auth';
import { hashPassword, validatePasswordStrength, verifyPassword } from '@/lib/password';
import { checkRateLimit, getClientIp, rateLimitResponse } from '@/lib/rateLimit';
import { recordAuditLog } from '@/lib/audit';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const auth = await requireAuth(request);
  if (auth.response) return auth.response;

  const ip = getClientIp(request);
  const rl = checkRateLimit(`pwd-change:${auth.session.user.id}`, 8, 15 * 60 * 1000);
  if (!rl.allowed) return rateLimitResponse(rl.retryAfterSeconds);

  try {
    const body = await request.json().catch(() => null);
    const currentPassword = String(body?.currentPassword || '');
    const newPassword = String(body?.newPassword || '');

    if (!currentPassword || !newPassword) {
      return NextResponse.json(
        { error: 'Debes indicar la contraseña actual y la nueva contraseña.' },
        { status: 400 }
      );
    }

    const strength = validatePasswordStrength(newPassword);
    if (!strength.valid) {
      return NextResponse.json({ error: strength.error }, { status: 400 });
    }

    const userRecord = await prisma.user.findUnique({
      where: { id: auth.session.user.id },
      select: { id: true, password: true },
    });

    if (!userRecord) {
      return NextResponse.json({ error: 'Usuario no encontrado.' }, { status: 404 });
    }

    const check = await verifyPassword(currentPassword, userRecord.password);
    if (!check.valid) {
      return NextResponse.json({ error: 'La contraseña actual es incorrecta.' }, { status: 401 });
    }

    const newHash = await hashPassword(newPassword);
    await prisma.user.update({
      where: { id: userRecord.id },
      data: { password: newHash },
    });

    // Revoke all other sessions on password change
    await revokeAllUserSessions(userRecord.id, auth.session.sessionId);

    await recordAuditLog({
      actor: auth.session.user,
      action: 'PASSWORD_CHANGED',
      resource: 'User',
      resourceId: userRecord.id,
      ipAddress: ip,
    });

    return NextResponse.json({
      success: true,
      message: 'Contraseña actualizada. Tus demás sesiones activas fueron cerradas.',
    });
  } catch (err) {
    console.error('[CHANGE PASSWORD ERROR]:', err instanceof Error ? err.message : err);
    return NextResponse.json({ error: 'Error al cambiar la contraseña.' }, { status: 500 });
  }
}
