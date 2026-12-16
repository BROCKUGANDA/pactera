import { NextResponse, type NextRequest } from "next/server";

// Auth guard for authenticated app surfaces: no session cookie → sign-in
// with a `next` return path. Cookie presence only (no DB hit at the edge);
// the API still validates the session server-side on every call.
const COOKIE_NAMES = ["__Host-pacterra_session", "pacterra_session"];

export function middleware(req: NextRequest) {
  const hasSession = COOKIE_NAMES.some((name) => req.cookies.get(name)?.value);
  if (hasSession) return NextResponse.next();
  const url = req.nextUrl.clone();
  url.pathname = "/signin";
  url.searchParams.set("next", req.nextUrl.pathname + req.nextUrl.search);
  return NextResponse.redirect(url);
}

export const config = {
  matcher: [
    "/command/:path*",
    "/commerce/:path*",
    "/agreements/:path*",
    "/proof/:path*",
    "/settlement/:path*",
    "/agents/:path*",
    "/treasury/:path*",
    "/intelligence/:path*",
    "/network/:path*",
    "/organization/:path*",
    "/disputes/:path*",
    "/admin",
    "/admin/:path*",
  ],
};
