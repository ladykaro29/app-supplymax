import { NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { ensureDatabaseSchema, sanitizeJsonPayload } from '@/lib/dbInit';
import { requireAuth } from '@/lib/auth';
import { hasPermission } from '@/lib/rbac';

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
      if (!hasPermission(actor.role_id, 'team:read')) {
        return NextResponse.json(
          { error: 'Acceso denegado. Solo puedes consultar tu propio perfil.' },
          { status: 403 }
        );
      }
      targetUserId = requestedUserId;
    }

    const user = await prisma.user.findUnique({
      where: { id: targetUserId },
      include: {
        addresses: true,
      },
    });

    if (!user) {
      return NextResponse.json({ error: 'Usuario no encontrado' }, { status: 404 });
    }

    const { password: _, ...userWithoutPassword } = user;
    return NextResponse.json(sanitizeJsonPayload(userWithoutPassword));
  } catch (error) {
    console.error('[PROFILE GET ERROR]:', error instanceof Error ? error.message : error);
    return NextResponse.json({ error: 'Error al obtener perfil' }, { status: 500 });
  }
}

export async function PUT(request: Request) {
  const auth = await requireAuth(request);
  if (auth.response) return auth.response;

  try {
    await ensureDatabaseSchema();

    const body = await request.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: 'Datos inválidos' }, { status: 400 });
    }

    const { name, phone, idNumber, newsletter } = body as Record<string, unknown>;

    // SECURITY: Always update exclusively the authenticated user's own profile (no IDOR).
    const updatedUser = await prisma.user.update({
      where: { id: auth.session.user.id },
      data: {
        ...(typeof name === 'string' && name.trim() ? { name: name.trim().slice(0, 120) } : {}),
        ...(phone !== undefined
          ? { phone: phone ? String(phone).trim().slice(0, 40) : null }
          : {}),
        ...(idNumber !== undefined
          ? { idNumber: idNumber ? String(idNumber).trim().slice(0, 40) : null }
          : {}),
        ...(newsletter !== undefined ? { newsletter: Boolean(newsletter) } : {}),
      },
      include: {
        addresses: true,
      },
    });

    const { password: _, ...userWithoutPassword } = updatedUser;
    return NextResponse.json(sanitizeJsonPayload(userWithoutPassword));
  } catch (error) {
    console.error('[PROFILE UPDATE ERROR]:', error instanceof Error ? error.message : error);
    return NextResponse.json({ error: 'Error al actualizar perfil' }, { status: 500 });
  }
}
