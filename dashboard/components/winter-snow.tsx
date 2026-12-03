'use client'

import { useEffect, useRef, useState } from 'react'
import { usePathname } from 'next/navigation'
import { readSnowPreference, subscribeSnowPreference } from '@/lib/snow'

/** Data-heavy routes get a calmer layer: counts and timing win over atmosphere. */
const HEAVY = /^\/dashboard\/[^/]+\/(war|race|maze|aliases|setup)(\/|$)/

type F = { x: number; y: number; vx: number; vy: number; a: number; s: number }

const rnd = Math.random

/** Pre-render soft snow sprites once; frames only drawImage them. */
function sprite(radius: number, color: string, soft: boolean, edge?: string): HTMLCanvasElement {
  const pad = Math.ceil(radius * 3)
  const cv = document.createElement('canvas')
  const g = cv.getContext('2d')!
  cv.width = cv.height = pad * 2
  const grad = g.createRadialGradient(pad, pad, 0, pad, pad, pad)
  grad.addColorStop(0, color)
  grad.addColorStop(soft ? 0.25 : 0.55, color)
  if (edge) grad.addColorStop(0.82, edge)
  grad.addColorStop(1, 'transparent')
  g.fillStyle = grad
  g.beginPath()
  g.arc(pad, pad, pad, 0, 7)
  g.fill()
  return cv
}

export default function WinterSnow() {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const pathname = usePathname()
  // Reduced-motion users get static CSS dust instead of the canvas, only while snow is on.
  const [dust, setDust] = useState(false)
  // Frost light theme uses brighter flakes with a cool edge; dark stays warm.
  const [light, setLight] = useState(false)

  useEffect(() => {
    const el = document.documentElement
    const sync = () => setLight(el.dataset.theme === 'light')
    sync()
    const mo = new MutationObserver(sync)
    mo.observe(el, { attributes: true, attributeFilter: ['data-theme'] })
    return () => mo.disconnect()
  }, [])

  useEffect(() => {
    const mq = matchMedia('(prefers-reduced-motion: reduce)')
    const sync = () => setDust(mq.matches && readSnowPreference() === 'on')
    sync()
    mq.addEventListener('change', sync)
    const unsubscribe = subscribeSnowPreference(sync)
    return () => {
      mq.removeEventListener('change', sync)
      unsubscribe()
    }
  }, [])

  useEffect(() => {
    const canvas = canvasRef.current
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx) return
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
      // Static CSS layer takes over; make sure no stale animation frame remains.
      ctx.clearRect(0, 0, canvas.width, canvas.height)
      return
    }

    // Dark flakes take the warm token colour; frost flakes are white with a cool edge.
    const snow = getComputedStyle(canvas).color
    const far = light ? sprite(3, '#f2fbff', true, 'rgba(92,148,176,0.9)') : sprite(3, snow, true)
    const near = light ? sprite(6, '#ffffff', false, 'rgba(84,140,168,0.85)') : sprite(6, snow, false)
    const heavy = HEAVY.test(pathname) || pathname.startsWith('/operator')
    const count = heavy ? 11 : light ? (innerWidth <= 768 ? 20 : 40) : innerWidth <= 768 ? 25 : 60
    const bokehCount = heavy ? 0 : light ? (innerWidth <= 768 ? 2 : 4) : innerWidth <= 768 ? 3 : 5

    let w = 0
    let h = 0
    let raf = 0
    let idle = 0
    let timer = 0
    let resizeTimer = 0
    let last = 0
    let on = readSnowPreference() === 'on'
    let flakes: F[] = []

    const paint = (f: F, sp: HTMLCanvasElement) => {
      ctx.globalAlpha = f.a
      ctx.drawImage(sp, f.x - f.s / 2, f.y - f.s / 2, f.s, f.s)
    }
    const clear = () => ctx.clearRect(0, 0, w, h)

    const flake = (b: boolean): F => {
      const d = rnd()
      return {
        x: rnd() * w,
        y: rnd() * h,
        vx: (rnd() - 0.5) * (b ? 5 : 10),
        vy: b ? 3 + rnd() * 5 : 8 + d * 22,
        // Frost flakes need a stronger cool rim and a touch more opacity: white on
        // white would read as static even while the canvas is animating.
        a: b ? (light ? 0.08 + rnd() * 0.08 : 0.06 + rnd() * 0.07) : light ? 0.45 + rnd() * 0.45 : 0.25 + rnd() * 0.55,
        s: b ? 36 + rnd() * 34 : light ? 1.8 + d * 3.4 : 1 + d * 3,
      }
    }

    const resize = () => {
      w = innerWidth
      h = innerHeight
      const dpr = Math.min(devicePixelRatio || 1, 1.75)
      canvas.width = Math.round(w * dpr)
      canvas.height = Math.round(h * dpr)
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      flakes = Array.from({ length: count + bokehCount }, (_, i) => flake(i >= count))
    }

    const tick = (now: number) => {
      raf = requestAnimationFrame(tick)
      if (now - last < 33) return // ~30fps cap
      const dt = Math.min((now - last) / 1000, 0.06)
      last = now
      clear()
      for (const f of flakes) {
        f.y += f.vy * dt
        f.x += f.vx * dt
        if (f.y > h + 40) {
          f.y = -40
          f.x = rnd() * w
        }
        if (f.s > 20) paint(f, far)
        else {
          if (f.x < -6) f.x = w + 6
          else if (f.x > w + 6) f.x = -6
          paint(f, f.s < 2.5 ? far : near)
        }
      }
      ctx.globalAlpha = 1
    }

    const stop = () => {
      cancelAnimationFrame(raf)
      raf = 0
    }

    const start = () => {
      if (!on) return
      if (!w) resize()
      if (raf) return
      last = 0
      raf = requestAnimationFrame(tick)
    }

    const onVisibility = () => {
      if (document.hidden) stop()
      else start()
    }

    const onResize = () => {
      clearTimeout(resizeTimer)
      resizeTimer = window.setTimeout(() => {
        resize()
        if (!on) clear()
        else start()
      }, 150)
    }

    const unsubscribe = subscribeSnowPreference((next) => {
      on = next === 'on'
      if (on) start()
      else {
        stop()
        clear()
      }
    })

    document.addEventListener('visibilitychange', onVisibility)
    addEventListener('resize', onResize)

    // Never block hydration: idle after first paint, with a timeout fallback.
    const ric = window.requestIdleCallback
    if (ric) idle = ric(start, { timeout: 600 })
    else timer = window.setTimeout(start, 250)

    return () => {
      stop()
      unsubscribe()
      document.removeEventListener('visibilitychange', onVisibility)
      removeEventListener('resize', onResize)
      if (idle) cancelIdleCallback(idle)

      clearTimeout(timer)
      clearTimeout(resizeTimer)
    }
  }, [pathname, dust, light])

  return (
    <>
      <canvas
        ref={canvasRef}
        aria-hidden
        className="pointer-events-none fixed inset-0 z-0 h-full w-full text-slate-400"
      />
      {dust && (
        <div
          aria-hidden
          className={`pointer-events-none fixed inset-0 z-0 opacity-40 [background-image:radial-gradient(circle,currentColor_1px,transparent_1.8px),radial-gradient(circle,currentColor_1px,transparent_1.8px)] [background-size:340px_300px,520px_460px] [background-position:0_0,170px_140px]${light ? '' : ' text-slate-400'}`}
        style={light ? { color: 'var(--snow-dust)' } : undefined}
        />
      )}
    </>
  )
}
