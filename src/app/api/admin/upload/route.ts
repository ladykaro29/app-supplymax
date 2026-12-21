import { NextRequest, NextResponse } from 'next/server';
import { writeFile, mkdir } from 'fs/promises';
import path from 'path';
import { requirePermission } from '@/lib/auth';
import {
  generateSafeFilename,
  PUBLIC_UPLOADS_DIR,
  validateUploadedFile,
} from '@/lib/fileSecurity';
import { checkRateLimit, getClientIp, rateLimitResponse } from '@/lib/rateLimit';
import { recordAuditLog } from '@/lib/audit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_FILES = 10;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MB per image

export async function POST(req: NextRequest) {
  const auth = await requirePermission(req, 'files:upload_public');
  if (auth.response) return auth.response;

  const ip = getClientIp(req);
  const rl = checkRateLimit(`admin-upload:${auth.session.user.id}`, 20, 15 * 60 * 1000);
  if (!rl.allowed) return rateLimitResponse(rl.retryAfterSeconds);

  try {
    const formData = await req.formData();

    let files = formData.getAll('files') as File[];
    if (!files || files.length === 0) {
      const single = formData.getAll('file') as File[];
      if (single && single.length > 0) {
        files = single;
      }
    }

    if (!files || files.length === 0) {
      return NextResponse.json({ error: 'No se envió ningún archivo.' }, { status: 400 });
    }

    if (files.length > MAX_FILES) {
      files = files.slice(0, MAX_FILES);
    }

    await mkdir(PUBLIC_UPLOADS_DIR, { recursive: true });

    const uploadedUrls: string[] = [];
    const rejectedReasons: string[] = [];

    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      if (!file || typeof file.arrayBuffer !== 'function') continue;

      const bytes = await file.arrayBuffer();
      const buffer = Buffer.from(bytes);

      const validation = validateUploadedFile(
        buffer,
        file.name || `image_${i}`,
        file.type || '',
        {
          allowedKinds: ['image'],
          maxBytes: MAX_IMAGE_BYTES,
        }
      );

      if (!validation.ok || !validation.safeExt) {
        rejectedReasons.push(`${file.name || `archivo_${i}`}: ${validation.error}`);
        continue;
      }

      const filename = generateSafeFilename('product', validation.safeExt);
      const filePath = path.join(PUBLIC_UPLOADS_DIR, filename);
      await writeFile(filePath, buffer);
      uploadedUrls.push(`/api/uploads/${filename}`);
    }

    if (uploadedUrls.length === 0) {
      return NextResponse.json(
        {
          error:
            rejectedReasons[0] ||
            'No se pudieron procesar las imágenes. Solo se aceptan imágenes válidas (JPG, PNG, WebP, GIF, HEIC, AVIF) sin SVG.',
          rejected: rejectedReasons,
        },
        { status: 400 }
      );
    }

    await recordAuditLog({
      actor: auth.session.user,
      action: 'PUBLIC_IMAGE_UPLOADED',
      resource: 'Upload',
      details: { count: uploadedUrls.length, rejectedCount: rejectedReasons.length },
      ipAddress: ip,
    });

    return NextResponse.json({
      url: uploadedUrls[0],
      urls: uploadedUrls,
      count: uploadedUrls.length,
      rejected: rejectedReasons,
      success: true,
    });
  } catch (error) {
    console.error('[UPLOAD ERROR]:', error instanceof Error ? error.message : error);
    return NextResponse.json(
      { error: 'Error interno al procesar y guardar la imagen.' },
      { status: 500 }
    );
  }
}
