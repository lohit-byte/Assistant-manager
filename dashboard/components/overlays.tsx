'use client'

import {
  cloneElement,
  isValidElement,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type JSX,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactElement,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import { cn } from '@/lib/format'
import { Button } from '@/components/ui'

/* ---------------------------------------------------------------------------
   Shared helpers
   --------------------------------------------------------------------------- */

/** `useLayoutEffect` in the browser, `useEffect` during the server render. */
const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

const POPOVER_GAP = 6
const VIEWPORT_PADDING = 8

function focusableIn(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (node) => node.getAttribute('aria-hidden') !== 'true' && !node.hasAttribute('hidden'),
  )
}

function focusTriggerWithin(root: HTMLElement | null) {
  if (!root) return
  const target = root.querySelector<HTMLElement>(FOCUSABLE_SELECTOR)
  target?.focus()
}

/* ---------------------------------------------------------------------------
   Tabs
   --------------------------------------------------------------------------- */

export type TabVariant = 'underline' | 'rail'

export interface TabItem {
  id: string
  label: string
  count?: number
  icon?: ReactNode
}

export interface TabsProps {
  tabs: TabItem[]
  active: string
  onChange: (id: string) => void
  ariaLabel: string
  className?: string
  /** 'underline' (default, board style) | 'rail' (bordered segmented) */
  variant?: TabVariant
}

/**
 * Board tabs. The caller owns the `tabpanel` side; this component only emits the
 * `tablist` / `tab` wiring plus roving tabindex and Arrow/Home/End traversal.
 */
export function Tabs({
  tabs,
  active,
  onChange,
  ariaLabel,
  className,
  variant = 'underline',
}: TabsProps) {
  const buttonRefs = useRef<Array<HTMLButtonElement | null>>([])
  const activeIndex = tabs.findIndex((tab) => tab.id === active)
  const rovingIndex = activeIndex >= 0 ? activeIndex : 0

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, index: number) => {
    let nextIndex: number | null = null
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % tabs.length
    else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + tabs.length) % tabs.length
    else if (event.key === 'Home') nextIndex = 0
    else if (event.key === 'End') nextIndex = tabs.length - 1
    if (nextIndex === null || tabs.length === 0) return
    event.preventDefault()
    buttonRefs.current[nextIndex]?.focus()
    const nextTab = tabs[nextIndex]
    if (nextTab) onChange(nextTab.id)
  }

  const rail = variant === 'rail'

  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className={cn(
        rail ? 'board-switch max-w-full overflow-x-auto rounded-sm' : 'tab-rail',
        className,
      )}
    >
      {tabs.map((tab, index) => {
        const selected = tab.id === active
        return (
          <button
            key={tab.id}
            ref={(node) => {
              buttonRefs.current[index] = node
            }}
            type="button"
            role="tab"
            aria-selected={selected}
            tabIndex={index === rovingIndex ? 0 : -1}
            onClick={() => onChange(tab.id)}
            onKeyDown={(event) => handleKeyDown(event, index)}
            className={
              rail
                ? cn(
                    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent-500/70',
                    selected
                      ? 'bg-accent-500/10 text-slate-50 shadow-s'
                      : 'text-slate-500',
                  )
                : 'tab-item focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent-500/70'
            }
          >
            {tab.icon ? <span className="shrink-0">{tab.icon}</span> : null}
            <span>{tab.label}</span>
            {tab.count !== undefined ? (
              <span
                className={cn(
                  'data-mono text-[11px] leading-none',
                  selected ? 'text-slate-400' : 'text-slate-600',
                )}
              >
                {tab.count}
              </span>
            ) : null}
          </button>
        )
      })}
    </div>
  )
}

/* ---------------------------------------------------------------------------
   SegmentedControl
   --------------------------------------------------------------------------- */

export interface SegmentedControlProps {
  options: { id: string; label: string }[]
  value: string
  onChange: (id: string) => void
  ariaLabel: string
  size?: 'sm' | 'md'
  /** `board` is the dark console; `sheet` is the paper Player Pass surface. */
  tone?: 'board' | 'sheet'
}

/** Compact board-style switch. Colour flips through `aria-pressed`, not JS state classes. */
export function SegmentedControl({
  options,
  value,
  onChange,
  ariaLabel,
  size = 'md',
  tone = 'board',
}: SegmentedControlProps) {
  const buttonRefs = useRef<Array<HTMLButtonElement | null>>([])

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, index: number) => {
    let nextIndex: number | null = null
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown')
      nextIndex = (index + 1) % options.length
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp')
      nextIndex = (index - 1 + options.length) % options.length
    else if (event.key === 'Home') nextIndex = 0
    else if (event.key === 'End') nextIndex = options.length - 1
    if (nextIndex === null || options.length === 0) return
    event.preventDefault()
    buttonRefs.current[nextIndex]?.focus()
    const nextOption = options[nextIndex]
    if (nextOption) onChange(nextOption.id)
  }

  return (
    <div
      role="group"
      aria-label={ariaLabel}
      className={`${tone === 'sheet' ? 'sheet-switch' : 'board-switch'} max-w-full`}
    >
      {options.map((option, index) => {
        const pressed = option.id === value
        return (
          <button
            key={option.id}
            ref={(node) => {
              buttonRefs.current[index] = node
            }}
            type="button"
            aria-pressed={pressed}
            onClick={() => onChange(option.id)}
            onKeyDown={(event) => handleKeyDown(event, index)}
            className={cn(
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent-500/70',
              size === 'sm' ? 'px-2 py-1 text-[11.5px]' : undefined,
            )}
          >
            {option.label}
          </button>
        )
      })}
    </div>
  )
}

/* ---------------------------------------------------------------------------
   Modal
   --------------------------------------------------------------------------- */

export type DialogSize = 'sm' | 'md' | 'lg'

export interface ModalProps {
  open: boolean
  onClose: () => void
  title: string
  description?: string
  children: ReactNode
  footer?: ReactNode
  /** 400 / 520 / 720 px max width. */
  size?: DialogSize
  /** Set false for forms that must be dismissed deliberately. Default true. */
  dismissOnBackdrop?: boolean
}

const MODAL_WIDTH: Record<DialogSize, string> = {
  sm: 'max-w-[400px]',
  md: 'max-w-[520px]',
  lg: 'max-w-[720px]',
}

/**
 * Portalled dialog: scroll lock, focus moved in on open and restored on close,
 * Tab cycles inside, Esc and backdrop dismiss (both gated by `dismissOnBackdrop`).
 */
export function Modal({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  size = 'md',
  dismissOnBackdrop = true,
}: ModalProps): JSX.Element | null {
  const reactId = useId()
  const titleId = `${reactId}-title`
  const descriptionId = `${reactId}-description`
  const [mounted, setMounted] = useState(false)
  const panelRef = useRef<HTMLDivElement>(null)
  const closeButtonRef = useRef<HTMLButtonElement>(null)

  // Keep the callbacks in refs so the open effect does not re-run (and steal focus)
  // when a page passes inline handlers.
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  const dismissRef = useRef(dismissOnBackdrop)
  dismissRef.current = dismissOnBackdrop

  useEffect(() => {
    setMounted(true)
  }, [])

  useEffect(() => {
    if (!open || !mounted || typeof document === 'undefined') return
    const panel = panelRef.current
    const previousFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'

    const initialFocus = closeButtonRef.current ?? (panel ? focusableIn(panel)[0] : null)
    initialFocus?.focus()

    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (dismissRef.current === false) return
        event.preventDefault()
        onCloseRef.current()
        return
      }
      if (event.key !== 'Tab' || !panel) return
      const items = focusableIn(panel)
      if (items.length === 0) {
        event.preventDefault()
        panel.focus()
        return
      }
      const firstItem = items[0]
      const lastItem = items[items.length - 1]
      const active = document.activeElement
      const inside = active instanceof Node && panel.contains(active)
      if (!inside) {
        event.preventDefault()
        firstItem.focus()
      } else if (event.shiftKey && active === firstItem) {
        event.preventDefault()
        lastItem.focus()
      } else if (!event.shiftKey && active === lastItem) {
        event.preventDefault()
        firstItem.focus()
      }
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('keydown', handleKeyDown)
      document.body.style.overflow = previousOverflow
      if (previousFocus && document.contains(previousFocus)) previousFocus.focus()
    }
  }, [open, mounted])

  const handleBackdropMouseDown = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (dismissRef.current === false) return
    if (event.button !== 0) return
    if (event.target !== event.currentTarget) return
    onCloseRef.current()
  }

  if (!open || !mounted || typeof document === 'undefined') return null

  return createPortal(
    <div
      className="overlay-in fixed inset-0 z-[80] flex items-center justify-center bg-black/70 p-4"
      onMouseDown={handleBackdropMouseDown}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descriptionId : undefined}
        tabIndex={-1}
        className={cn(
          'elevated modal-in relative flex max-h-[calc(100dvh-2rem)] w-full flex-col overflow-hidden rounded-sm focus:outline-none',
          MODAL_WIDTH[size],
        )}
      >
        <div className="flex shrink-0 items-start justify-between gap-4 border-b border-white/[0.07] px-5 py-3.5">
          <div className="min-w-0">
            <h2 id={titleId} className="text-[13.5px] font-medium leading-5 text-slate-100">
              {title}
            </h2>
            {description ? (
              <p id={descriptionId} className="mt-1 text-[12.5px] leading-5 text-slate-500">
                {description}
              </p>
            ) : null}
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            onClick={() => onCloseRef.current()}
            aria-label="Close"
            className="-mr-1.5 -mt-0.5 shrink-0 rounded-sm p-1.5 text-slate-500 transition-colors hover:bg-white/[0.06] hover:text-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/70"
          >
            <X className="h-4 w-4" aria-hidden />
          </button>
        </div>

        {children !== null && children !== undefined ? (
          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>
        ) : null}

        {footer ? (
          <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-white/[0.07] px-5 py-3.5">
            {footer}
          </div>
        ) : null}
      </div>
    </div>,
    document.body,
  )
}

/* ---------------------------------------------------------------------------
   ConfirmDialog
   --------------------------------------------------------------------------- */

export type ConfirmTone = 'danger' | 'primary'

export interface ConfirmDialogProps {
  open: boolean
  onClose: () => void
  onConfirm: () => void
  title: string
  description: string
  confirmLabel: string
  tone?: ConfirmTone
  loading?: boolean
}

/** Confirmation built on `Modal`. Destructive by default; blocked while a write is in flight. */
export function ConfirmDialog({
  open,
  onClose,
  onConfirm,
  title,
  description,
  confirmLabel,
  tone = 'danger',
  loading = false,
}: ConfirmDialogProps): JSX.Element | null {
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title}
      description={description}
      size="sm"
      dismissOnBackdrop={!loading}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={loading}>
            Cancel
          </Button>
          <Button
            variant={tone === 'danger' ? 'danger' : 'primary'}
            loading={loading}
            onClick={onConfirm}
          >
            {confirmLabel}
          </Button>
        </>
      }
    >
      {null}
    </Modal>
  )
}

/* ---------------------------------------------------------------------------
   Popover
   --------------------------------------------------------------------------- */

export type PopoverAlign = 'start' | 'end'
export type PopoverSide = 'bottom' | 'top'

export interface PopoverProps {
  /** Must be a focusable element (button). */
  trigger: ReactNode
  children: ReactNode | ((close: () => void) => ReactNode)
  label: string
  align?: PopoverAlign
  side?: PopoverSide
  className?: string
}

function popoverStyle(anchor: DOMRect, side: PopoverSide, align: PopoverAlign): CSSProperties {
  const style: CSSProperties = { position: 'fixed' }
  if (side === 'bottom') style.top = anchor.bottom + POPOVER_GAP
  else style.bottom = window.innerHeight - anchor.top + POPOVER_GAP
  if (align === 'start') style.left = anchor.left
  else style.right = window.innerWidth - anchor.right
  return style
}

/**
 * Non-blocking anchored panel. The trigger (a focusable node) is cloned so it carries
 * `aria-haspopup` / `aria-expanded` / `aria-controls`; the wrapper makes the whole
 * trigger clickable. Children may be a render-prop receiving `close`.
 */
export function Popover({
  trigger,
  children,
  label,
  align = 'start',
  side = 'bottom',
  className,
}: PopoverProps): JSX.Element {
  const [open, setOpen] = useState(false)
  const [mounted, setMounted] = useState(false)
  const [anchor, setAnchor] = useState<DOMRect | null>(null)
  const [resolvedSide, setResolvedSide] = useState<PopoverSide>(side)
  const triggerRef = useRef<HTMLSpanElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const panelId = useId()

  useEffect(() => {
    setMounted(true)
  }, [])

  const measure = useCallback(() => {
    const node = triggerRef.current
    if (node) setAnchor(node.getBoundingClientRect())
  }, [])

  const closePopover = useCallback(() => setOpen(false), [])

  const toggle = () => {
    if (open) {
      setOpen(false)
      return
    }
    measure()
    setResolvedSide(side)
    setOpen(true)
  }

  // Click-away, Esc and reposition while open. No scroll lock, no backdrop.
  useEffect(() => {
    if (!open) return
    const handlePointerDown = (event: globalThis.MouseEvent) => {
      const target = event.target
      if (!(target instanceof Node)) return
      if (panelRef.current?.contains(target)) return
      if (triggerRef.current?.contains(target)) return
      setOpen(false)
    }
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return
      setOpen(false)
      focusTriggerWithin(triggerRef.current)
    }
    const handleReposition = () => measure()

    document.addEventListener('mousedown', handlePointerDown)
    document.addEventListener('keydown', handleKeyDown)
    window.addEventListener('resize', handleReposition)
    window.addEventListener('scroll', handleReposition, true)
    return () => {
      document.removeEventListener('mousedown', handlePointerDown)
      document.removeEventListener('keydown', handleKeyDown)
      window.removeEventListener('resize', handleReposition)
      window.removeEventListener('scroll', handleReposition, true)
    }
  }, [open, measure])

  // Flip vertically when the panel would clip the viewport edge.
  useIsomorphicLayoutEffect(() => {
    if (!open || !anchor) return
    const panel = panelRef.current
    if (!panel) return
    const rect = panel.getBoundingClientRect()
    const viewportHeight = window.innerHeight
    const spaceAbove = anchor.top
    const spaceBelow = viewportHeight - anchor.bottom
    // Only flip when the opposite side can actually fit the panel: otherwise the two
    // branches would keep flipping each other on every layout pass.
    const fitsAbove = spaceAbove - POPOVER_GAP >= rect.height + VIEWPORT_PADDING
    const fitsBelow = spaceBelow - POPOVER_GAP >= rect.height + VIEWPORT_PADDING
    if (resolvedSide === 'bottom' && rect.bottom > viewportHeight - VIEWPORT_PADDING) {
      if (fitsAbove && spaceAbove > spaceBelow) setResolvedSide('top')
    } else if (resolvedSide === 'top' && rect.top < VIEWPORT_PADDING) {
      if (fitsBelow && spaceBelow > spaceAbove) setResolvedSide('bottom')
    }
  }, [open, anchor, resolvedSide])

  const clonedTrigger = isValidElement(trigger)
    ? cloneElement(trigger as ReactElement<Record<string, unknown>>, {
        'aria-haspopup': 'dialog',
        'aria-expanded': open,
        'aria-controls': open ? panelId : undefined,
      })
    : trigger

  const canPortal = mounted && typeof document !== 'undefined' && anchor !== null

  return (
    <>
      <span ref={triggerRef} onClick={toggle} className="relative inline-flex">
        {clonedTrigger}
      </span>
      {open && canPortal
        ? createPortal(
            <div
              ref={panelRef}
              id={panelId}
              role="dialog"
              aria-label={label}
              style={popoverStyle(anchor, resolvedSide, align)}
              className={cn(
                'elevated popover-in z-[75] min-w-[180px] max-w-[calc(100vw-2rem)] rounded-sm',
                className,
              )}
            >
              {typeof children === 'function' ? children(closePopover) : children}
            </div>,
            document.body,
          )
        : null}
    </>
  )
}
