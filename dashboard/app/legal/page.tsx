import Link from 'next/link'
import type { Metadata } from 'next'
import { ArrowLeft, Mail } from 'lucide-react'
import { SUPPORT_EMAIL } from '@/lib/constants'

export const metadata: Metadata = {
  title: 'Legal and policies',
  description:
    'Terms, refund and cancellation rules, and the privacy policy for Legends Assistant.',
}

const sections = [
  {
    id: 'terms',
    tag: '01 / Terms',
    title: 'Terms of Service',
    body: [
      'By inviting the Legends Assistant bot to your Discord server or using this dashboard, you agree to these terms.',
      '1. Non-affiliation: this is a third-party community tool. We are not affiliated, associated, authorized, endorsed by, or in any way officially connected with Socialpoint or Monster Legends.',
      '2. Acceptable use: you may not use this bot to spam, abuse Discord APIs, or attempt to exploit the dashboard. We reserve the right to blacklist any user or server that violates these terms without prior notice.',
      '3. Service availability: while we aim for high uptime, the bot and dashboard are provided "as is". We are not liable for missed war timers, maze deadlines, or game consequences resulting from downtime.',
    ],
  },
  {
    id: 'refund',
    tag: '02 / Refunds',
    title: 'Refund and Cancellation Policy',
    body: [
      '1. Trial: the 14-day free trial lets you use the plan\'s paid features before paying and needs no card.',
      '2. Renewals and cancellations: USD plans are subscriptions through Paddle and renew automatically until you cancel; cancelling keeps your paid features until the end of the current billing period and stops future charges. INR plans are one-time payments through Cashfree and do not auto-renew; you can buy again when the term ends.',
      '3. Refunds: paid terms are non-refundable once activated, except where required by law or the payment provider\'s rules. If a charge looks wrong, email support before opening a dispute.',
      '4. Reversals: a refund or chargeback reverses the paid access for that order and may revoke Player Pass time and coupons funded by it.',
    ],
  },
  {
    id: 'privacy',
    tag: '03 / Privacy',
    title: 'Privacy Policy',
    body: [
      '1. What we store: Discord server, channel, role and member IDs; server names and icons; owner and staff IDs; display names or usernames when they are used to create aliases; and the aliases, attack reports, absences, warnings, team/race/maze settings, ping choices, island plans and approval records you create in the bot or dashboard. Race logging also keeps a short excerpt of the command (up to 200 characters) and the bot reply (up to 400 characters), plus message and channel IDs attached to reports and alerts. We also store trial, plan, coupon and payment records (provider order IDs, external customer IDs, amount, currency, status and timestamps; coupon buyer ID, code hash, uses, attempts, audit and debt entries).',
      '2. Messages and member data: the bot requests Discord\'s message-content and server-member access so it can read commands and reports, check roles and mirror member lists. It does not keep a general archive of server messages; we store the data those commands and reports create. The dashboard uses Discord identify and guilds scopes only; Discord sign-in also gives us your Discord identity and server list, and Supabase Auth keeps the session that keeps you signed in.',
      '3. Payments: USD checkout is handled by Paddle and INR checkout by Cashfree. We do not store card, bank or UPI details on our servers; we keep provider order and customer IDs, amount, currency, status and timestamps.',
      '4. Where it lives: the database and sign-in run on Supabase; the dashboard is hosted on Forkrail and the bot on Wispbyte. Discord, Paddle and Cashfree process the data needed for login, bot actions and payments. We do not sell your data.',
      '5. Retention and choices: when the bot is removed from a server, its member rows are removed and the server data is deleted, except that a currently paid server\'s row and history may be kept so access can be restored if the bot is re-added. Payment and coupon records are kept while needed for billing and refunds. Sign-in uses Supabase session cookies; theme and sidebar preferences stay in your browser. Email us to ask for access, correction or deletion; we may need to keep billing records.',
    ],
  },
]

/** Shared type classes so the policy text matches the app and the landing page. */
const bodyText = 'text-[13.5px] leading-6 text-slate-400 sm:text-[14px]'
const sectionRule = 'border-t border-white/[0.14]'

export default function LegalPage() {
  return (
    <main id="main" className="min-h-screen bg-ink-950 text-slate-200">
      <div className="frame max-w-3xl py-16 lg:py-24">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.09] pb-4">
          <Link
            href="/"
            className="inline-flex items-center gap-2 py-1.5 text-[12.5px] text-slate-400 transition-colors hover:text-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/70"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden />
            Back to the board
          </Link>
          <a
            href={`mailto:${SUPPORT_EMAIL}`}
            className="inline-flex items-center gap-1.5 py-1.5 text-[12.5px] text-slate-400 transition-colors hover:text-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/70"
          >
            <Mail className="h-3.5 w-3.5" aria-hidden />
            {SUPPORT_EMAIL}
          </a>
        </div>

        <header className="mt-8 border-b border-white/[0.14] pb-8">
          <p className="mono-label text-slate-500">Legal / December 2026</p>
          <h1 className="display display-tight mt-3 text-[clamp(2.1rem,5vw,3.4rem)] text-slate-50">
            Legal and policies
          </h1>
          <p className={`mt-4 max-w-[56ch] ${bodyText}`}>
            Questions about these policies can go to{' '}
            <a
              href={`mailto:${SUPPORT_EMAIL}`}
              className="inline-block py-1 text-slate-200 underline decoration-white/25 underline-offset-4 hover:text-slate-50"
            >
              {SUPPORT_EMAIL}
            </a>
            .
          </p>
        </header>

        <nav aria-label="On this page" className="mt-8 border-b border-white/[0.09] pb-5">
          <p className="mono-label text-slate-600">On this page</p>
          <ul className="mt-2 flex flex-wrap gap-x-5 gap-y-1.5">
            {sections.map((section) => (
              <li key={section.id}>
                <a
                  href={`#${section.id}`}
                  className="inline-block py-1 text-[12.5px] text-slate-300 underline-offset-4 transition-colors hover:text-slate-50 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/70"
                >
                  {section.title}
                </a>
              </li>
            ))}
          </ul>
        </nav>

        <div className="mt-10 space-y-10">
          {sections.map((section) => (
            <section key={section.id} id={section.id} className="scroll-mt-10">
              <div className={`flex items-baseline justify-between gap-4 ${sectionRule} pt-4`}>
                <h2 className="display display-tight text-[clamp(1.5rem,3vw,2rem)] text-slate-50">
                  {section.title}
                </h2>
                <span className="mono-label shrink-0 text-slate-600">{section.tag}</span>
              </div>
              <div className={`mt-4 max-w-[68ch] space-y-3 ${bodyText}`}>
                {section.body.map((paragraph) => (
                  <p key={paragraph}>{paragraph}</p>
                ))}
              </div>
            </section>
          ))}
        </div>

        <section className={`mt-12 ${sectionRule} pt-6`} aria-labelledby="legal-next">
          <p className="mono-label text-slate-600">Where to go next</p>
          <h2 id="legal-next" className="display display-tight mt-1.5 text-[clamp(1.5rem,3vw,2rem)] text-slate-50">
            Back to the board
          </h2>
          <p className="mt-2 max-w-[52ch] text-[12.5px] leading-5 text-slate-500">
            Open the dashboard for a server you manage, or start the 14-day trial on either door.
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            <Link
              href="/dashboard"
              className="inline-flex items-center justify-center rounded-sm border border-white/[0.16] px-3.5 py-2 text-[13px] font-medium text-slate-200 transition-colors hover:border-white/[0.28] hover:text-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/70"
            >
              Open the dashboard
            </Link>
            <Link
              href="/"
              className="inline-flex items-center justify-center rounded-sm border border-white/[0.16] px-3.5 py-2 text-[13px] font-medium text-slate-200 transition-colors hover:border-white/[0.28] hover:text-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/70"
            >
              Back to the board
            </Link>
            <a
              href={`mailto:${SUPPORT_EMAIL}?subject=Legal%20question`}
              className="inline-flex items-center justify-center gap-2 rounded-sm border border-white/[0.16] px-3.5 py-2 text-[13px] font-medium text-slate-200 transition-colors hover:border-white/[0.28] hover:text-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/70"
            >
              <Mail className="h-3.5 w-3.5" aria-hidden />
              Email support
            </a>
          </div>
        </section>
      </div>
    </main>
  )
}
