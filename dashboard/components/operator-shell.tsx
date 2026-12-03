'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import {
  ArrowLeft,
  CalendarClock,
  CreditCard,
  LayoutDashboard,
  LifeBuoy,
  Map,
  Menu,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  Sparkles,
  Sun,
  X,
} from 'lucide-react'
import { BrandMark, Wordmark } from '@/components/brand'
import CommandPalette from '@/components/command-palette'
import { SUPPORT_EMAIL } from '@/lib/constants'
import { Badge } from '@/components/ui'
import { useTheme } from '@/lib/theme'
import { cn } from '@/lib/format'

const SIDEBAR_STORAGE_KEY = 'operator-sidebar-collapsed'

const NAV_GROUPS = [
  {
    label: 'Operator',
    items: [
      {
        name: 'Events & ladders',
        href: '/operator',
        icon: CalendarClock,
        hint: 'Publish maze and island events',
      },
      {
        name: 'Passes & grants',
        href: '/operator/passes',
        icon: CreditCard,
        hint: 'Grant and revoke Player Passes',
      },
    ],
  },
  {
    label: 'Player Pass',
    items: [
      { name: 'Overview', href: '/player', icon: Sparkles, hint: 'The individual product page' },
      { name: 'Maze', href: '/player/maze', icon: Moon, hint: 'Maze discount schedule' },
      { name: 'Islands', href: '/player/islands', icon: Map, hint: 'Progressive Islands events' },
      { name: 'Player Hub', href: '/player/hub', icon: LayoutDashboard, hint: 'Your pass and alerts' },
    ],
  },
]

/**
 * The operator console frame, matching the server dashboard: a side rail with the
 * operator tools and the player product beneath, a sticky breadcrumb bar, and the
 * same spacing as the server console's main column. Maze and island event screens
 * keep their own layout inside it.
 */
export default function OperatorShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname()
  const router = useRouter()
  const { resolved, setTheme } = useTheme()
  const [menuOpen, setMenuOpen] = useState(false)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [collapsed, setCollapsed] = useState(false)
  const [isDesktop, setIsDesktop] = useState(false)
  const asideRef = useRef<HTMLElement>(null)
  const closeButtonRef = useRef<HTMLButtonElement>(null)

  const activeItem =
    NAV_GROUPS.flatMap((group) => group.items).find((item) =>
      item.href === '/operator' ? pathname === '/operator' : pathname.startsWith(item.href),
    ) ?? NAV_GROUPS[0].items[0]

  useEffect(() => {
    setMenuOpen(false)
  }, [pathname])

  useEffect(() => {
    const query = window.matchMedia('(min-width: 1024px)')
    const update = () => setIsDesktop(query.matches)
    update()
    query.addEventListener('change', update)
    return () => query.removeEventListener('change', update)
  }, [])

  useEffect(() => {
    try {
      setCollapsed(window.localStorage.getItem(SIDEBAR_STORAGE_KEY) === '1')
    } catch {
      // Private mode can block localStorage; the expanded rail is a fine default.
    }
  }, [])

  const toggleCollapsed = useCallback(() => {
    setCollapsed((current) => {
      const next = !current
      try {
        window.localStorage.setItem(SIDEBAR_STORAGE_KEY, next ? '1' : '0')
      } catch {
        // Preference is a nicety, not a requirement.
      }
      return next
    })
  }, [])

  useEffect(() => {
    if (asideRef.current) asideRef.current.inert = !isDesktop && !menuOpen
  }, [isDesktop, menuOpen])

  useEffect(() => {
    if (!menuOpen) return
    const previous = document.activeElement as HTMLElement | null
    document.body.style.overflow = 'hidden'
    closeButtonRef.current?.focus()

    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMenuOpen(false)
        return
      }
      if (event.key !== 'Tab' || !asideRef.current) return
      const nodes = asideRef.current.querySelectorAll<HTMLElement>('a[href], button:not([disabled])')
      if (nodes.length === 0) return
      const list = Array.from(nodes)
      const first = list[0]
      const last = list[list.length - 1]
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }

    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('keydown', onKey)
      document.body.style.overflow = ''
      previous?.focus?.()
    }
  }, [menuOpen])

  // ⌘K / Ctrl-K opens the same search palette the server dashboard has.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setPaletteOpen((open) => !open)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const navLinks = NAV_GROUPS.flatMap((group) =>
    group.items.map((item) => ({ ...item, group: group.label })),
  )

  const paletteActions = [
    {
      name: 'Player Hub',
      hint: 'Your own pass, plans and pings',
      group: 'Account',
      href: '/player/hub',
      icon: LayoutDashboard,
    },
    {
      name: 'Team dashboard',
      hint: 'The server pass console',
      group: 'Account',
      href: '/dashboard',
      icon: LayoutDashboard,
    },
  ]

  const railWidth = collapsed ? 'lg:w-[64px]' : 'lg:w-[248px]'
  const contentPad = collapsed ? 'lg:pl-[64px]' : 'lg:pl-[248px]'

  return (
    <div className="min-h-screen bg-ink-950 text-slate-100">
      <div
        className={cn(
          'fixed inset-0 z-30 bg-black/75 transition-opacity lg:hidden',
          menuOpen ? 'opacity-100' : 'pointer-events-none opacity-0',
        )}
        onClick={() => setMenuOpen(false)}
        aria-hidden
      />

      <aside
        ref={asideRef}
        aria-label="Operator navigation"
        className={cn(
          // Frosted-glass chrome: translucent warm-black (dark) / white (light) with a
          // hairline edge, so the snow and ambient glow read behind the rail.
          'fixed inset-y-0 left-0 z-40 flex w-[268px] flex-col border-r border-white/[0.1] backdrop-blur-xl transition-[transform,width] duration-200 lg:translate-x-0',
          menuOpen && !isDesktop ? 'bg-ink-900/90 shadow-l' : 'bg-ink-900/70',
          railWidth,
          menuOpen ? 'translate-x-0' : '-translate-x-full',
        )}
      >
        <div
          className={cn(
            'flex items-center gap-2 px-3 pb-2 pt-3',
            collapsed && 'lg:flex-col lg:gap-1.5 lg:px-0',
          )}
        >
          <span className={cn(collapsed && 'lg:hidden')}>
            <Wordmark href="/operator" subtitle="Operator console" />
          </span>
          <span className={cn('hidden', collapsed && 'lg:block')}>
            <Link href="/operator" aria-label="Operator console" className="flex justify-center">
              <BrandMark />
            </Link>
          </span>
          <button
            type="button"
            ref={closeButtonRef}
            className="ml-auto rounded-sm p-1.5 text-slate-400 transition-colors hover:bg-white/[0.06] hover:text-slate-50 lg:hidden"
            onClick={() => setMenuOpen(false)}
            aria-label="Close navigation"
          >
            <X className="h-5 w-5" />
          </button>
          <button
            type="button"
            onClick={toggleCollapsed}
            className={cn(
              'ml-auto hidden rounded-sm p-1.5 text-slate-500 transition-colors hover:bg-white/[0.06] hover:text-slate-100 lg:block',
              collapsed && 'lg:ml-0',
            )}
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            aria-expanded={!collapsed}
            title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          >
            {collapsed ? (
              <PanelLeftOpen className="h-4 w-4" />
            ) : (
              <PanelLeftClose className="h-4 w-4" />
            )}
          </button>
        </div>

        <div className="px-2.5">
          {/* The way back to the individual product, where the server console has
              its server switcher. */}
          <Link
            href="/player"
            className={cn(
              'group well flex items-center gap-2.5 rounded-sm px-2 py-2 transition-colors hover:border-white/[0.16]',
              collapsed && 'lg:mt-1.5 lg:justify-center lg:border-transparent lg:px-0',
            )}
            title="Back to the Player Pass"
          >
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[2px] border border-white/[0.08]">
              <Sparkles className="h-3.5 w-3.5 text-slate-500" aria-hidden />
            </span>
            <span className={cn('min-w-0 flex-1', collapsed && 'lg:hidden')}>
              <span className="block truncate text-[12.5px] font-medium leading-4 text-slate-100">
                Player Pass
              </span>
              <span className="block truncate text-[10.5px] leading-3 text-slate-500">
                Back to the individual product
              </span>
            </span>
            <ArrowLeft
              className={cn(
                'h-3.5 w-3.5 shrink-0 text-slate-600 transition-colors group-hover:text-slate-400',
                collapsed && 'lg:hidden',
              )}
              aria-hidden
            />
          </Link>
        </div>

        <nav className="mt-3 flex-1 space-y-3.5 overflow-y-auto px-2.5 pb-3">
          {NAV_GROUPS.map((group) => (
            <div key={group.label}>
              <p
                className={cn(
                  'mono-label mb-1 px-2 text-[10.5px] uppercase tracking-[0.08em] text-slate-600',
                  collapsed &&
                    'lg:mb-1.5 lg:h-px lg:overflow-hidden lg:bg-white/[0.07] lg:text-transparent',
                )}
                aria-hidden={collapsed && isDesktop ? true : undefined}
              >
                {group.label}
              </p>
              <div className="space-y-px">
                {group.items.map((item) => {
                  const Icon = item.icon
                  const active =
                    item.href === '/operator'
                      ? pathname === '/operator'
                      : pathname.startsWith(item.href)
                  return (
                    <Link
                      key={item.href}
                      href={item.href}
                      title={item.hint}
                      aria-current={active ? 'page' : undefined}
                      className={cn(
                        'group relative flex items-center gap-2.5 rounded-sm border border-transparent px-2 py-1.5 text-[12.5px] font-medium transition-colors',
                        collapsed && 'lg:justify-center lg:px-0',
                        active
                          ? 'border-white/[0.07] bg-[var(--bg-elevated)] text-slate-50 shadow-s'
                          : 'text-slate-400 hover:bg-[var(--bg-elevated)] hover:text-slate-200',
                      )}
                    >
                      {active ? (
                        <span className="absolute left-0 top-1/2 h-3.5 w-[2px] -translate-y-1/2 bg-accent-500" />
                      ) : null}
                      <Icon
                        className={cn(
                          'h-3.5 w-3.5 shrink-0',
                          active ? 'text-accent-400' : 'text-slate-500',
                        )}
                        aria-hidden
                      />
                      <span className={cn('truncate', collapsed && 'lg:hidden')}>{item.name}</span>
                    </Link>
                  )
                })}
              </div>
            </div>
          ))}
        </nav>

        <div className="border-t border-white/[0.07] p-2.5">
          <button
            type="button"
            onClick={() => setTheme(resolved === 'dark' ? 'light' : 'dark')}
            className={cn(
              'flex w-full items-center gap-2.5 rounded-sm px-2 py-1.5 text-[12px] text-slate-400 transition-colors hover:bg-white/[0.03] hover:text-slate-100',
              collapsed && 'lg:justify-center lg:px-0',
            )}
            title={resolved === 'dark' ? 'Switch to paper theme' : 'Switch to board theme'}
          >
            {resolved === 'dark' ? (
              <Sun className="h-3.5 w-3.5 shrink-0 text-slate-500" aria-hidden />
            ) : (
              <Moon className="h-3.5 w-3.5 shrink-0 text-slate-500" aria-hidden />
            )}
            <span className={cn(collapsed && 'lg:hidden')}>
              {resolved === 'dark' ? 'Paper theme' : 'Board theme'}
            </span>
          </button>
          <a
            href={`mailto:${SUPPORT_EMAIL}`}
            className={cn(
              'flex items-center gap-2.5 rounded-sm px-2 py-1.5 text-[12px] text-slate-400 transition-colors hover:bg-white/[0.03] hover:text-slate-100',
              collapsed && 'lg:justify-center lg:px-0',
            )}
            title="Email support"
          >
            <LifeBuoy className="h-3.5 w-3.5 shrink-0 text-slate-500" aria-hidden />
            <span className={cn(collapsed && 'lg:hidden')}>Support</span>
          </a>
          <Link
            href="/dashboard"
            className={cn(
              'flex items-center gap-2.5 rounded-sm px-2 py-1.5 text-[12px] text-slate-400 transition-colors hover:bg-white/[0.03] hover:text-slate-100',
              collapsed && 'lg:justify-center lg:px-0',
            )}
            title="Open the server dashboard"
          >
            <LayoutDashboard className="h-3.5 w-3.5 shrink-0 text-slate-500" aria-hidden />
            <span className={cn(collapsed && 'lg:hidden')}>Server dashboard</span>
          </Link>
          <Link
            href="/player"
            className={cn(
              'flex items-center gap-2.5 rounded-sm px-2 py-1.5 text-[12px] text-slate-400 transition-colors hover:bg-white/[0.03] hover:text-slate-100',
              collapsed && 'lg:justify-center lg:px-0',
            )}
            title="Back to the Player Pass"
          >
            <ArrowLeft className="h-3.5 w-3.5 shrink-0 text-slate-500" aria-hidden />
            <span className={cn(collapsed && 'lg:hidden')}>Back to Player Pass</span>
          </Link>
        </div>
      </aside>

      <div className={cn('transition-[padding] duration-200', contentPad)}>
        <header className="sticky top-0 z-20 hidden border-b border-white/[0.1] bg-ink-900/70 backdrop-blur-xl lg:block">
          <div className="mx-auto flex h-12 max-w-[1400px] items-center justify-between gap-4 px-6 lg:px-8">
            <div className="flex min-w-0 items-baseline gap-2">
              <span className="data-mono truncate text-[11px] text-slate-500">Operator</span>
              <span className="text-slate-700" aria-hidden>
                /
              </span>
              <span className="truncate text-[12.5px] font-medium text-slate-100">
                {activeItem.name}
              </span>
            </div>
            <div className="flex items-center gap-4">
              <Badge tone="amber" dot>
                Operator
              </Badge>
              <button
                type="button"
                onClick={() => setPaletteOpen(true)}
                className="btn-elevated btn-press inline-flex items-center gap-1.5 rounded-sm border px-2 py-1 text-[11.5px] text-slate-500 transition-colors hover:text-slate-200"
                aria-label="Search pages and actions"
              >
                <Search className="h-3.5 w-3.5" aria-hidden />
                Search
                <span className="data-mono ml-1 text-[10px] text-slate-600">⌘K</span>
              </button>
              <a
                href={`mailto:${SUPPORT_EMAIL}`}
                className="inline-flex items-center gap-1.5 text-[12px] text-slate-500 transition-colors hover:text-slate-200"
              >
                <LifeBuoy className="h-3.5 w-3.5" aria-hidden />
                Support
              </a>
              <Link
                href="/player"
                className="inline-flex items-center gap-1.5 text-[12px] text-slate-500 transition-colors hover:text-slate-200"
              >
                <Sparkles className="h-3.5 w-3.5" aria-hidden />
                Player Pass
              </Link>
            </div>
          </div>
        </header>

        <header className="sticky top-0 z-20 flex h-12 items-center gap-3 border-b border-white/[0.1] bg-ink-900/70 px-4 backdrop-blur-xl lg:hidden">
          <button
            type="button"
            onClick={() => setMenuOpen(true)}
            className="rounded-sm p-2 text-slate-300 transition-colors hover:bg-white/[0.06]"
            aria-label="Open navigation"
          >
            <Menu className="h-5 w-5" />
          </button>
          <div className="min-w-0 flex-1">
            <p className="truncate text-[12.5px] font-medium leading-4 text-slate-100">Operator</p>
            <p className="truncate text-[10.5px] leading-3 text-slate-500">{activeItem.name}</p>
          </div>
          <button
            type="button"
            onClick={() => setPaletteOpen(true)}
            className="rounded-sm p-2 text-slate-400 transition-colors hover:bg-white/[0.06] hover:text-slate-100"
            aria-label="Search pages and actions"
          >
            <Search className="h-4 w-4" />
          </button>
          <Link
            href="/player"
            className="inline-flex items-center gap-1.5 text-[11.5px] text-slate-500 transition-colors hover:text-slate-200"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden />
            Player Pass
          </Link>
        </header>

        <main id="main" className="mx-auto max-w-[1400px] px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
          <div className="rise-in">{children}</div>
        </main>
      </div>

      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        links={navLinks}
        actions={paletteActions}
        onNavigate={(href) => {
          setPaletteOpen(false)
          router.push(href)
        }}
      />
    </div>
  )
}
