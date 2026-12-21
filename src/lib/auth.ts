import crypto from 'node:crypto';
import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { ensureDatabaseSchema } from '@/lib/dbInit';
import { hasAnyPermission, hasPermission, Permission } from '@/lib/rbac';
import { getClientIp } from '@/lib/rateLimit';

export const SESSION_COOKIE_NAME = 'supplymax_session';
export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
export const SESSION_TTL_SECONDS = Math.floor(SESSION_TTL_MS / 1000);

const EPHEMERAL_GLOBAL_KEY = '__supplymax_ephemeral_session_secret__';

function getSessionSecret(): string {
  const configured = process.env.SESSION_SECRET?.trim();
  if (configured && configured.length >= 16) {
    return configured;
  }

  // Fallback ephemeral per-process secret so dev/build works without hardcoding a weak secret.
  // In production, operators must set SESSION_SECRET in Easypanel environment variables.
  const g = globalThis as unknown as Record<string, string | undefined>;
  if (!g[EPHEMERAL_GLOBAL_KEY]) {
    g[EPHEMERAL_GLOBAL_KEY] = crypto.randomBytes(32).toString('hex');
    if (process.env.NODE_ENV === 'production') {
      console.warn(
        '[AUTH WARNING] SESSION_SECRET no está definida o es demasiado corta. Configura SESSION_SECRET (>=32 chars) en las variables de entorno para que las sesiones persistan entre reinicios.'
      );
    }
  }
  return g[EPHEMERAL_GLOBAL_KEY] as string;
}

export function hashToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

function signPayload(payload: string): string {
  return crypto
    .createHmac('sha256', getSessionSecret())
    .update(payload)
    .digest('base64url');
}

function verifySignature(payload: string, signature: string): boolean {
  const expected = signPayload(payload);
  const bufA = Buffer.from(expected, 'utf8');
  const bufB = Buffer.from(signature, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export interface SafeSessionUser {
  id: string;
  name: string;
  email: string;
  role_id: string;
  level: string | null;
  sub_level: string | null;
  status: string;
  tokens: number;
  affiliate_code: string | null;
  coach_tier: number | null;
  is_featured: boolean | null;
  image: string | null;
  phone: string | null;
  idNumber: string | null;
  newsletter: boolean;
  addresses: Array<{
    id: string;
    name: string;
    agency: string;
    details: string;
    isDefault: boolean;
  }>;
}

export interface AuthenticatedSession {
  sessionId: string;
  expiresAt: Date;
  user: SafeSessionUser;
}

export function isSecureRequest(request?: Request): boolean {
  if (process.env.COOKIE_SECURE === 'false') return false;
  if (process.env.COOKIE_SECURE === 'true') return true;
  if (request) {
    const proto = request.headers.get('x-forwarded-proto');
    if (proto) return proto.split(',')[0].trim() === 'https';
    try {
      return new URL(request.url).protocol === 'https:';
    } catch {
      // ignore
    }
  }
  return process.env.NODE_ENV === 'production';
}

export function buildSessionCookieOptions(request?: Request, maxAge = SESSION_TTL_SECONDS) {
  return {
    name: SESSION_COOKIE_NAME,
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: isSecureRequest(request),
    path: '/',
    maxAge,
  };
}

export function parseCookieFromHeader(cookieHeader: string | null, name: string): string | null {
  if (!cookieHeader) return null;
  const parts = cookieHeader.split(';');
  for (const part of parts) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    if (k === name) {
      return decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return null;
}

export async function createSession(
  userId: string,
  request?: Request
): Promise<{ token: string; sessionId: string; expiresAt: Date }> {
  await ensureDatabaseSchema();

  const randomPart = crypto.randomBytes(32).toString('base64url');
  const sessionId = crypto.randomUUID();
  const payload = `${sessionId}.${randomPart}`;
  const sig = signPayload(payload);
  const fullToken = `${payload}.${sig}`;
  const tokenHash = hashToken(fullToken);
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);

  const ipAddress = request ? getClientIp(request) : null;
  const userAgent = request ? request.headers.get('user-agent')?.slice(0, 250) || null : null;

  await prisma.session.create({
    data: {
      id: sessionId,
      tokenHash,
      userId,
      expiresAt,
      ipAddress,
      userAgent,
    },
  });

  return { token: fullToken, sessionId, expiresAt };
}

export function attachSessionCookie(
  response: NextResponse,
  token: string,
  request?: Request
): NextResponse {
  const opts = buildSessionCookieOptions(request);
  response.cookies.set(opts.name, token, {
    httpOnly: opts.httpOnly,
    sameSite: opts.sameSite,
    secure: opts.secure,
    path: opts.path,
    maxAge: opts.maxAge,
  });
  return response;
}

export function clearSessionCookie(response: NextResponse, request?: Request): NextResponse {
  const opts = buildSessionCookieOptions(request, 0);
  response.cookies.set(opts.name, '', {
    httpOnly: opts.httpOnly,
    sameSite: opts.sameSite,
    secure: opts.secure,
    path: opts.path,
    maxAge: 0,
  });
  return response;
}

export async function extractRawSessionToken(request?: Request): Promise<string | null> {
  if (request) {
    return parseCookieFromHeader(request.headers.get('cookie'), SESSION_COOKIE_NAME);
  }
  try {
    const cookieStore = await cookies();
    return cookieStore.get(SESSION_COOKIE_NAME)?.value || null;
  } catch {
    return null;
  }
}

export async function getCurrentSession(request?: Request): Promise<AuthenticatedSession | null> {
  const rawToken = await extractRawSessionToken(request);
  if (!rawToken) return null;

  const segments = rawToken.split('.');
  if (segments.length !== 3) return null;

  const [sessionId, randomPart, sig] = segments;
  if (!sessionId || !randomPart || !sig) return null;

  const payload = `${sessionId}.${randomPart}`;
  if (!verifySignature(payload, sig)) {
    return null;
  }

  try {
    await ensureDatabaseSchema();
    const tokenHash = hashToken(rawToken);
    const session = await prisma.session.findUnique({
      where: { tokenHash },
      include: {
        user: {
          include: {
            addresses: true,
          },
        },
      },
    });

    if (!session) return null;
    if (session.revokedAt) return null;
    if (session.expiresAt.getTime() <= Date.now()) return null;
    if (!session.user) return null;
    if ((session.user.status || '').toLowerCase() !== 'active') return null;

    const { password: _, ...safeUser } = session.user;
    return {
      sessionId: session.id,
      expiresAt: session.expiresAt,
      user: safeUser as SafeSessionUser,
    };
  } catch (err) {
    console.error('[AUTH] Session lookup error:', err instanceof Error ? err.message : err);
    return null;
  }
}

export async function revokeSessionByToken(rawToken: string | null): Promise<void> {
  if (!rawToken) return;
  try {
    await ensureDatabaseSchema();
    const tokenHash = hashToken(rawToken);
    await prisma.session.updateMany({
      where: { tokenHash, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  } catch {
    // ignore if already deleted/revoked
  }
}

export async function revokeAllUserSessions(
  userId: string,
  exceptSessionId?: string
): Promise<void> {
  try {
    await ensureDatabaseSchema();
    await prisma.session.updateMany({
      where: {
        userId,
        revokedAt: null,
        ...(exceptSessionId ? { NOT: { id: exceptSessionId } } : {}),
      },
      data: { revokedAt: new Date() },
    });
  } catch (err) {
    console.warn('[AUTH] Error revoking user sessions:', err instanceof Error ? err.message : err);
  }
}

export async function requireAuth(
  request: Request
): Promise<
  | { session: AuthenticatedSession; response: null }
  | { session: null; response: NextResponse }
> {
  const session = await getCurrentSession(request);
  if (!session) {
    return {
      session: null,
      response: NextResponse.json(
        { error: 'No autenticado. Por favor inicia sesión.' },
        { status: 401 }
      ),
    };
  }
  return { session, response: null };
}

export async function requirePermission(
  request: Request,
  required: Permission | Permission[]
): Promise<
  | { session: AuthenticatedSession; response: null }
  | { session: null; response: NextResponse }
> {
  const auth = await requireAuth(request);
  if (auth.response) return auth;

  const allowed = Array.isArray(required)
    ? hasAnyPermission(auth.session.user.role_id, required)
    : hasPermission(auth.session.user.role_id, required);

  if (!allowed) {
    return {
      session: null,
      response: NextResponse.json(
        { error: 'Acceso denegado. No tienes permisos para esta operación.' },
        { status: 403 }
      ),
    };
  }

  return auth;
}
