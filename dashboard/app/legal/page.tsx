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
      'By inviting the "Assistant Manager for Monster Legends" bot to your Discord server or using this dashboard, you agree to these terms.',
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
      'All sales are final and non-refundable.',
      'We offer a 14-day free trial so you can test every premium feature before paying. By subscribing to a premium plan, you acknowledge that you have tested the service and agree to this no-refund policy.',
      '1. No refunds: we do not provide refunds or credits for partial subscription periods, unused time, accidental purchases, or if you forget to cancel.',
      '2. Cancellations: you may cancel at any time. If you cancel, you keep premium features until the end of the current billing cycle and will not be charged again.',
      '3. Disputes: if you open a chargeback or payment dispute, the server is permanently blacklisted from using the bot.',
    ],
  },
  {
    id: 'privacy',
    tag: '03 / Privacy',
    title: 'Privacy Policy',
    body: [
      '1. Data we collect: we store your Discord server ID, Discord user IDs for attack and alias tracking, and the data you enter (war timers, attack counts, maze schedules).',
      '2. Payments: INR checkout is handled by Cashfree and USD checkout by Paddle. We do not store card, bank or UPI details on our servers.',
      '3. Data sharing: we do not sell your data. It is stored in our Supabase database.',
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
          <p className="mono-label text-slate-500">Legal / November 2026</p>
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
