import { NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { ensureDatabaseSchema, sanitizeJsonPayload } from '@/lib/dbInit';
import { requirePermission, revokeAllUserSessions } from '@/lib/auth';
import { hashPassword, validatePasswordStrength } from '@/lib/password';
import { isAssignableRole } from '@/lib/rbac';
import { recordAuditLog } from '@/lib/audit';
import { getClientIp } from '@/lib/rateLimit';

export const dynamic = 'force-dynamic';

// GET: List all team / system users
export async function GET(request: Request) {
  const auth = await requirePermission(request, 'team:read');
  if (auth.response) return auth.response;

  try {
    await ensureDatabaseSchema();

    const users = await prisma.user.findMany({
      select: {
        id: true,
        name: true,
        email: true,
        role_id: true,
        status: true,
        level: true,
        sub_level: true,
        phone: true,
        idNumber: true,
        createdAt: true,
      },
      orderBy: [{ role_id: 'asc' }, { createdAt: 'desc' }],
    });

    return NextResponse.json(sanitizeJsonPayload({ users }));
  } catch (error) {
    console.error('[API ADMIN TEAM GET ERROR]:', error instanceof Error ? error.message : error);
    return NextResponse.json(
      { error: 'Error al obtener el equipo.' },
      { status: 500 }
    );
  }
}

// POST: Create a new user with a specific validated role and hashed password
export async function POST(request: Request) {
  const auth = await requirePermission(request, 'team:write');
  if (auth.response) return auth.response;

  try {
    await ensureDatabaseSchema();

    const body = await request.json();
    const { name, email, password, role_id, role, status, phone, idNumber } = body;
    const finalRole = String(role_id || role || 'Empleado').trim();

    if (!name || !email || !password) {
      return NextResponse.json(
        { error: 'Nombre, correo electrónico, contraseña y rol son requeridos.' },
        { status: 400 }
      );
    }

    if (!isAssignableRole(finalRole)) {
      return NextResponse.json(
        { error: 'El rol especificado no es válido.' },
        { status: 400 }
      );
    }

    const strength = validatePasswordStrength(String(password));
    if (!strength.valid) {
      return NextResponse.json({ error: strength.error }, { status: 400 });
    }

    const normalizedEmail = String(email).toLowerCase().trim();

    const existing = await prisma.user.findUnique({
      where: { email: normalizedEmail },
      select: { id: true },
    });

    if (existing) {
      return NextResponse.json(
        { error: 'Ya existe un usuario registrado con este correo electrónico.' },
        { status: 409 }
      );
    }

    const passwordHash = await hashPassword(String(password));

    const newUser = await prisma.user.create({
      data: {
        name: String(name).trim().slice(0, 120),
        email: normalizedEmail,
        password: passwordHash,
        role_id: finalRole,
        status: status === 'Pending' || status === 'Suspended' ? status : 'Active',
        phone: phone ? String(phone).trim().slice(0, 40) : null,
        idNumber: idNumber ? String(idNumber).trim().slice(0, 40) : null,
      },
      select: {
        id: true,
        name: true,
        email: true,
        role_id: true,
        status: true,
        level: true,
        phone: true,
        idNumber: true,
        createdAt: true,
      },
    });

    await recordAuditLog({
      actor: auth.session.user,
      action: 'TEAM_USER_CREATED',
      resource: 'User',
      resourceId: newUser.id,
      details: { email: newUser.email, role_id: newUser.role_id, status: newUser.status },
      ipAddress: getClientIp(request),
    });

    return NextResponse.json(sanitizeJsonPayload(newUser), { status: 201 });
  } catch (error) {
    console.error('[API ADMIN TEAM POST ERROR]:', error instanceof Error ? error.message : error);
    return NextResponse.json(
      { error: 'Error al crear el usuario.' },
      { status: 500 }
    );
  }
}

// PATCH: Update user role or status
export async function PATCH(request: Request) {
  const auth = await requirePermission(request, 'team:write');
  if (auth.response) return auth.response;

  try {
    await ensureDatabaseSchema();

    const body = await request.json();
    const { id, role_id, role, status, name } = body;
    const finalRole = role_id || role;

    if (!id) {
      return NextResponse.json({ error: 'El ID de usuario es obligatorio.' }, { status: 400 });
    }

    if (finalRole && !isAssignableRole(String(finalRole))) {
      return NextResponse.json({ error: 'El rol especificado no es válido.' }, { status: 400 });
    }

    const updateData: Record<string, unknown> = {};
    if (finalRole) updateData.role_id = String(finalRole).trim();
    if (status) updateData.status = String(status).trim();
    if (name) updateData.name = String(name).trim().slice(0, 120);

    const updatedUser = await prisma.user.update({
      where: { id },
      data: updateData,
      select: {
        id: true,
        name: true,
        email: true,
        role_id: true,
        status: true,
        level: true,
        phone: true,
        idNumber: true,
        createdAt: true,
      },
    });

    // Revoke existing sessions whenever role or status changes
    if (finalRole || status) {
      await revokeAllUserSessions(id);
    }

    await recordAuditLog({
      actor: auth.session.user,
      action: 'TEAM_USER_UPDATED',
      resource: 'User',
      resourceId: id,
      details: { role_id: updatedUser.role_id, status: updatedUser.status },
      ipAddress: getClientIp(request),
    });

    return NextResponse.json(sanitizeJsonPayload(updatedUser));
  } catch (error) {
    console.error('[API ADMIN TEAM PATCH ERROR]:', error instanceof Error ? error.message : error);
    return NextResponse.json(
      { error: 'Error al actualizar el usuario.' },
      { status: 500 }
    );
  }
}

// DELETE: Remove a user safely (revoking sessions & cleaning related records)
export async function DELETE(request: Request) {
  const auth = await requirePermission(request, 'team:delete');
  if (auth.response) return auth.response;

  try {
    await ensureDatabaseSchema();

    const { searchParams } = new URL(request.url);
    const id = searchParams.get('id');

    if (!id) {
      return NextResponse.json({ error: 'El ID del usuario es requerido.' }, { status: 400 });
    }

    if (id === auth.session.user.id) {
      return NextResponse.json(
        { error: 'No puedes eliminar tu propia cuenta activa.' },
        { status: 400 }
      );
    }

    const targetUser = await prisma.user.findUnique({
      where: { id },
      select: { id: true, email: true, role_id: true },
    });

    if (!targetUser) {
      return NextResponse.json({ error: 'Usuario no encontrado.' }, { status: 404 });
    }

    if (
      targetUser.email.toLowerCase() === 'admin@supplymax.app' ||
      targetUser.email.toLowerCase() === 'admin@supplymax.com'
    ) {
      return NextResponse.json(
        { error: 'No se puede eliminar la cuenta de Administrador Principal del sistema.' },
        { status: 403 }
      );
    }

    await revokeAllUserSessions(id);

    await prisma.$transaction(async (tx) => {
      await tx.session.deleteMany({ where: { userId: id } });
      await tx.address.deleteMany({ where: { userId: id } });
      await tx.review.deleteMany({ where: { userId: id } });
      const userOrders = await tx.order.findMany({ where: { userId: id }, select: { id: true } });
      if (userOrders.length > 0) {
        const orderIds = userOrders.map((o) => o.id);
        await tx.orderItem.deleteMany({ where: { orderId: { in: orderIds } } });
        await tx.order.deleteMany({ where: { userId: id } });
      }
      await tx.user.delete({ where: { id } });
    });

    await recordAuditLog({
      actor: auth.session.user,
      action: 'TEAM_USER_DELETED',
      resource: 'User',
      resourceId: id,
      details: { email: targetUser.email, role_id: targetUser.role_id },
      ipAddress: getClientIp(request),
    });

    return NextResponse.json({ success: true, message: 'Usuario eliminado correctamente.' });
  } catch (error) {
    console.error('[API ADMIN TEAM DELETE ERROR]:', error instanceof Error ? error.message : error);
    return NextResponse.json(
      { error: 'Error al eliminar el usuario.' },
      { status: 500 }
    );
  }
}
