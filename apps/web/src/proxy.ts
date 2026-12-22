import { NextResponse, type NextRequest } from 'next/server';
import { contentSecurityPolicy, STATIC_HEADERS } from './security/headers';

// Adds the security headers and a per-request script nonce. It makes no authorization decision: the API does, on
// every request.
export function proxy(request: NextRequest): NextResponse {
  const nonce = btoa(crypto.randomUUID());
  const policy = contentSecurityPolicy(nonce, process.env.NODE_ENV === 'development');

  const forwarded = new Headers(request.headers);
  // Next reads the nonce for its own scripts from this request header.
  forwarded.set('Content-Security-Policy', policy);

  const response = NextResponse.next({ request: { headers: forwarded } });
  response.headers.set('Content-Security-Policy', policy);
  for (const [name, value] of STATIC_HEADERS) response.headers.set(name, value);
  return response;
}

export const config = {
  matcher: ['/((?!v1/|_next/static|_next/image|favicon.ico).*)'],
};
