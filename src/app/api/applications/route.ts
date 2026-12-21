import { NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import fs from 'fs/promises';
import path from 'path';
import { Resend } from 'resend';
import { ensureDatabaseSchema, sanitizeJsonPayload } from '@/lib/dbInit';
import { requirePermission } from '@/lib/auth';
import {
  generateSafeFilename,
  PRIVATE_APPLICATIONS_DIR,
  validateUploadedFile,
} from '@/lib/fileSecurity';
import { checkRateLimit, getClientIp, rateLimitResponse } from '@/lib/rateLimit';

export const dynamic = 'force-dynamic';

const MAX_DEGREE_BYTES = 8 * 1024 * 1024; // 8 MB

function escapeHtml(value: string): string {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export async function POST(req: Request) {
  const ip = getClientIp(req);
  const rl = checkRateLimit(`applications:${ip}`, 5, 15 * 60 * 1000);
  if (!rl.allowed) return rateLimitResponse(rl.retryAfterSeconds);

  try {
    await ensureDatabaseSchema();
    const formData = await req.formData();

    const type = String(formData.get('type') || '').trim().slice(0, 40);
    const firstName = String(formData.get('firstName') || '').trim().slice(0, 80);
    const lastName = String(formData.get('lastName') || '').trim().slice(0, 80);
    const email = String(formData.get('email') || '').trim().toLowerCase().slice(0, 120);
    const phone = String(formData.get('phone') || '').trim().slice(0, 40);
    const instagram = String(formData.get('instagram') || '').trim().slice(0, 80);
    const tiktok = String(formData.get('tiktok') || '').trim().slice(0, 80);
    const affiliatesCountStr = String(formData.get('affiliatesCount') || '').trim();
    const degreesFile = formData.get('degrees') as File | null;

    if (!type || !firstName || !lastName || !email || !phone || !instagram) {
      return NextResponse.json(
        { error: 'Por favor completa todos los campos obligatorios.' },
        { status: 400 }
      );
    }

    let degreesPath = '';

    // Handle private credential upload securely with magic-bytes validation
    if (degreesFile && typeof degreesFile.arrayBuffer === 'function' && degreesFile.size > 0) {
      const buffer = Buffer.from(await degreesFile.arrayBuffer());
      const validation = validateUploadedFile(
        buffer,
        degreesFile.name || 'credential',
        degreesFile.type || '',
        {
          allowedKinds: ['image', 'pdf'],
          maxBytes: MAX_DEGREE_BYTES,
        }
      );

      if (!validation.ok || !validation.safeExt) {
        return NextResponse.json(
          { error: validation.error || 'Archivo adjunto inválido. Usa PDF o imagen (JPG/PNG/WebP).' },
          { status: 400 }
        );
      }

      await fs.mkdir(PRIVATE_APPLICATIONS_DIR, { recursive: true });
      const fileName = generateSafeFilename('app', validation.safeExt);
      const filePath = path.join(PRIVATE_APPLICATIONS_DIR, fileName);
      await fs.writeFile(filePath, buffer);

      degreesPath = `/api/private-files/applications/${fileName}`;
    }

    const application = await prisma.application.create({
      data: {
        type,
        firstName,
        lastName,
        email,
        phone,
        instagram,
        tiktok: tiktok || null,
        affiliatesCount: affiliatesCountStr ? parseInt(affiliatesCountStr, 10) || null : null,
        degrees: degreesPath,
        status: 'PENDIENTE',
      },
    });

    // Real Email Notification via Resend with strict HTML escaping
    if (process.env.RESEND_API_KEY) {
      try {
        const resend = new Resend(process.env.RESEND_API_KEY);
        const notifyTo = process.env.APPLICATIONS_NOTIFY_EMAIL || 'suplygym.08@gmail.com';
        const siteBase = (process.env.NEXT_PUBLIC_SITE_URL || 'https://www.supplymax.app').replace(/\/+$/, '');

        await resend.emails.send({
          from: 'SupplyMax <onboarding@resend.dev>',
          to: notifyTo,
          subject: `NUEVA SOLICITUD: ${escapeHtml(type.toUpperCase())}`,
          html: `
            <h1>Nueva Solicitud de Equipo</h1>
            <p><strong>Tipo:</strong> ${escapeHtml(type)}</p>
            <p><strong>Nombre:</strong> ${escapeHtml(firstName)} ${escapeHtml(lastName)}</p>
            <p><strong>Email:</strong> ${escapeHtml(email)}</p>
            <p><strong>Teléfono:</strong> ${escapeHtml(phone)}</p>
            <p><strong>Instagram:</strong> ${escapeHtml(instagram)}</p>
            <p><strong>TikTok:</strong> ${escapeHtml(tiktok || 'N/A')}</p>
            ${affiliatesCountStr ? `<p><strong>Alumnos/Afiliados:</strong> ${escapeHtml(affiliatesCountStr)}</p>` : ''}
            ${degreesPath ? `<p><strong>Títulos (requiere sesión Admin):</strong> <a href="${escapeHtml(siteBase + degreesPath)}">Ver Documento</a></p>` : ''}
            <br/>
            <p>Gestiona esta solicitud en el panel de administración.</p>
          `,
        });
      } catch (emailError) {
        console.error('Failed to send application email:', emailError instanceof Error ? emailError.message : emailError);
      }
    }

    return NextResponse.json(sanitizeJsonPayload(application), { status: 201 });
  } catch (error) {
    console.error('Error creating application:', error instanceof Error ? error.message : error);
    return NextResponse.json({ error: 'Failed to submit application' }, { status: 500 });
  }
}

export async function GET(request: Request) {
  const auth = await requirePermission(request, 'applications:read');
  if (auth.response) return auth.response;

  try {
    await ensureDatabaseSchema();
    const applications = await prisma.application.findMany({
      orderBy: { createdAt: 'desc' },
    });
    return NextResponse.json(sanitizeJsonPayload(applications));
  } catch (error) {
    console.error('Error fetching applications:', error instanceof Error ? error.message : error);
    return NextResponse.json({ error: 'Failed to fetch applications' }, { status: 500 });
  }
}
