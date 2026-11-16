import { NextResponse } from 'next/server'
import { createServerClient } from '@supabase/ssr'
import { cookies } from 'next/headers'
import { STAFF_COOKIE, STAFF_COOKIE_MAX_AGE, checkServerStaff } from '@/lib/staff'

/** Local paths only: `//host` would be a protocol-relative redirect off-site. */
function safeNextPath(value: string | null): string | null {
  if (!value || !value.startsWith('/') || value.startsWith('//')) return null
  return value
}

export async function GET(request: Request) {
  const { searchParams, origin } = new URL(request.url)
  const code = searchParams.get('code')
  const next = safeNextPath(searchParams.get('next'))

  if (!code) {
    return NextResponse.redirect(`${origin}/auth/auth-code-error`)
  }

  const cookieStore = cookies()
  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return cookieStore.getAll()
        },
        setAll(cookiesToSet) {
          try {
            cookiesToSet.forEach(({ name, value, options }) => {
              cookieStore.set(name, value, options)
            })
          } catch {
            // The middleware will refresh the session cookie.
          }
        },
      },
    },
  )

  const { data, error } = await supabase.auth.exchangeCodeForSession(code)
  if (error) {
    return NextResponse.redirect(`${origin}/auth/auth-code-error`)
  }

  // The Player door says where it is going; honour it without another lookup.
  if (next?.startsWith('/player')) {
    return NextResponse.redirect(`${origin}${next}`)
  }

  // The Server door (or no explicit intent) asks the role check: staff pick their
  // door at /choose, everyone else lands straight in the Player Hub.
  const staffCheck = await checkServerStaff(supabase, data.session)
  if (staffCheck === 'staff') {
    const response = NextResponse.redirect(`${origin}/choose`)
    // No privilege lives in this cookie (both doors are protected); it only lets
    // /choose recognise staff after a refresh drops provider_token.
    response.cookies.set(STAFF_COOKIE, '1', {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      path: '/',
      maxAge: STAFF_COOKIE_MAX_AGE,
    })
    return response
  }

  const response = NextResponse.redirect(`${origin}/player/hub`)
  // A completed non-staff check invalidates the old cookie; an unknown check
  // (no token / Discord failure) leaves it for /choose to retry with.
  if (staffCheck === 'player') {
    response.cookies.set(STAFF_COOKIE, '', { path: '/', maxAge: 0 })
  }
  return response
}
