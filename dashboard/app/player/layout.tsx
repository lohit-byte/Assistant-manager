import PlayerNav from '@/components/player/player-nav'

/**
 * The individual product lives on the same board, without the console chrome: no grid, no
 * glow, no page chrome around the mast. The paper sheets inside the page carry the identity.
 */
export default function PlayerLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-ink-950 text-slate-100">
      <PlayerNav />
      <main className="mx-auto w-full max-w-6xl px-4 pb-20 pt-10 sm:px-6 lg:pb-28 lg:pt-14">
        {children}
      </main>
      <footer className="border-t border-white/[0.1]">
        <div className="mx-auto flex w-full max-w-6xl flex-wrap items-baseline justify-between gap-3 px-4 py-6 sm:px-6">
          <p className="text-[11.5px] leading-4 text-slate-500">
            Maze discounts and Progressive Islands alerts, delivered by DM.
          </p>
          <div className="flex items-center gap-4 text-[11.5px] text-slate-500">
            <a href="/legal" className="inline-block py-2 hover:text-slate-200">
              Terms and privacy
            </a>
            <a href="/dashboard" className="inline-block py-2 hover:text-slate-200">
              Team dashboard
            </a>
          </div>
        </div>
      </footer>
    </div>
  )
}
