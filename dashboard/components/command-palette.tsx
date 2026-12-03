'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronRight, CornerDownLeft, Search, UserRound } from 'lucide-react'
import { cn } from '@/lib/format'

export interface PaletteLink {
  name: string
  hint: string
  group: string
  href: string
  icon?: typeof Search
}

/**
 * ⌘K palette shared by the server dashboard and the operator console. One input,
 * arrow-key selection, Enter to go. It searches the console's pages plus the
 * account actions that are otherwise two clicks deep.
 */
export default function CommandPalette({
  open,
  onClose,
  links,
  actions,
  onNavigate,
}: {
  open: boolean
  onClose: () => void
  links: PaletteLink[]
  actions: PaletteLink[]
  onNavigate: (href: string) => void
}) {
  const [query, setQuery] = useState('')
  const [cursor, setCursor] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)

  const results = useMemo(() => {
    const needle = query.trim().toLowerCase()
    const rows = [...links, ...actions].map((row) => ({
      ...row,
      icon: row.icon ?? ChevronRight,
    }))
    if (!needle) return rows
    return rows.filter((row) =>
      `${row.name} ${row.hint} ${row.group}`.toLowerCase().includes(needle),
    )
  }, [actions, links, query])

  useEffect(() => {
    if (!open) {
      setQuery('')
      setCursor(0)
      return
    }
    const id = window.setTimeout(() => inputRef.current?.focus(), 30)
    return () => window.clearTimeout(id)
  }, [open])

  useEffect(() => {
    setCursor(0)
  }, [query])

  if (!open) return null

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'Escape') {
      onClose()
      return
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setCursor((current) => (results.length === 0 ? 0 : (current + 1) % results.length))
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      setCursor((current) =>
        results.length === 0 ? 0 : (current - 1 + results.length) % results.length,
      )
    } else if (event.key === 'Enter') {
      event.preventDefault()
      const target = results[cursor]
      if (target) onNavigate(target.href)
    }
  }

  return (
    <div className="fixed inset-0 z-[95] flex items-start justify-center p-4 pt-[14vh]">
      <div className="overlay-in absolute inset-0 bg-black/75" onClick={onClose} aria-hidden />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Search pages and actions"
        className="modal-in elevated relative z-10 w-full max-w-[520px] overflow-hidden"
        onKeyDown={onKeyDown}
      >
        <div className="flex items-center gap-2.5 border-b border-white/[0.08] px-3.5 py-2.5">
          <Search className="h-4 w-4 shrink-0 text-slate-500" aria-hidden />
          <input
            ref={inputRef}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search pages and actions…"
            aria-label="Search pages and actions"
            className="w-full bg-transparent text-[13px] text-slate-100 placeholder:text-slate-600 focus:outline-none"
          />
          <button
            type="button"
            onClick={onClose}
            className="data-mono shrink-0 rounded-[2px] border border-white/[0.12] px-1.5 py-0.5 text-[10px] text-slate-500 transition-colors hover:text-slate-200"
            aria-label="Close search"
          >
            ESC
          </button>
        </div>
        <div className="max-h-[46vh] overflow-y-auto p-1.5">
          {results.length === 0 ? (
            <p className="px-3 py-6 text-center text-[12.5px] text-slate-500">
              Nothing matches “{query}”.
            </p>
          ) : (
            results.map((row, index) => {
              const Icon = row.icon
              return (
                <button
                  key={`${row.group}-${row.name}`}
                  type="button"
                  onClick={() => onNavigate(row.href)}
                  onMouseEnter={() => setCursor(index)}
                  className={cn(
                    'flex w-full items-center gap-2.5 rounded-sm px-2.5 py-2 text-left transition-colors',
                    index === cursor ? 'bg-accent-500/10' : 'hover:bg-white/[0.03]',
                  )}
                >
                  <Icon
                    className={cn(
                      'h-4 w-4 shrink-0',
                      index === cursor ? 'text-accent-400' : 'text-slate-500',
                    )}
                    aria-hidden
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[12.5px] font-medium text-slate-100">
                      {row.name}
                    </span>
                    <span className="block truncate text-[11px] text-slate-500">{row.hint}</span>
                  </span>
                  <span className="mono-label shrink-0 text-[10.5px] text-slate-600">
                    {row.group}
                  </span>
                  {index === cursor ? (
                    <CornerDownLeft className="h-3.5 w-3.5 shrink-0 text-slate-600" aria-hidden />
                  ) : null}
                </button>
              )
            })
          )}
        </div>
        <div className="flex items-center gap-3 border-t border-white/[0.08] px-3.5 py-2 text-[10.5px] text-slate-600">
          <span className="flex items-center gap-1">
            <UserRound className="h-3 w-3" aria-hidden />↑↓ to move
          </span>
          <span className="flex items-center gap-1">
            <CornerDownLeft className="h-3 w-3" aria-hidden />to open
          </span>
        </div>
      </div>
    </div>
  )
}
