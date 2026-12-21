import { NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { ensureDatabaseSchema } from '@/lib/dbInit';
import { hashToken, revokeAllUserSessions } from '@/lib/auth';
import { hashPassword, validatePasswordStrength } from '@/lib/password';
import { checkRateLimit, getClientIp, rateLimitResponse } from '@/lib/rateLimit';
import { recordAuditLog } from '@/lib/audit';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const ip = getClientIp(request);
  const rl = checkRateLimit(`pwd-reset-confirm:${ip}`, 10, 15 * 60 * 1000);
  if (!rl.allowed) return rateLimitResponse(rl.retryAfterSeconds);

  try {
    await ensureDatabaseSchema();
    const body = await request.json().catch(() => null);
    const rawToken = String(body?.token || '').trim();
    const newPassword = String(body?.newPassword || '');

    if (!rawToken) {
      return NextResponse.json({ error: 'Token de recuperación requerido.' }, { status: 400 });
    }

    const strength = validatePasswordStrength(newPassword);
    if (!strength.valid) {
      return NextResponse.json({ error: strength.error }, { status: 400 });
    }

    const tokenHash = hashToken(rawToken);
    const record = await prisma.verificationToken.findUnique({
      where: { token: tokenHash },
    });

    if (!record || record.expires.getTime() <= Date.now()) {
      if (record) {
        await prisma.verificationToken.delete({ where: { id: record.id } }).catch(() => {});
      }
      return NextResponse.json(
        { error: 'El token es inválido o ha expirado.' },
        { status: 400 }
      );
    }

    const user = await prisma.user.findUnique({
      where: { email: record.email },
      select: { id: true, email: true, role_id: true },
    });

    if (!user) {
      await prisma.verificationToken.delete({ where: { id: record.id } }).catch(() => {});
      return NextResponse.json({ error: 'Cuenta no encontrada.' }, { status: 404 });
    }

    const passwordHash = await hashPassword(newPassword);

    await prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: user.id },
        data: { password: passwordHash },
      });
      await tx.verificationToken.deleteMany({
        where: { email: user.email },
      });
    });

    // Invalidate all existing sessions after password reset
    await revokeAllUserSessions(user.id);

    await recordAuditLog({
      actor: user,
      action: 'PASSWORD_RESET_COMPLETE',
      resource: 'User',
      resourceId: user.id,
      ipAddress: ip,
    });

    return NextResponse.json({
      success: true,
      message: 'Contraseña actualizada exitosamente. Todas las sesiones anteriores fueron cerradas.',
    });
  } catch (err) {
    console.error('[PWD RESET CONFIRM ERROR]:', err instanceof Error ? err.message : err);
    return NextResponse.json(
      { error: 'Error al restablecer la contraseña.' },
      { status: 500 }
    );
  }
}
