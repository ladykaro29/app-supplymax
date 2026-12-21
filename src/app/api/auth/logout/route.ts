import { NextResponse } from 'next/server';
import {
  clearSessionCookie,
  extractRawSessionToken,
  getCurrentSession,
  revokeAllUserSessions,
  revokeSessionByToken,
} from '@/lib/auth';
import { recordAuditLog } from '@/lib/audit';
import { getClientIp } from '@/lib/rateLimit';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const session = await getCurrentSession(request);
  const rawToken = await extractRawSessionToken(request);
  const body = await request.json().catch(() => ({}));
  const allSessions = Boolean(body?.allSessions);

  if (session && allSessions) {
    await revokeAllUserSessions(session.user.id);
  } else if (rawToken) {
    await revokeSessionByToken(rawToken);
  }

  if (session) {
    await recordAuditLog({
      actor: session.user,
      action: allSessions ? 'AUTH_LOGOUT_ALL' : 'AUTH_LOGOUT',
      resource: 'Session',
      resourceId: session.sessionId,
      ipAddress: getClientIp(request),
    });
  }

  const response = NextResponse.json({ success: true });
  return clearSessionCookie(response, request);
}
