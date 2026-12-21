import { NextRequest, NextResponse } from 'next/server';

const SESSION_COOKIE_NAME = 'supplymax_session';

/**
 * Next.js 16 proxy layer (first line of defense for protected page routes).
 * NOTE: Full session verification, expiration, revocation and RBAC checks
 * ALWAYS happen in server-side API route handlers and layouts via @/lib/auth.
 */
export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const sessionCookie = request.cookies.get(SESSION_COOKIE_NAME)?.value;

  const hasStructuralToken =
    typeof sessionCookie === 'string' && sessionCookie.split('.').length === 3;

  if (!hasStructuralToken) {
    const loginUrl = new URL('/login', request.url);
    loginUrl.searchParams.set('next', pathname);
    return NextResponse.redirect(loginUrl);
  }

  return NextResponse.next();
}

export const config = {
  matcher: ['/admin/:path*', '/dashboard/:path*', '/profile/:path*'],
};
