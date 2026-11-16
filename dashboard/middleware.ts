import { createServerClient } from '@supabase/ssr'
import { NextResponse, type NextRequest } from 'next/server'
import { STAFF_COOKIE } from '@/lib/staff'

export async function middleware(request: NextRequest) {
  let response = NextResponse.next({ request })

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll()
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value))
          response = NextResponse.next({ request })
          cookiesToSet.forEach(({ name, value, options }) =>
            response.cookies.set(name, value, options),
          )
        },
      },
    },
  )

  const {
    data: { user },
  } = await supabase.auth.getUser()

  if (!user) {
    const url = request.nextUrl.clone()
    url.pathname = '/'
    url.search = ''
    const redirect = NextResponse.redirect(url)
    // Signed out: drop the no-privilege staff hint so a shared browser starts clean.
    redirect.cookies.set(STAFF_COOKIE, '', { path: '/', maxAge: 0 })
    return redirect
  }

  return response
}

export const config = {
  // /player/hub stays public so its signed-out sign-in card can render.
  matcher: [
    '/dashboard',
    '/dashboard/:path*',
    '/choose',
    '/choose/:path*',
    '/player/admin',
    '/player/admin/:path*',
  ],
}
