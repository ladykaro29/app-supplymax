import { NextRequest, NextResponse } from 'next/server';
import { readFile, stat } from 'fs/promises';
import path from 'path';
import { ALLOWED_PUBLIC_IMAGE_MIMES, PUBLIC_UPLOADS_DIR } from '@/lib/fileSecurity';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ filename: string }> }
) {
  try {
    const { filename } = await context.params;
    if (!filename) {
      return new NextResponse('Archivo no especificado', { status: 400 });
    }

    // Sanitize filename to prevent directory traversal
    const safeFilename = path.basename(decodeURIComponent(filename));
    const ext = path.extname(safeFilename).toLowerCase();

    // Explicitly block SVG and any non-raster image extension to prevent Stored XSS
    const contentType = ALLOWED_PUBLIC_IMAGE_MIMES[ext];
    if (!contentType) {
      return new NextResponse('Tipo de archivo no permitido', {
        status: 403,
        headers: { 'X-Content-Type-Options': 'nosniff' },
      });
    }

    const filePath = path.resolve(PUBLIC_UPLOADS_DIR, safeFilename);
    if (!filePath.startsWith(path.resolve(PUBLIC_UPLOADS_DIR) + path.sep)) {
      return new NextResponse('Ruta inválida', { status: 400 });
    }

    await stat(filePath);
    const fileBuffer = await readFile(filePath);

    return new NextResponse(fileBuffer, {
      status: 200,
      headers: {
        'Content-Type': contentType,
        'Cache-Control': 'public, max-age=31536000, immutable',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; sandbox",
      },
    });
  } catch {
    return new NextResponse('Imagen no encontrada', {
      status: 404,
      headers: { 'X-Content-Type-Options': 'nosniff' },
    });
  }
}
