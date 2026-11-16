'use client'

import type {
  ButtonHTMLAttributes,
  InputHTMLAttributes,
  ReactNode,
  SelectHTMLAttributes,
  TextareaHTMLAttributes,
} from 'react'
import { AlertCircle, CheckCircle2, Info, Loader2, AlertTriangle } from 'lucide-react'
import { cn } from '@/lib/format'

export type Tone = 'purple' | 'green' | 'red' | 'amber' | 'blue' | 'slate'

/**
 * Tone names are kept from the old system so page code does not change. They map to the
 * board palette: purple is the signal accent, blue is the cool defence steel, green is sage.
 * Colour is only ever used for state, never as a fill for chrome.
 */
const toneText: Record<Tone, string> = {
  purple: 'text-accent-300',
  green: 'text-sage-400',
  red: 'text-danger-300',
  amber: 'text-warn-300',
  blue: 'text-steel-300',
  slate: 'text-slate-400',
}

const toneBorder: Record<Tone, string> = {
  purple: 'border-accent-500/60',
  green: 'border-sage-500/60',
  red: 'border-danger-500/60',
  amber: 'border-warn-500/60',
  blue: 'border-steel-500/60',
  slate: 'border-white/[0.14]',
}

const toneSolid: Record<Tone, string> = {
  purple: 'bg-accent-500',
  green: 'bg-sage-500',
  red: 'bg-danger-500',
  amber: 'bg-warn-500',
  blue: 'bg-steel-500',
  slate: 'bg-slate-500',
}

const toneStroke: Record<Tone, string> = {
  purple: 'stroke-accent-500',
  green: 'stroke-sage-500',
  red: 'stroke-danger-500',
  amber: 'stroke-warn-500',
  blue: 'stroke-steel-500',
  slate: 'stroke-slate-500',
}

export function Card({
  children,
  className,
}: {
  children: ReactNode
  className?: string
}) {
  return <div className={cn('surface', className)}>{children}</div>
}

export function CardHeader({
  title,
  description,
  action,
  icon,
  className,
}: {
  title: ReactNode
  description?: ReactNode
  action?: ReactNode
  icon?: ReactNode
  className?: string
}) {
  return (
    <div
      className={cn(
        'flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-white/[0.07] px-5 py-3.5',
        className,
      )}
    >
      <div className="flex min-w-0 items-center gap-2.5">
        {icon ? <span className="shrink-0 text-slate-500">{icon}</span> : null}
        <div className="min-w-0">
          <h2 className="text-[13.5px] font-medium leading-5 text-slate-100">{title}</h2>
          {description ? (
            <p className="mt-0.5 text-[12.5px] leading-5 text-slate-500">{description}</p>
          ) : null}
        </div>
      </div>
      {action ? <div className="flex shrink-0 items-center gap-2">{action}</div> : null}
    </div>
  )
}

export function CardBody({
  children,
  className,
}: {
  children: ReactNode
  className?: string
}) {
  return <div className={cn('px-5 py-4', className)}>{children}</div>
}

/**
 * Page header. The label above the title is optional and quiet; the top bar already
 * carries the server and page name, so this stays a heading, not a second breadcrumb.
 */
export function PageHeader({
  title,
  description,
  actions,
  eyebrow,
}: {
  title: string
  description?: string
  actions?: ReactNode
  eyebrow?: string
}) {
  return (
    <div className="mb-6">
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3 border-b border-white/[0.09] pb-4">
        <div className="min-w-0">
          {eyebrow ? <p className="mono-label mb-1.5">{eyebrow}</p> : null}
          <h1 className="display text-[26px] text-slate-50 sm:text-[30px]">{title}</h1>
          {description ? (
            <p className="mt-1.5 max-w-2xl text-[13px] leading-5 text-slate-500">{description}</p>
          ) : null}
        </div>
        {actions ? <div className="flex flex-wrap items-center gap-2 pb-0.5">{actions}</div> : null}
      </div>
    </div>
  )
}

type ButtonVariant = 'primary' | 'secondary' | 'danger' | 'success' | 'ghost'
type ButtonSize = 'sm' | 'md' | 'lg'

export function buttonClass(
  variant: ButtonVariant = 'primary',
  size: ButtonSize = 'md',
  className?: string,
): string {
  const base =
    'inline-flex items-center justify-center gap-2 rounded-sm border font-medium tracking-normal transition-colors duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/70 focus-visible:ring-offset-2 focus-visible:ring-offset-ink-950 disabled:cursor-not-allowed disabled:opacity-50'
  const variants: Record<ButtonVariant, string> = {
    /* Dark theme: paper fill, ink text. Light theme flips through the same tokens. */
    primary:
      'border-paper bg-paper text-ink-950 hover:border-slate-200 hover:bg-slate-200',
    secondary:
      'border-white/[0.16] bg-transparent text-slate-200 hover:border-white/[0.28] hover:text-slate-50',
    danger:
      'border-danger-500/50 bg-transparent text-danger-300 hover:border-danger-500/80 hover:text-danger-300',
    success:
      'border-sage-500/50 bg-transparent text-sage-300 hover:border-sage-500/80 hover:text-sage-300',
    ghost:
      'border-transparent bg-transparent text-slate-400 hover:text-slate-100',
  }
  const sizes: Record<ButtonSize, string> = {
    sm: 'px-2.5 py-1.5 text-[12px]',
    md: 'px-3.5 py-2 text-[13px]',
    lg: 'px-4 py-2.5 text-sm',
  }
  return cn(base, variants[variant], sizes[size], className)
}

export function Button({
  variant = 'primary',
  size = 'md',
  loading = false,
  className,
  children,
  disabled,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant
  size?: ButtonSize
  loading?: boolean
}) {
  return (
    <button
      className={buttonClass(variant, size, className)}
      disabled={disabled || loading}
      {...props}
    >
      {loading ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
      {children}
    </button>
  )
}

/**
 * Status tag. A dot, a word, no fill: colour marks state and nothing else.
 */
export function Badge({
  children,
  tone = 'slate',
  className,
  dot = false,
}: {
  children: ReactNode
  tone?: Tone
  className?: string
  dot?: boolean
}) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 text-[11.5px] font-medium leading-4',
        toneText[tone],
        className,
      )}
    >
      {dot ? <span className={cn('h-1 w-1 rounded-full', toneSolid[tone])} /> : null}
      {children}
    </span>
  )
}

export function Alert({
  tone = 'blue',
  title,
  children,
  className,
  onDismiss,
}: {
  tone?: Tone
  title?: string
  children?: ReactNode
  className?: string
  onDismiss?: () => void
}) {
  const Icon =
    tone === 'green'
      ? CheckCircle2
      : tone === 'red'
        ? AlertCircle
        : tone === 'amber'
          ? AlertTriangle
          : Info

  return (
    <div
      className={cn(
        'flex items-start gap-2.5 border border-white/[0.08] border-l-2 bg-white/[0.015] px-3.5 py-2.5 text-[13px]',
        toneBorder[tone],
        className,
      )}
      role="alert"
    >
      <Icon className={cn('mt-0.5 h-3.5 w-3.5 shrink-0', toneText[tone])} aria-hidden />
      <div className="min-w-0 flex-1">
        {title ? <p className={cn('text-[12.5px] font-medium', toneText[tone])}>{title}</p> : null}
        {children ? <div className={cn('text-slate-300', title && 'mt-0.5')}>{children}</div> : null}
      </div>
      {onDismiss ? (
        <button
          type="button"
          onClick={onDismiss}
          className="text-slate-500 transition-colors hover:text-slate-200"
          aria-label="Dismiss"
        >
          ×
        </button>
      ) : null}
    </div>
  )
}

export function Field({
  label,
  hint,
  error,
  children,
  htmlFor,
  className,
}: {
  label: string
  hint?: string
  error?: string
  children: ReactNode
  htmlFor?: string
  className?: string
}) {
  return (
    <div className={cn('space-y-1.5', className)}>
      <label htmlFor={htmlFor} className="block text-[12.5px] font-medium text-slate-300">
        {label}
      </label>
      {children}
      {error ? (
        <p className="text-[11.5px] text-danger-300">{error}</p>
      ) : hint ? (
        <p className="text-[11.5px] leading-4 text-slate-500">{hint}</p>
      ) : null}
    </div>
  )
}

export const inputClass =
  'w-full rounded-sm border border-white/[0.12] bg-ink-950/40 px-3 py-2 text-[13px] text-slate-100 placeholder:text-slate-600 transition-colors focus:border-accent-500/60 focus:outline-none focus:ring-1 focus:ring-accent-500/30 disabled:opacity-60'

export function TextInput({ className, ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return <input className={cn(inputClass, className)} {...props} />
}

export function TextArea({ className, ...props }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea className={cn(inputClass, 'min-h-[76px] resize-y', className)} {...props} />
}

export function Select({ className, children, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select className={cn(inputClass, 'appearance-none', className)} {...props}>
      {children}
    </select>
  )
}

export function Toggle({
  checked,
  onChange,
  label,
  description,
  disabled = false,
}: {
  checked: boolean
  onChange: (value: boolean) => void
  label: string
  description?: string
  disabled?: boolean
}) {
  return (
    <div className="flex items-center justify-between gap-6">
      <div>
        <p className="text-[13px] font-medium text-slate-200">{label}</p>
        {description ? (
          <p className="mt-0.5 text-[12px] leading-4 text-slate-500">{description}</p>
        ) : null}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={cn(
          'relative h-6 w-10 shrink-0 overflow-hidden rounded-sm border transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500 focus-visible:ring-offset-2 focus-visible:ring-offset-ink-950 disabled:opacity-50',
          checked ? 'border-accent-500/70 bg-accent-500/20' : 'border-white/[0.16] bg-white/[0.04]',
        )}
      >
        <span
          className={cn(
            'absolute left-[2px] top-[2px] h-[18px] w-[18px] rounded-[2px] transition-transform duration-150 ease-out',
            checked ? 'translate-x-[16px] bg-accent-400' : 'translate-x-0 bg-slate-500',
          )}
        />
      </button>
    </div>
  )
}

export function ProgressBar({
  value,
  max,
  tone = 'purple',
  label,
  className,
  size = 'md',
}: {
  value: number
  max: number
  tone?: Tone
  label?: string
  className?: string
  size?: 'sm' | 'md'
}) {
  const pct = max > 0 ? Math.min(100, Math.max(0, (value / max) * 100)) : 0
  return (
    <div className={className}>
      {label ? (
        <div className="mb-1.5 flex items-center justify-between text-[11px] text-slate-500">
          <span>{label}</span>
          <span className="data-mono text-slate-300">{Math.round(pct)}%</span>
        </div>
      ) : null}
      <div
        className={cn('overflow-hidden rounded-[2px] bg-white/[0.07]', size === 'sm' ? 'h-1' : 'h-1.5')}
        role="progressbar"
        aria-valuenow={Math.round(pct)}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label={label ?? 'Progress'}
      >
        <div
          className={cn('h-full rounded-[2px] transition-[width] duration-500', toneSolid[tone])}
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  )
}

/**
 * Donut progress ring. Used where the proportion matters more than the raw number.
 */
export function Ring({
  value,
  max,
  tone = 'purple',
  size = 84,
  stroke = 8,
  children,
}: {
  value: number
  max: number
  tone?: Tone
  size?: number
  stroke?: number
  children?: ReactNode
}) {
  const pct = max > 0 ? Math.min(1, Math.max(0, value / max)) : 0
  const radius = (size - stroke) / 2
  const circumference = 2 * Math.PI * radius

  return (
    <div
      className="relative inline-flex items-center justify-center"
      style={{ width: size, height: size }}
    >
      <svg width={size} height={size} className="-rotate-90" aria-hidden>
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          strokeWidth={stroke}
          className="stroke-white/[0.08]"
        />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          strokeWidth={stroke}
          strokeLinecap="butt"
          strokeDasharray={circumference}
          strokeDashoffset={circumference * (1 - pct)}
          className={cn('transition-[stroke-dashoffset] duration-700', toneStroke[tone])}
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
        {children}
      </div>
    </div>
  )
}

export function Stat({
  label,
  value,
  hint,
  icon,
  tone = 'purple',
  className,
  footer,
}: {
  label: string
  value: ReactNode
  hint?: ReactNode
  icon?: ReactNode
  tone?: Tone
  className?: string
  footer?: ReactNode
}) {
  return (
    <div className={cn('surface p-4', className)}>
      <div className="flex items-start justify-between gap-3">
        <p className="mono-label">{label}</p>
        {icon ? <span className={cn('shrink-0', toneText[tone])}>{icon}</span> : null}
      </div>
      <p className="data-mono mt-2.5 text-[26px] leading-none text-slate-50">{value}</p>
      {hint ? <p className="mt-1.5 text-[11.5px] text-slate-500">{hint}</p> : null}
      {footer ? <div className="mt-3">{footer}</div> : null}
    </div>
  )
}

export function Spinner({ label = 'Loading…' }: { label?: string }) {
  return (
    <div className="flex items-center justify-center gap-2.5 py-10 text-[12.5px] text-slate-500">
      <Loader2 className="h-3.5 w-3.5 animate-spin text-accent-400" aria-hidden />
      <span>{label}</span>
    </div>
  )
}

export function EmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon?: ReactNode
  title: string
  description?: string
  action?: ReactNode
}) {
  return (
    <div className="flex flex-col items-center justify-center gap-1.5 border border-white/[0.08] px-6 py-10 text-center">
      {icon ? <div className="mb-1 text-slate-600">{icon}</div> : null}
      <p className="text-[13px] font-medium text-slate-300">{title}</p>
      {description ? (
        <p className="max-w-sm text-[12.5px] leading-5 text-slate-500">{description}</p>
      ) : null}
      {action ? <div className="mt-2.5">{action}</div> : null}
    </div>
  )
}

export function Divider({ className }: { className?: string }) {
  return <div className={cn('h-px w-full bg-white/[0.07]', className)} />
}

export function InlineCode({ children }: { children: ReactNode }) {
  return (
    <code className="rounded-sm border border-white/[0.08] bg-ink-950 px-1.5 py-0.5 font-mono text-[0.85em] text-slate-300">
      {children}
    </code>
  )
}
