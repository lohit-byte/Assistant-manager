'use client'

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { AlertTriangle, CheckCircle2, Info, X, XCircle } from 'lucide-react'

/**
 * Notifications for dashboard writes and gentle nudges.
 *
 * `success` confirms a write, `warn` flags something staff should fix that did not fail,
 * `error` reports a failed write (kept longer, and never auto-dismissed while hovered),
 * and `info` is a neutral announcement. Every toast can carry one recovery action, which is
 * what makes optimistic deletes safe: the row disappears immediately and Undo is one tap away.
 *
 * All four are announced politely for screen readers; errors are assertive.
 */
type ToastVariant = 'success' | 'warn' | 'error' | 'info'

interface ToastAction {
  label: string
  onClick: () => void
}

interface ToastItem {
  id: number
  variant: ToastVariant
  message: string
  detail?: string
  action?: ToastAction
}

interface ToastApi {
  success: (message: string, detail?: string, action?: ToastAction) => void
  warn: (message: string, detail?: string, action?: ToastAction) => void
  error: (message: string, detail?: string, action?: ToastAction) => void
  info: (message: string, detail?: string, action?: ToastAction) => void
  dismiss: (id: number) => void
}

const AUTO_DISMISS_MS: Record<ToastVariant, number> = {
  success: 5000,
  info: 6000,
  warn: 8000,
  // Errors stay until dismissed: a failed write needs a deliberate acknowledgement.
  error: 12000,
}
const MAX_VISIBLE = 3

const ToastContext = createContext<ToastApi | null>(null)

export function useToast(): ToastApi {
  const value = useContext(ToastContext)
  if (!value) throw new Error('useToast must be used inside ToastProvider')
  return value
}

const VARIANT_META: Record<
  ToastVariant,
  { icon: typeof CheckCircle2; iconClass: string; borderClass: string }
> = {
  success: {
    icon: CheckCircle2,
    iconClass: 'text-sage-400',
    borderClass: 'border-sage-500/40',
  },
  warn: {
    icon: AlertTriangle,
    iconClass: 'text-warn-400',
    borderClass: 'border-warn-500/50',
  },
  error: {
    icon: XCircle,
    iconClass: 'text-danger-300',
    borderClass: 'border-danger-500/50',
  },
  info: {
    icon: Info,
    iconClass: 'text-steel-300',
    borderClass: 'border-white/[0.16]',
  },
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([])
  const nextId = useRef(1)
  const timers = useRef(new Map<number, ReturnType<typeof setTimeout>>())
  /** Toast ids currently hovered/focused; their dismiss timer is suspended. */
  const held = useRef(new Set<number>())

  const clearTimer = useCallback((id: number) => {
    const timer = timers.current.get(id)
    if (timer) clearTimeout(timer)
    timers.current.delete(id)
  }, [])

  const dismiss = useCallback(
    (id: number) => {
      clearTimer(id)
      held.current.delete(id)
      setToasts((current) => current.filter((toast) => toast.id !== id))
    },
    [clearTimer],
  )

  const schedule = useCallback(
    (id: number, variant: ToastVariant) => {
      clearTimer(id)
      timers.current.set(
        id,
        setTimeout(() => {
          // A toast the user is reading must not vanish under the pointer.
          if (held.current.has(id)) return
          dismiss(id)
        }, AUTO_DISMISS_MS[variant]),
      )
    },
    [clearTimer, dismiss],
  )

  const push = useCallback(
    (variant: ToastVariant, message: string, detail?: string, action?: ToastAction) => {
      const id = nextId.current++
      // Keep the newest three; a burst of writes must not stack up the whole screen.
      setToasts((current) => {
        const trimmed = current.slice(-(MAX_VISIBLE - 1))
        trimmed.forEach((toast) => {
          if (!current.includes(toast)) clearTimer(toast.id)
        })
        return [...trimmed, { id, variant, message, detail, action }]
      })
      schedule(id, variant)
    },
    [clearTimer, schedule],
  )

  const success = useCallback(
    (message: string, detail?: string, action?: ToastAction) =>
      push('success', message, detail, action),
    [push],
  )
  const warn = useCallback(
    (message: string, detail?: string, action?: ToastAction) => push('warn', message, detail, action),
    [push],
  )
  const error = useCallback(
    (message: string, detail?: string, action?: ToastAction) =>
      push('error', message, detail, action),
    [push],
  )
  const info = useCallback(
    (message: string, detail?: string, action?: ToastAction) => push('info', message, detail, action),
    [push],
  )

  useEffect(() => {
    const pending = timers.current
    return () => {
      pending.forEach((timer) => clearTimeout(timer))
      pending.clear()
    }
  }, [])

  const api = useMemo<ToastApi>(
    () => ({ success, warn, error, info, dismiss }),
    [dismiss, error, info, success, warn],
  )

  return (
    <ToastContext.Provider value={api}>
      {children}
      <div
        aria-live="polite"
        aria-atomic="false"
        className="pointer-events-none fixed inset-x-3 bottom-3 z-[90] flex flex-col items-stretch gap-2 sm:inset-x-auto sm:bottom-5 sm:right-5 sm:items-end"
      >
        {toasts.map((toast) => {
          const meta = VARIANT_META[toast.variant]
          const Icon = meta.icon
          return (
            <div
              key={toast.id}
              role={toast.variant === 'error' ? 'alert' : 'status'}
              aria-live={toast.variant === 'error' ? 'assertive' : 'polite'}
              data-variant={toast.variant}
              onMouseEnter={() => held.current.add(toast.id)}
              onMouseLeave={() => {
                held.current.delete(toast.id)
                schedule(toast.id, toast.variant)
              }}
              onFocus={() => held.current.add(toast.id)}
              onBlur={() => {
                held.current.delete(toast.id)
                schedule(toast.id, toast.variant)
              }}
              className={`toast-in pointer-events-auto w-full border bg-ink-800/90 px-3.5 py-3 text-sm shadow-[0_12px_32px_rgba(0,0,0,0.35)] backdrop-blur-xl sm:w-auto sm:min-w-[320px] sm:max-w-[420px] ${meta.borderClass}`}
            >
              <div className="flex items-start gap-2.5">
                <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${meta.iconClass}`} aria-hidden />
                <div className="min-w-0 flex-1">
                  <p className="font-semibold leading-snug text-slate-100">{toast.message}</p>
                  {toast.detail ? (
                    <p className="mt-0.5 text-xs leading-relaxed text-slate-400">{toast.detail}</p>
                  ) : null}
                  {toast.action ? (
                    <button
                      type="button"
                      onClick={() => {
                        toast.action?.onClick()
                        dismiss(toast.id)
                      }}
                      className="mt-2 border border-white/[0.16] px-2 py-1 text-[11.5px] font-medium text-slate-200 transition-colors hover:border-white/[0.28] hover:text-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/70"
                    >
                      {toast.action.label}
                    </button>
                  ) : null}
                </div>
                <button
                  type="button"
                  onClick={() => dismiss(toast.id)}
                  className="-m-1 rounded-sm p-1 text-slate-500 transition-colors hover:text-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500"
                  aria-label="Dismiss notification"
                >
                  <X className="h-4 w-4" aria-hidden />
                </button>
              </div>
            </div>
          )
        })}
      </div>
    </ToastContext.Provider>
  )
}
