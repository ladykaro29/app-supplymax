import { NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { ensureDatabaseSchema, sanitizeJsonPayload } from '@/lib/dbInit';
import { attachSessionCookie, createSession } from '@/lib/auth';
import { hashPassword, validatePasswordStrength } from '@/lib/password';
import { checkRateLimit, getClientIp, rateLimitResponse } from '@/lib/rateLimit';
import { recordAuditLog } from '@/lib/audit';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const ip = getClientIp(request);
  const rl = checkRateLimit(`register:${ip}`, 5, 15 * 60 * 1000);
  if (!rl.allowed) return rateLimitResponse(rl.retryAfterSeconds);

  try {
    await ensureDatabaseSchema();

    const body = await request.json().catch(() => null);
    const name = String(body?.name || '').trim();
    const normalizedEmail = String(body?.email || '').trim().toLowerCase();
    const rawPassword = String(body?.password || '');
    const phone = body?.phone ? String(body.phone).trim().slice(0, 40) : null;
    const idNumber = body?.idNumber ? String(body.idNumber).trim().slice(0, 40) : null;
    const newsletter = typeof body?.newsletter === 'boolean' ? body.newsletter : true;

    if (!name || !normalizedEmail || !rawPassword) {
      return NextResponse.json({ error: 'Todos los campos son obligatorios' }, { status: 400 });
    }

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
      return NextResponse.json({ error: 'El correo electrónico no es válido.' }, { status: 400 });
    }

    const strength = validatePasswordStrength(rawPassword);
    if (!strength.valid) {
      return NextResponse.json({ error: strength.error }, { status: 400 });
    }

    const existingUser = await prisma.user.findUnique({
      where: { email: normalizedEmail },
      select: { id: true },
    });

    if (existingUser) {
      return NextResponse.json({ error: 'El email ya está registrado' }, { status: 409 });
    }

    const passwordHash = await hashPassword(rawPassword);

    // SECURITY: Always enforce lowest-privilege role on public registration.
    // Ignore any role_id / status sent by the client.
    const user = await prisma.user.create({
      data: {
        name: name.slice(0, 120),
        email: normalizedEmail,
        password: passwordHash,
        phone,
        idNumber,
        newsletter,
        role_id: 'User',
        status: 'Active',
      },
      include: {
        addresses: true,
      },
    });

    const { token, sessionId } = await createSession(user.id, request);

    await recordAuditLog({
      actor: { id: user.id, email: user.email, role_id: user.role_id },
      action: 'USER_REGISTERED',
      resource: 'User',
      resourceId: user.id,
      details: { sessionId },
      ipAddress: ip,
    });

    const { password: _, ...userWithoutPassword } = user;
    const response = NextResponse.json(sanitizeJsonPayload(userWithoutPassword), { status: 201 });
    return attachSessionCookie(response, token, request);
  } catch (error) {
    console.error('[REGISTER ERROR]:', error instanceof Error ? error.message : error);
    return NextResponse.json(
      { error: 'Error en el servidor al registrar' },
      { status: 500 }
    );
  }
}
