import { NextRequest, NextResponse } from "next/server";

const authPath = /^\/(?:login|register|verify-email|forgot-password|reset-password|auth\/telegram|link|attach-email(?:\/.*)?)\/?$/;

export function middleware(request: NextRequest) {
  const auth = authPath.test(request.nextUrl.pathname);
  const nonce = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))));
  const csp = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}'${process.env.NODE_ENV === "development" ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    "connect-src 'self'",
    "manifest-src 'self'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "object-src 'none'",
  ].join("; ");

  const requestHeaders = new Headers(request.headers);
  // Next.js reads the nonce from the incoming CSP when rendering framework scripts.
  requestHeaders.set("Content-Security-Policy", csp);
  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set("Content-Security-Policy", csp);
  // HTML with a request-scoped nonce must never be reused by an intermediary.
  response.headers.set("Cache-Control", "private, no-store");
  if (auth) response.headers.set("Referrer-Policy", "no-referrer");
  return response;
}

export const config = {
  matcher: ["/((?!api(?:/|$)|_next(?:/|$)|icon\\.svg$|favicon\\.ico$|robots\\.txt$|manifest\\.webmanifest$|opengraph-image(?:/|$|\\.)).*)"],
};
