import PlayerNav from '@/components/player/player-nav'
import ConsoleLink from '@/components/player/console-link'
import { ToastProvider } from '@/lib/toast'

/**
 * The individual product frame: the player app bar on the board ground, one content column,
 * and a quiet footer. No console chrome, no grid, no glow; the paper sheets inside a page
 * carry the identity.
 */
export default function PlayerLayout({ children }: { children: React.ReactNode }) {
  return (
    <ToastProvider>
      <div className="min-h-screen bg-ink-950 text-slate-100">
        <PlayerNav />
        <main
          id="main"
          className="mx-auto w-full max-w-6xl px-4 pb-20 pt-8 sm:px-6 lg:pb-28 lg:pt-10"
        >
          {children}
        </main>
        <footer className="border-t border-white/[0.1]">
          <div className="mx-auto flex w-full max-w-6xl flex-wrap items-baseline justify-between gap-3 px-4 py-6 sm:px-6">
            <p className="text-[11.5px] leading-4 text-slate-500">
              Maze discounts and Progressive Islands alerts, delivered by DM.
            </p>
            <div className="flex items-center gap-4 text-[11.5px] text-slate-500">
              <a href="/help" className="inline-block py-2 hover:text-slate-200">
                Help and guides
              </a>
              <a href="/legal" className="inline-block py-2 hover:text-slate-200">
                Terms and privacy
              </a>
              <ConsoleLink className="inline-block py-2 hover:text-slate-200">
                Team dashboard
              </ConsoleLink>
            </div>
          </div>
        </footer>
      </div>
    </ToastProvider>
  )
}
