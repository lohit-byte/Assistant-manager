import { NextResponse } from 'next/server'
import { createServerClient } from '@supabase/ssr'
import { cookies } from 'next/headers'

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

  const cookieStore = await cookies()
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
            // The proxy will refresh the session cookie.
          }
        },
      },
    },
  )

  const { error } = await supabase.auth.exchangeCodeForSession(code)
  if (error) {
    return NextResponse.redirect(`${origin}/auth/auth-code-error`)
  }

  // The Player door goes straight to the Player Hub. The Server door (and any
  // other entry) goes to the chooser, which reads the Discord roles in the
  // browser and decides between the dashboard and the Player Hub — the OAuth
  // provider token is not reliably available inside this server callback.
  // The Player door and the public pricing page are explicit destinations; every other
  // sign-in goes through the chooser so staff and players land in the right place.
  const destination =
    next?.startsWith('/player') || next?.startsWith('/pricing') ? next : '/choose'
  return NextResponse.redirect(`${origin}${destination}`)
}
