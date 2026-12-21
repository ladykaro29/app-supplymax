import { NextRequest, NextResponse } from 'next/server';
import { readFile, stat } from 'fs/promises';
import path from 'path';
import prisma from '@/lib/prisma';
import { requireAuth } from '@/lib/auth';
import { hasPermission } from '@/lib/rbac';
import {
  ALLOWED_PRIVATE_MIMES,
  PRIVATE_APPLICATIONS_DIR,
  PRIVATE_RECEIPTS_DIR,
} from '@/lib/fileSecurity';
import { recordAuditLog } from '@/lib/audit';
import { getClientIp } from '@/lib/rateLimit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ category: string; filename: string }> }
) {
  const auth = await requireAuth(req);
  if (auth.response) return auth.response;

  try {
    const { category, filename } = await context.params;
    const safeCategory = String(category || '').toLowerCase();
    if (safeCategory !== 'receipts' && safeCategory !== 'applications') {
      return NextResponse.json({ error: 'Categoría de archivo no válida.' }, { status: 400 });
    }

    const safeFilename = path.basename(decodeURIComponent(filename || ''));
    if (!safeFilename || safeFilename.includes('..')) {
      return NextResponse.json({ error: 'Nombre de archivo inválido.' }, { status: 400 });
    }

    const ext = path.extname(safeFilename).toLowerCase();
    const contentType = ALLOWED_PRIVATE_MIMES[ext];
    if (!contentType) {
      return NextResponse.json({ error: 'Tipo de archivo no permitido.' }, { status: 403 });
    }

    const actor = auth.session.user;
    let authorized = false;

    if (safeCategory === 'applications') {
      authorized = hasPermission(actor.role_id, 'applications:read');
    } else if (safeCategory === 'receipts') {
      if (
        hasPermission(actor.role_id, 'files:read_private_all') ||
        hasPermission(actor.role_id, 'files:read_private_receipts')
      ) {
        authorized = true;
      } else if (safeFilename.startsWith(`${actor.id.replace(/[^a-zA-Z0-9_-]/g, '')}_`)) {
        authorized = true;
      } else {
        const expectedUrl = `/api/private-files/receipts/${safeFilename}`;
        const ownedOrder = await prisma.order.findFirst({
          where: { userId: actor.id, paymentProofUrl: expectedUrl },
          select: { id: true },
        });
        authorized = Boolean(ownedOrder);
      }
    }

    if (!authorized) {
      await recordAuditLog({
        actor,
        action: 'PRIVATE_FILE_ACCESS_DENIED',
        resource: 'PrivateFile',
        resourceId: `${safeCategory}/${safeFilename}`,
        ipAddress: getClientIp(req),
      });
      return NextResponse.json(
        { error: 'No tienes permisos para acceder a este archivo.' },
        { status: 403 }
      );
    }

    const baseDir =
      safeCategory === 'receipts' ? PRIVATE_RECEIPTS_DIR : PRIVATE_APPLICATIONS_DIR;
    const filePath = path.resolve(baseDir, safeFilename);
    if (!filePath.startsWith(path.resolve(baseDir) + path.sep)) {
      return NextResponse.json({ error: 'Ruta de archivo inválida.' }, { status: 400 });
    }

    await stat(filePath);
    const buffer = await readFile(filePath);

    await recordAuditLog({
      actor,
      action: 'PRIVATE_FILE_ACCESSED',
      resource: 'PrivateFile',
      resourceId: `${safeCategory}/${safeFilename}`,
      ipAddress: getClientIp(req),
    });

    const disposition = ext === '.pdf' ? 'inline' : 'inline';

    return new NextResponse(buffer, {
      status: 200,
      headers: {
        'Content-Type': contentType,
        'Content-Disposition': `${disposition}; filename="${safeFilename}"`,
        'Cache-Control': 'private, no-store, max-age=0',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; sandbox",
      },
    });
  } catch {
    return NextResponse.json({ error: 'Archivo no encontrado.' }, { status: 404 });
  }
}
