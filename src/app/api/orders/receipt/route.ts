import { NextRequest, NextResponse } from 'next/server';
import { writeFile, mkdir, unlink } from 'fs/promises';
import path from 'path';
import { requireAuth } from '@/lib/auth';
import {
  generateSafeFilename,
  PRIVATE_RECEIPTS_DIR,
  validateUploadedFile,
} from '@/lib/fileSecurity';
import { scanPaymentReceiptWithGemini } from '@/lib/receiptScanner';
import { checkRateLimit, getClientIp, rateLimitResponse } from '@/lib/rateLimit';
import { recordAuditLog } from '@/lib/audit';
import { sanitizeJsonPayload } from '@/lib/dbInit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_RECEIPT_BYTES = 8 * 1024 * 1024; // 8 MB

export async function POST(req: NextRequest) {
  const auth = await requireAuth(req);
  if (auth.response) return auth.response;

  const ip = getClientIp(req);
  const rl = checkRateLimit(`receipt-upload:${auth.session.user.id}`, 10, 15 * 60 * 1000);
  if (!rl.allowed) return rateLimitResponse(rl.retryAfterSeconds);

  try {
    const formData = await req.formData();
    const file = (formData.get('receipt') || formData.get('file')) as File | null;
    const rawExpectedVes = formData.get('expectedAmountVes');
    const rawExpectedUsd = formData.get('expectedAmountUsd');

    const expectedAmountVes =
      rawExpectedVes !== null && rawExpectedVes !== '' ? Number(rawExpectedVes) : null;
    const expectedAmountUsd =
      rawExpectedUsd !== null && rawExpectedUsd !== '' ? Number(rawExpectedUsd) : null;

    if (!file || typeof file.arrayBuffer !== 'function') {
      return NextResponse.json(
        { error: 'Debes adjuntar una imagen o PDF del comprobante.' },
        { status: 400 }
      );
    }

    const bytes = await file.arrayBuffer();
    const buffer = Buffer.from(bytes);

    const validation = validateUploadedFile(
      buffer,
      file.name || 'receipt',
      file.type || '',
      {
        allowedKinds: ['image', 'pdf'],
        maxBytes: MAX_RECEIPT_BYTES,
      }
    );

    if (!validation.ok || !validation.safeExt) {
      return NextResponse.json(
        { error: validation.error || 'Archivo de comprobante no válido.' },
        { status: 400 }
      );
    }

    await mkdir(PRIVATE_RECEIPTS_DIR, { recursive: true });

    // Prefix filename with owner userId so authorization can be verified even before order commit
    const safeUserPrefix = auth.session.user.id.replace(/[^a-zA-Z0-9_-]/g, '');
    const filename = generateSafeFilename(safeUserPrefix, validation.safeExt);
    const filePath = path.join(PRIVATE_RECEIPTS_DIR, filename);

    await writeFile(filePath, buffer);

    // Run Gemini Vision forensic scan on the payment receipt
    const verification = await scanPaymentReceiptWithGemini({
      buffer,
      mimeType: validation.detectedMime || 'image/jpeg',
      expectedAmountVes:
        expectedAmountVes !== null && Number.isFinite(expectedAmountVes)
          ? expectedAmountVes
          : null,
      expectedAmountUsd:
        expectedAmountUsd !== null && Number.isFinite(expectedAmountUsd)
          ? expectedAmountUsd
          : null,
    });

    // If AI clearly flags the capture as invalid, failed, tampered or duplicate -> delete file & reject
    if (verification.status === 'REJECTED') {
      await unlink(filePath).catch(() => {});

      await recordAuditLog({
        actor: auth.session.user,
        action: 'RECEIPT_REJECTED_BY_AI',
        resource: 'PrivateFile',
        resourceId: filename,
        details: {
          confidence: verification.confidence,
          duplicateRefDetected: verification.duplicateRefDetected,
          warnings: verification.warnings,
          tamperingSigns: verification.tamperingSigns,
        },
        ipAddress: ip,
      });

      return NextResponse.json(
        sanitizeJsonPayload({
          error:
            verification.warnings[0] ||
            verification.summary ||
            'El comprobante no superó la verificación automática de autenticidad. Sube una captura clara y legítima.',
          verification,
        }),
        { status: 422 }
      );
    }

    const privateUrl = `/api/private-files/receipts/${filename}`;

    await recordAuditLog({
      actor: auth.session.user,
      action: 'RECEIPT_UPLOADED',
      resource: 'PrivateFile',
      resourceId: filename,
      details: {
        mime: validation.detectedMime,
        bytes: buffer.length,
        aiStatus: verification.status,
        aiConfidence: verification.confidence,
        detectedRef: verification.reference,
      },
      ipAddress: ip,
    });

    return NextResponse.json(
      sanitizeJsonPayload({
        success: true,
        url: privateUrl,
        filename,
        verification,
      })
    );
  } catch (err) {
    console.error('[RECEIPT UPLOAD ERROR]:', err instanceof Error ? err.message : err);
    return NextResponse.json(
      { error: 'Error al guardar el comprobante de pago.' },
      { status: 500 }
    );
  }
}
