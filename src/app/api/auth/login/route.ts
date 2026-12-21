import { NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { ensureDatabaseSchema, sanitizeJsonPayload } from '@/lib/dbInit';
import { attachSessionCookie, createSession } from '@/lib/auth';
import { hashPassword, verifyPassword } from '@/lib/password';
import { checkRateLimit, getClientIp, rateLimitResponse } from '@/lib/rateLimit';
import { recordAuditLog } from '@/lib/audit';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const ip = getClientIp(request);
  const rl = checkRateLimit(`login:${ip}`, 10, 15 * 60 * 1000);
  if (!rl.allowed) return rateLimitResponse(rl.retryAfterSeconds);

  try {
    await ensureDatabaseSchema();

    const body = await request.json().catch(() => null);
    const normalizedEmail = String(body?.email || '').toLowerCase().trim();
    const rawPassword = String(body?.password || '');

    if (!normalizedEmail || !rawPassword) {
      return NextResponse.json({ error: 'Email y contraseña son requeridos' }, { status: 400 });
    }

    const user = await prisma.user.findUnique({
      where: { email: normalizedEmail },
      include: { addresses: true },
    });

    if (!user) {
      await recordAuditLog({
        action: 'AUTH_LOGIN_FAIL',
        resource: 'User',
        details: { email: normalizedEmail, reason: 'not_found' },
        ipAddress: ip,
      });
      return NextResponse.json({ error: 'Credenciales inválidas' }, { status: 401 });
    }

    const { valid, needsRehash } = await verifyPassword(rawPassword, user.password);
    if (!valid) {
      await recordAuditLog({
        actor: { id: user.id, email: user.email, role_id: user.role_id },
        action: 'AUTH_LOGIN_FAIL',
        resource: 'User',
        resourceId: user.id,
        details: { reason: 'wrong_password' },
        ipAddress: ip,
      });
      return NextResponse.json({ error: 'Credenciales inválidas' }, { status: 401 });
    }

    if ((user.status || '').toLowerCase() !== 'active') {
      await recordAuditLog({
        actor: { id: user.id, email: user.email, role_id: user.role_id },
        action: 'AUTH_LOGIN_BLOCKED',
        resource: 'User',
        resourceId: user.id,
        details: { status: user.status },
        ipAddress: ip,
      });
      return NextResponse.json(
        { error: 'Tu cuenta no está activa. Contacta al administrador.' },
        { status: 403 }
      );
    }

    // Transparently upgrade legacy plaintext or weaker hashes to scrypt on valid login
    if (needsRehash) {
      try {
        const upgradedHash = await hashPassword(rawPassword);
        await prisma.user.update({
          where: { id: user.id },
          data: { password: upgradedHash },
        });
      } catch (rehashErr) {
        console.warn('[LOGIN] Could not upgrade legacy hash:', rehashErr instanceof Error ? rehashErr.message : rehashErr);
      }
    }

    const { token, sessionId } = await createSession(user.id, request);

    await recordAuditLog({
      actor: { id: user.id, email: user.email, role_id: user.role_id },
      action: 'AUTH_LOGIN_SUCCESS',
      resource: 'Session',
      resourceId: sessionId,
      details: { upgradedHash: needsRehash },
      ipAddress: ip,
    });

    const { password: _, ...userWithoutPassword } = user;
    const response = NextResponse.json(sanitizeJsonPayload(userWithoutPassword));
    return attachSessionCookie(response, token, request);
  } catch (error) {
    console.error('[LOGIN ERROR]:', error instanceof Error ? error.message : error);
    return NextResponse.json(
      { error: 'Error en el servidor al iniciar sesión' },
      { status: 500 }
    );
  }
}
