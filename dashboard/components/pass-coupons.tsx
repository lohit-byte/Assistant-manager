'use client'

import { useCallback, useEffect, useState } from 'react'
import { Check, Copy, Loader2, Ticket } from 'lucide-react'
import { Alert, Badge, Card, CardBody, CardHeader, buttonClass } from '@/components/ui'
import { ConfirmDialog } from '@/components/overlays'
import { couponMaxUses, couponPlanLabel, formatCouponCode } from '@/lib/coupon-code'
import { formatDate } from '@/lib/format'

type CouponStatus = 'unissued' | 'active' | 'exhausted' | 'expired' | 'disabled'

interface CouponRow {
  id: string
  status: CouponStatus
  uses: number
  maxUses: number
  usesLeft: number
  planId: string | null
  codeVersion: number
  issuedAt: string | null
  expiresAt: string | null
  createdAt: string
}

interface IssuedCode {
  code: string
  expiresAt: string | null
}

const STATUS_LABEL: Record<CouponStatus, string> = {
  unissued: 'No code yet',
  active: 'Active',
  exhausted: 'All uses spent',
  expired: 'Expired',
  disabled: 'Cancelled (refunded)',
}

const STATUS_TONE: Record<CouponStatus, 'green' | 'amber' | 'red' | 'slate'> = {
  unissued: 'slate',
  active: 'green',
  exhausted: 'amber',
  expired: 'amber',
  disabled: 'red',
}

function titleCase(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1)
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
 * Server Billing card: the coupons a paid yearly invoice earns. The code is
 * stored only as a hash, so it is shown once here and never again: an unissued
 * coupon gets "Get code", an issued one gets "New code" (the old code dies at
 * once and the spent uses carry over).
 */
export function ServerPassCoupons({ guildId }: { guildId: string }) {
  const [coupons, setCoupons] = useState<CouponRow[] | null>(null)
  const [codes, setCodes] = useState<Record<string, IssuedCode>>({})
  const [error, setError] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [pending, setPending] = useState<CouponRow | null>(null)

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

  const issue = useCallback(
    async (coupon: CouponRow) => {
      setBusyId(coupon.id)
      setError(null)
      try {
        const response = await fetch('/api/coupons', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            guildId,
            couponId: coupon.id,
            action: coupon.codeVersion > 0 ? 'regenerate' : 'issue',
          }),
        })
        const body = (await response.json().catch(() => ({}))) as {
          ok?: boolean
          code?: string
          expiresAt?: string | null
          usesLeft?: number
          codeVersion?: number
          error?: string
        }
        if (!response.ok || !body.ok || typeof body.code !== 'string') {
          throw new Error(body.error ?? 'Could not create the code.')
        }
        const issued: IssuedCode = { code: body.code, expiresAt: body.expiresAt ?? null }
        setCodes((current) => ({ ...current, [coupon.id]: issued }))
        setCoupons((current) =>
          (current ?? []).map((row) =>
            row.id === coupon.id
              ? {
                  ...row,
                  status: 'active',
                  codeVersion: typeof body.codeVersion === 'number' ? body.codeVersion : row.codeVersion + 1,
                  issuedAt: row.issuedAt ?? new Date().toISOString(),
                  expiresAt: issued.expiresAt ?? row.expiresAt,
                  usesLeft: typeof body.usesLeft === 'number' ? body.usesLeft : row.usesLeft,
                }
              : row,
          ),
        )
      } catch (issueError) {
        setError(issueError instanceof Error ? issueError.message : 'Could not create the code.')
      } finally {
        setBusyId(null)
        setPending(null)
      }
    },
    [guildId],
  )

  return (
    <Card>
      <CardHeader
        title="Player Pass coupons"
        description="One coupon per paid yearly invoice · 5 passes on Team, 10 on Alliance"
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
        {(coupons ?? []).map((coupon) => {
          const revealed = codes[coupon.id]
          const maxUses = coupon.maxUses || couponMaxUses(coupon.planId)
          const canIssue = coupon.status === 'unissued' || coupon.status === 'active'
          const busy = busyId === coupon.id
          const label = coupon.codeVersion > 0 ? 'New code' : 'Get code'
          return (
            <div key={coupon.id} className="rounded-xl border border-white/[0.07] bg-white/[0.02] p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-[13px] font-medium leading-5 text-slate-100">
                  {titleCase(couponPlanLabel(coupon.planId))} ·{' '}
                  <span className="data-mono text-slate-300">{maxUses}</span> passes
                </p>
                <div className="flex items-center gap-2">
                  <Badge tone={STATUS_TONE[coupon.status]} dot>
                    {STATUS_LABEL[coupon.status]}
                  </Badge>
                  {canIssue ? (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => (coupon.codeVersion > 0 ? setPending(coupon) : issue(coupon))}
                      className={buttonClass('secondary', 'sm')}
                    >
                      {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : null}
                      {label}
                    </button>
                  ) : null}
                </div>
              </div>
              <p className="mt-2 text-[11.5px] leading-4 text-slate-400">
                <span className="data-mono text-slate-200">{coupon.usesLeft}</span> of{' '}
                <span className="data-mono text-slate-200">{maxUses}</span> uses left
                {coupon.expiresAt ? ' · expires ' + formatDate(coupon.expiresAt) : ''}
                {coupon.issuedAt ? ' · code issued ' + formatDate(coupon.issuedAt) : ''}
                {' · added ' + formatDate(coupon.createdAt)}
              </p>
              {revealed ? (
                <div className="mt-3 rounded-lg border border-emerald-400/25 bg-emerald-400/[0.05] p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <code className="data-mono text-[13px] tracking-wider text-slate-100">
                      {formatCouponCode(revealed.code)}
                    </code>
                    <CopyButton value={formatCouponCode(revealed.code)} label="Copy coupon code" />
                  </div>
                  <p className="mt-2 text-[11.5px] leading-4 text-slate-400">
                    Save it now. Only a hash is stored, so this code cannot be shown again — if it is
                    lost, replace it with a new one.
                    {revealed.expiresAt ? ' It expires ' + formatDate(revealed.expiresAt) + '.' : ''}
                  </p>
                </div>
              ) : null}
            </div>
          )
        })}
        <p className="text-[11.5px] leading-4 text-slate-500">
          Each use gives one player a month of the Player Pass, no checkout. A code works for 90 days
          after it is issued, one use per Discord user, and a refund cancels the coupon.
        </p>
      </CardBody>
      <ConfirmDialog
        open={pending !== null}
        onClose={() => setPending(null)}
        onConfirm={() => {
          if (pending) void issue(pending)
        }}
        title="Replace the coupon code?"
        description="The current code stops working immediately. Uses already spent stay spent; the new code keeps the remaining uses."
        confirmLabel="Replace code"
        tone="danger"
        loading={busyId !== null}
      />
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
          One use per Discord user per coupon, and never more than 3 gifted months in any rolling
          365 days. A coupon cannot be added on top of an active paid pass.
        </p>
      </CardBody>
    </Card>
  )
}
