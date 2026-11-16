import PlayerNav from '@/components/player/player-nav'

export default function PlayerLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="relative min-h-screen bg-ink-950 text-slate-100">
      <div
        className="bg-blueprint pointer-events-none absolute inset-x-0 top-0 h-72 opacity-60"
        aria-hidden
      />
      <div className="pointer-events-none absolute inset-x-0 top-0 h-72 bg-gradient-to-b from-indigo-500/[0.07] to-transparent" />
      <div className="relative">
        <PlayerNav />
        <main className="mx-auto max-w-6xl px-4 py-10 sm:px-6 lg:py-14">{children}</main>
      </div>
    </div>
  )
}
