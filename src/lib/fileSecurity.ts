import crypto from 'node:crypto';
import path from 'node:path';

export type AllowedFileKind = 'image' | 'pdf';

export interface FileValidationOptions {
  allowedKinds: AllowedFileKind[];
  maxBytes: number;
}

export interface FileValidationResult {
  ok: boolean;
  safeExt?: string;
  detectedMime?: string;
  kind?: AllowedFileKind;
  error?: string;
}

export const PUBLIC_UPLOADS_DIR = path.join(process.cwd(), 'public', 'uploads');
export const PRIVATE_STORAGE_ROOT = path.join(process.cwd(), 'storage', 'private');
export const PRIVATE_RECEIPTS_DIR = path.join(PRIVATE_STORAGE_ROOT, 'receipts');
export const PRIVATE_APPLICATIONS_DIR = path.join(PRIVATE_STORAGE_ROOT, 'applications');

const DANGEROUS_TEXT_PATTERNS = /<\s*svg\b|<\s*script\b|<\s*html\b|<\?xml\b|javascript:/i;

function isJpeg(buf: Buffer): boolean {
  return buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
}

function isPng(buf: Buffer): boolean {
  return (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  );
}

function isGif(buf: Buffer): boolean {
  if (buf.length < 6) return false;
  const header = buf.subarray(0, 6).toString('ascii');
  return header === 'GIF87a' || header === 'GIF89a';
}

function isWebp(buf: Buffer): boolean {
  return (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  );
}

function isHeifFamily(buf: Buffer): { ok: boolean; ext?: string; mime?: string } {
  if (buf.length < 12) return { ok: false };
  const boxType = buf.subarray(4, 8).toString('ascii');
  if (boxType !== 'ftyp') return { ok: false };
  const brand = buf.subarray(8, 12).toString('ascii').toLowerCase();
  if (brand === 'avif' || brand === 'avis') {
    return { ok: true, ext: '.avif', mime: 'image/avif' };
  }
  if (['heic', 'heix', 'hevc', 'hevx'].includes(brand)) {
    return { ok: true, ext: '.heic', mime: 'image/heic' };
  }
  if (['heif', 'mif1', 'msf1'].includes(brand)) {
    return { ok: true, ext: '.heif', mime: 'image/heif' };
  }
  return { ok: false };
}

function isPdf(buf: Buffer): boolean {
  return buf.length >= 5 && buf.subarray(0, 5).toString('ascii') === '%PDF-';
}

export function validateUploadedFile(
  buffer: Buffer,
  originalName: string,
  declaredMime: string,
  options: FileValidationOptions
): FileValidationResult {
  if (!buffer || buffer.length === 0) {
    return { ok: false, error: 'El archivo está vacío.' };
  }

  if (buffer.length > options.maxBytes) {
    const maxMb = (options.maxBytes / (1024 * 1024)).toFixed(0);
    return { ok: false, error: `El archivo excede el límite permitido (${maxMb} MB).` };
  }

  const extLower = path.extname(originalName || '').toLowerCase();
  const mimeLower = (declaredMime || '').toLowerCase();

  // Explicit SVG & active content blocklist
  if (extLower === '.svg' || extLower === '.svgz' || mimeLower.includes('svg')) {
    return { ok: false, error: 'Por seguridad, no se permiten archivos SVG.' };
  }

  const headSample = buffer.subarray(0, 512).toString('utf8');
  if (DANGEROUS_TEXT_PATTERNS.test(headSample)) {
    return { ok: false, error: 'Contenido de archivo no permitido por seguridad.' };
  }

  // Detect real type via magic bytes
  if (options.allowedKinds.includes('image')) {
    if (isJpeg(buffer)) {
      return { ok: true, safeExt: '.jpg', detectedMime: 'image/jpeg', kind: 'image' };
    }
    if (isPng(buffer)) {
      return { ok: true, safeExt: '.png', detectedMime: 'image/png', kind: 'image' };
    }
    if (isWebp(buffer)) {
      return { ok: true, safeExt: '.webp', detectedMime: 'image/webp', kind: 'image' };
    }
    if (isGif(buffer)) {
      return { ok: true, safeExt: '.gif', detectedMime: 'image/gif', kind: 'image' };
    }
    const heif = isHeifFamily(buffer);
    if (heif.ok && heif.ext && heif.mime) {
      return { ok: true, safeExt: heif.ext, detectedMime: heif.mime, kind: 'image' };
    }
  }

  if (options.allowedKinds.includes('pdf') && isPdf(buffer)) {
    return { ok: true, safeExt: '.pdf', detectedMime: 'application/pdf', kind: 'pdf' };
  }

  return {
    ok: false,
    error: 'Tipo de archivo no válido o contenido corrupto. Usa JPG, PNG, WebP, GIF, HEIC o PDF (según corresponda).',
  };
}

export function generateSafeFilename(prefix: string, safeExt: string): string {
  const cleanPrefix = prefix.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40) || 'file';
  const cleanExt = safeExt.startsWith('.') ? safeExt.toLowerCase() : `.${safeExt.toLowerCase()}`;
  return `${cleanPrefix}_${crypto.randomUUID()}${cleanExt}`;
}

export const ALLOWED_PUBLIC_IMAGE_MIMES: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
  '.heic': 'image/heic',
  '.heif': 'image/heif',
};

export const ALLOWED_PRIVATE_MIMES: Record<string, string> = {
  ...ALLOWED_PUBLIC_IMAGE_MIMES,
  '.pdf': 'application/pdf',
};
