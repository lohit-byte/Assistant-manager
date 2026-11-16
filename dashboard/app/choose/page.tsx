import { redirect } from 'next/navigation'
import Link from 'next/link'
import { cookies } from 'next/headers'
import { ArrowRight, Moon, Server } from 'lucide-react'
import { Wordmark } from '@/components/brand'
import { createClient } from '@/lib/supabase/server'
import { STAFF_COOKIE, checkServerStaff } from '@/lib/staff'

export const dynamic = 'force-dynamic'

/**
 * The two-door chooser shown after the Server login. Staff-only: the callback
 * routes everyone else straight to the Player Hub. Both doors are plain links so
 * the page keeps working without JavaScript.
 */
export default async function ChoosePage() {
  const supabase = createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()

  if (!user) redirect('/')

  // A completed non-staff check is definitive. When the check cannot run (the
  // session refresh drops provider_token) fall back to the short-lived cookie
  // that the last successful callback staff check set.
  const staffCheck = await checkServerStaff(supabase)
  if (staffCheck === 'player') redirect('/player/hub')
  const rememberedStaff = cookies().get(STAFF_COOKIE)?.value === '1'
  if (staffCheck !== 'staff' && !rememberedStaff) redirect('/player/hub')

  return (
    <div className="relative min-h-screen bg-ink-950 text-slate-100">
      <div className="bg-blueprint pointer-events-none absolute inset-x-0 top-0 h-72 opacity-60" aria-hidden />
      <div className="relative mx-auto max-w-4xl px-4 py-10 sm:px-6 lg:py-14">
        <div className="mb-8 flex items-center justify-between border-b border-white/[0.09] pb-4">
          <Wordmark />
        </div>

        <main id="main">
          <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-indigo-300">
            Both doors, one account
          </p>
          <h1 className="mt-2 text-3xl font-bold tracking-tight text-white">
            Where do you want to go?
          </h1>
          <p className="mt-2 max-w-xl text-[13.5px] leading-6 text-slate-400">
            Your Discord account has a server role and a player side. Pick one; you can come back
            here any time.
          </p>

          <div className="mt-8 grid gap-4 sm:grid-cols-2">
            <Link
              href="/dashboard"
              className="surface group flex flex-col justify-between p-6 transition-colors hover:border-white/[0.18] focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400/70 focus-visible:ring-offset-2 focus-visible:ring-offset-ink-950"
            >
              <div>
                <span className="inline-flex h-10 w-10 items-center justify-center rounded-sm border border-white/[0.12] bg-white/[0.03]">
                  <Server className="h-5 w-5 text-slate-300" />
                </span>
                <h2 className="mt-4 text-xl font-bold tracking-tight text-white">
                  Server dashboard
                </h2>
                <p className="mt-2 text-[13px] leading-5 text-slate-400">
                  Run your alliance&apos;s war board: teams, attendance, war calls, schedules and
                  the server plan.
                </p>
              </div>
              <span className="mt-6 inline-flex items-center gap-1 text-[13px] font-semibold text-indigo-300 group-hover:text-indigo-200">
                Open dashboard <ArrowRight className="h-4 w-4" />
              </span>
            </Link>

            <Link
              href="/player/hub"
              className="surface group flex flex-col justify-between p-6 transition-colors hover:border-white/[0.18] focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400/70 focus-visible:ring-offset-2 focus-visible:ring-offset-ink-950"
            >
              <div>
                <span className="inline-flex h-10 w-10 items-center justify-center rounded-sm border border-white/[0.12] bg-white/[0.03]">
                  <Moon className="h-5 w-5 text-indigo-300" />
                </span>
                <h2 className="mt-4 text-xl font-bold tracking-tight text-white">Player Hub</h2>
                <p className="mt-2 text-[13px] leading-5 text-slate-400">
                  Get maze discount DMs and Progressive Islands skip-time pings. Your first 7 days
                  are free.
                </p>
              </div>
              <span className="mt-6 inline-flex items-center gap-1 text-[13px] font-semibold text-indigo-300 group-hover:text-indigo-200">
                Open Player Hub <ArrowRight className="h-4 w-4" />
              </span>
            </Link>
          </div>

          <p className="mt-6 text-[11.5px] text-slate-500">
            Not in the right account? Sign out from the dashboard or the Player Hub and use the
            other door.
          </p>
        </main>
      </div>
    </div>
  )
}
