/** @type {import('next').NextConfig} */
// The browser holds the Supabase session and the Discord provider token, so a
// script injection is the highest-impact remaining bug class. The directives
// below cannot break a working page, so they are enforced now; the full policy
// ships report-only until production shows no legitimate origin is missing.
// shortcut: CSP report-only, enforce once the console reports are empty.
const enforcedCsp = ["object-src 'none'", "base-uri 'self'", "frame-ancestors 'none'"].join('; ')

const reportOnlyCsp = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' https://cdn.paddle.com https://sandbox-cdn.paddle.com https://sdk.cashfree.com",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https://*.supabase.co https://cdn.discordapp.com https://*.paddle.com https://*.cashfree.com",
  "font-src 'self' data:",
  "connect-src 'self' https://*.supabase.co wss://*.supabase.co https://api.paddle.com https://sandbox-api.paddle.com https://*.paddle.com https://*.cashfree.com https://discord.com https://discordapp.com",
  "frame-src https://*.paddle.com https://*.cashfree.com",
  "form-action 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "frame-ancestors 'none'",
].join('; ')

const securityHeaders = [
  // The dashboard is never meant to be framed (clickjacking).
  { key: 'X-Frame-Options', value: 'DENY' },
  // Never let a browser re-interpret a JSON/TS response as HTML or a script.
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  // Don't leak dashboard paths (which contain Discord guild ids) cross-origin.
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  // Supabase, Forkrail and Discord all speak HTTPS; pin it for two years.
  { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains; preload' },
  // No page needs camera, microphone, geolocation or payment handlers.
  {
    key: 'Permissions-Policy',
    value: 'camera=(), microphone=(), geolocation=(), payment=()',
  },
  { key: 'Content-Security-Policy', value: enforcedCsp },
  { key: 'Content-Security-Policy-Report-Only', value: reportOnlyCsp },
]

const nextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // Keep file tracing and Turbopack rooted at dashboard/ even when the repo is
  // nested under a home directory with its own lockfile.
  turbopack: { root: process.cwd() },
  outputFileTracingRoot: process.cwd(),
  async headers() {
    return [
      {
        // Defense in depth for every route, including the API handlers and the
        // public player pages.
        source: '/(.*)',
        headers: securityHeaders,
      },
    ]
  },
}

export default nextConfig
