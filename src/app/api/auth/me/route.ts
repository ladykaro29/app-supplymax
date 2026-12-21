import { NextResponse } from 'next/server';
import { getCurrentSession } from '@/lib/auth';
import { sanitizeJsonPayload } from '@/lib/dbInit';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const session = await getCurrentSession(request);
  if (!session) {
    return NextResponse.json({ authenticated: false, user: null }, { status: 401 });
  }

  return NextResponse.json(
    sanitizeJsonPayload({
      authenticated: true,
      user: session.user,
      expiresAt: session.expiresAt,
    })
  );
}
