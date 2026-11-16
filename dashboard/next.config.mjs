/** @type {import('next').NextConfig} */
const securityHeaders = [
  // The dashboard is never meant to be framed (clickjacking).
  { key: 'X-Frame-Options', value: 'DENY' },
  // Never let a browser re-interpret a JSON/TS response as HTML or a script.
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  // Don't leak dashboard paths (which contain Discord guild ids) cross-origin.
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  // Supabase, Vercel and Discord all speak HTTPS; pin it for two years.
  { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains; preload' },
  // No page needs camera, microphone, geolocation or payment handlers.
  {
    key: 'Permissions-Policy',
    value: 'camera=(), microphone=(), geolocation=(), payment=()',
  },
]

const nextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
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
