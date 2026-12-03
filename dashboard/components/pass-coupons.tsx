'use client'

import { useCallback, useEffect, useState } from 'react'
import { Check, Copy, Loader2, Ticket } from 'lucide-react'
import { Alert, Badge, Card, CardBody, CardHeader, buttonClass } from '@/components/ui'
import { formatCouponCode } from '@/lib/coupon-code'
import { formatDate } from '@/lib/format'

interface CouponRow {
  code: string
  usesLeft: number
  maxUses: number
  status: 'active' | 'exhausted' | 'disabled'
  planId: string | null
  createdAt: string
}

const STATUS_LABEL: Record<CouponRow['status'], string> = {
  active: 'Active',
  exhausted: 'All uses spent',
  disabled: 'Cancelled (refunded)',
}

const STATUS_TONE: Record<CouponRow['status'], 'green' | 'amber' | 'red'> = {
  active: 'green',
  exhausted: 'amber',
  disabled: 'red',
}

function CopyButton({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false)

  const copy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(value)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1600)
    } catch {
      setCopied(false)
    }
  }, [value])

  return (
    <button type="button" onClick={copy} className={buttonClass('secondary', 'sm')} aria-label={label}>
      {copied ? <Check className="h-3.5 w-3.5" aria-hidden /> : <Copy className="h-3.5 w-3.5" aria-hidden />}
      {copied ? 'Copied' : 'Copy'}
    </button>
  )
}

/**
 * Server Billing card: the yearly-invoice coupons, their code, uses left and
 * status. Only the owner and admins can load this (the route re-checks staff).
 */
export function ServerPassCoupons({ guildId }: { guildId: string }) {
  const [coupons, setCoupons] = useState<CouponRow[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    fetch('/api/coupons?guildId=' + encodeURIComponent(guildId), { cache: 'no-store' })
      .then(async (response) => {
        const body = (await response.json().catch(() => ({}))) as { coupons?: CouponRow[]; error?: string }
        if (!response.ok) throw new Error(body.error ?? 'Could not load the coupons.')
        return body.coupons ?? []
      })
      .then((rows) => {
        if (!cancelled) setCoupons(rows)
      })
      .catch((loadError: Error) => {
        if (!cancelled) setError(loadError.message)
      })
    return () => {
      cancelled = true
    }
  }, [guildId])

  return (
    <Card>
      <CardHeader
        title="Player Pass coupons"
        description="One coupon per paid yearly invoice · 10 monthly passes each"
        icon={<Ticket className="h-4 w-4" aria-hidden />}
      />
      <CardBody className="space-y-3">
        {error ? <Alert tone="red">{error}</Alert> : null}
        {coupons === null && !error ? (
          <p className="flex items-center gap-2 text-[12.5px] text-slate-400">
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> Loading coupons…
          </p>
        ) : null}
        {coupons !== null && coupons.length === 0 ? (
          <p className="text-[12.5px] leading-5 text-slate-400">
            No coupons yet. Every paid yearly invoice (Team or Alliance) adds one on payment.
          </p>
        ) : null}
        {(coupons ?? []).map((coupon) => (
          <div key={coupon.code} className="rounded-xl border border-white/[0.07] bg-white/[0.02] p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <code className="data-mono text-[13px] tracking-wider text-slate-100">
                {formatCouponCode(coupon.code)}
              </code>
              <div className="flex items-center gap-2">
                <Badge tone={STATUS_TONE[coupon.status]} dot>
                  {STATUS_LABEL[coupon.status]}
                </Badge>
                <CopyButton value={formatCouponCode(coupon.code)} label="Copy coupon code" />
              </div>
            </div>
            <p className="mt-2 text-[11.5px] leading-4 text-slate-400">
              <span className="data-mono text-slate-200">{coupon.usesLeft}</span> of{' '}
              <span className="data-mono text-slate-200">{coupon.maxUses}</span> uses left
              {coupon.createdAt ? ' · added ' + formatDate(coupon.createdAt) : ''}
            </p>
          </div>
        ))}
        <p className="text-[11.5px] leading-4 text-slate-500">
          Share a code with players; each Discord user can redeem it once and gets one monthly
          Player Pass. A refund cancels the coupon.
        </p>
      </CardBody>
    </Card>
  )
}

/**
 * Player Hub box: redeem a coupon code for one monthly Player Pass, no checkout.
 */
export function RedeemCouponCard() {
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ tone: 'green' | 'red'; text: string } | null>(null)

  const submit = useCallback(
    async (event: React.FormEvent<HTMLFormElement>) => {
      event.preventDefault()
      if (!code.trim() || busy) return
      setBusy(true)
      setMessage(null)
      try {
        const response = await fetch('/api/coupons/redeem', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code }),
        })
        const body = (await response.json().catch(() => ({}))) as {
          ok?: boolean
          expiresAt?: string
          usesLeft?: number
          error?: string
        }
        if (!response.ok || !body.ok) throw new Error(body.error ?? 'Could not redeem the coupon.')
        const left = typeof body.usesLeft === 'number' ? ' ' + body.usesLeft + ' use(s) left on this coupon.' : ''
        setMessage({
          tone: 'green',
          text: 'Player Pass active until ' + formatDate(body.expiresAt ?? null) + '.' + left,
        })
        setCode('')
      } catch (redeemError) {
        setMessage({
          tone: 'red',
          text: redeemError instanceof Error ? redeemError.message : 'Could not redeem the coupon.',
        })
      } finally {
        setBusy(false)
      }
    },
    [busy, code],
  )

  return (
    <Card>
      <CardHeader
        title="Redeem a coupon"
        description="Have a Player Pass coupon? Enter its code — no checkout needed"
        icon={<Ticket className="h-4 w-4" aria-hidden />}
      />
      <CardBody className="space-y-3">
        <form onSubmit={submit} className="flex flex-col gap-2 sm:flex-row">
          <label className="sr-only" htmlFor="coupon-code">
            Coupon code
          </label>
          <input
            id="coupon-code"
            value={code}
            onChange={(event) => setCode(event.target.value)}
            placeholder="XXXX-XXXX-XXXX-XXXX-XXXX"
            autoComplete="off"
            spellCheck={false}
            className="data-mono w-full rounded-xl border border-white/[0.09] bg-white/[0.03] px-3 py-2 text-[13px] uppercase tracking-wider text-slate-100 placeholder:text-slate-500 focus:border-accent-400/60 focus:outline-none"
          />
          <button type="submit" disabled={busy} className={buttonClass('primary', 'md')}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
            Redeem
          </button>
        </form>
        {message ? <Alert tone={message.tone}>{message.text}</Alert> : null}
        <p className="text-[11.5px] leading-4 text-slate-500">
          One use per Discord user. Your current pass is extended, never shortened.
        </p>
      </CardBody>
    </Card>
  )
}
