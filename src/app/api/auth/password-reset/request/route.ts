import crypto from 'node:crypto';
import { NextResponse } from 'next/server';
import { Resend } from 'resend';
import prisma from '@/lib/prisma';
import { ensureDatabaseSchema } from '@/lib/dbInit';
import { hashToken } from '@/lib/auth';
import { checkRateLimit, getClientIp, rateLimitResponse } from '@/lib/rateLimit';
import { recordAuditLog } from '@/lib/audit';

export const dynamic = 'force-dynamic';

const RESET_TTL_MS = 30 * 60 * 1000; // 30 minutes

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export async function POST(request: Request) {
  const ip = getClientIp(request);
  const rl = checkRateLimit(`pwd-reset-req:${ip}`, 5, 15 * 60 * 1000);
  if (!rl.allowed) return rateLimitResponse(rl.retryAfterSeconds);

  try {
    await ensureDatabaseSchema();
    const body = await request.json().catch(() => null);
    const normalizedEmail = String(body?.email || '').trim().toLowerCase();

    if (!normalizedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
      return NextResponse.json(
        { error: 'Ingresa un correo electrónico válido.' },
        { status: 400 }
      );
    }

    const user = await prisma.user.findUnique({
      where: { email: normalizedEmail },
      select: { id: true, name: true, email: true, role_id: true },
    });

    // Always return the same generic success message to prevent account enumeration
    const genericMessage =
      'Si el correo existe en nuestro sistema, recibirás instrucciones para restablecer tu contraseña.';

    if (!user) {
      return NextResponse.json({ success: true, message: genericMessage });
    }

    // Delete previous reset tokens for this email
    await prisma.verificationToken.deleteMany({
      where: { email: user.email },
    });

    const rawToken = crypto.randomBytes(32).toString('base64url');
    const tokenHash = hashToken(rawToken);
    const expires = new Date(Date.now() + RESET_TTL_MS);

    await prisma.verificationToken.create({
      data: {
        email: user.email,
        token: tokenHash,
        expires,
      },
    });

    if (process.env.RESEND_API_KEY) {
      try {
        const resend = new Resend(process.env.RESEND_API_KEY);
        const siteBase = (process.env.NEXT_PUBLIC_SITE_URL || 'https://www.supplymax.app').replace(/\/+$/, '');
        const resetLink = `${siteBase}/login?resetToken=${encodeURIComponent(rawToken)}`;

        await resend.emails.send({
          from: 'SupplyMax <onboarding@resend.dev>',
          to: user.email,
          subject: 'Restablecimiento de contraseña — SupplyMax',
          html: `
            <h2>Hola ${escapeHtml(user.name)},</h2>
            <p>Recibimos una solicitud para restablecer la contraseña de tu cuenta en SupplyMax.</p>
            <p>Usa este enlace (válido por 30 minutos):</p>
            <p><a href="${escapeHtml(resetLink)}">Restablecer mi contraseña</a></p>
            <p>O ingresa este código temporal en la pantalla de recuperación:</p>
            <p><code>${escapeHtml(rawToken)}</code></p>
            <p>Si no solicitaste este cambio, puedes ignorar este mensaje.</p>
          `,
        });
      } catch (emailErr) {
        console.warn('[PWD RESET] Email delivery warning:', emailErr instanceof Error ? emailErr.message : emailErr);
      }
    }

    await recordAuditLog({
      actor: user,
      action: 'PASSWORD_RESET_REQUESTED',
      resource: 'User',
      resourceId: user.id,
      ipAddress: ip,
    });

    return NextResponse.json({ success: true, message: genericMessage });
  } catch (err) {
    console.error('[PWD RESET REQUEST ERROR]:', err instanceof Error ? err.message : err);
    return NextResponse.json(
      { error: 'No se pudo procesar la solicitud en este momento.' },
      { status: 500 }
    );
  }
}
