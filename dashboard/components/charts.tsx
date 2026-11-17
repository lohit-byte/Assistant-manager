/**
 * The chart kit: pure SVG, no chart library, no client-only measurement.
 *
 * Rules this file follows (see docs/design/dashboard-ui-kit.md § components/charts.tsx):
 * - Paint comes only from CSS-variable-backed tokens (`rgb(var(--c-*))`), never a raw hex,
 *   so both the dark board and the warm-paper light theme work without a second palette.
 * - Text is HTML, not SVG: the shape layer uses `preserveAspectRatio="none"` so bars and
 *   lines stretch to the container, while ticks, category labels and values stay at a real
 *   10–11px in HTML. That is the only way to keep axis text readable at every width.
 * - No animation loops. The only transitions are colour/opacity/width, all neutralised by
 *   the global `prefers-reduced-motion: reduce` rule in app/globals.css, so no `matchMedia`
 *   or `'use client'` directive is needed here.
 * - Every chart is `role="img"` with the caller's `ariaLabel`, plus a visually-hidden text
 *   summary. Empty data gets a quiet inline message instead of an axis with no bars.
 */
import type { ReactElement, ReactNode } from 'react'
import { cn } from '@/lib/format'

export type Tone = 'purple' | 'green' | 'red' | 'amber' | 'blue' | 'slate'

export type ChartDatum = { label: string; value: number; sublabel?: string }

/* SVG paint strings. All of these resolve through the theme tokens. */
const FILL: Record<Tone, string> = {
  purple: 'rgb(var(--c-accent-500))',
  green: 'rgb(var(--c-sage-500))',
  red: 'rgb(var(--c-danger-500))',
  amber: 'rgb(var(--c-warn-500))',
  blue: 'rgb(var(--c-steel-500))',
  slate: 'rgb(var(--c-slate-500))',
}

/* HTML swatches for legends and dots. */
const BG: Record<Tone, string> = {
  purple: 'bg-accent-500',
  green: 'bg-sage-500',
  red: 'bg-danger-500',
  amber: 'bg-warn-500',
  blue: 'bg-steel-500',
  slate: 'bg-slate-500',
}

const GRID_STROKE = 'rgb(var(--c-white) / 0.10)'
const AXIS_STROKE = 'rgb(var(--c-white) / 0.16)'
const GHOST_FILL = 'rgb(var(--c-white) / 0.18)'
const HIGHLIGHT_FILL = 'rgb(var(--c-accent-500))'
const TRACK_FILL = 'bg-white/[0.06]'

/* Cap on category labels so ticks thin out instead of colliding. */
const MAX_X_LABELS = 8

/* -------------------------------------------------------------------------- */
/* Numbers                                                                    */
/* -------------------------------------------------------------------------- */

function tidy(value: number): string {
  const rounded = Math.round(value * 10) / 10
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1)
}

/** Deterministic default formatting: no locale-dependent output, so no hydration drift. */
function defaultFormat(value: number): string {
  const absolute = Math.abs(value)
  if (absolute >= 1_000_000) return `${tidy(value / 1_000_000)}M`
  if (absolute >= 1_000) return `${tidy(value / 1_000)}k`
  return tidy(value)
}

/** Round a number up to a clean axis step (1, 2, 2.5 or 5 × a power of ten). */
function niceStep(raw: number): number {
  if (!(raw > 0)) return 1
  const exponent = Math.floor(Math.log10(raw))
  const magnitude = Math.pow(10, exponent)
  const normalised = raw / magnitude
  const step = normalised <= 1 ? 1 : normalised <= 2 ? 2 : normalised <= 2.5 ? 2.5 : normalised <= 5 ? 5 : 10
  return step * magnitude
}

/** Smallest clean axis maximum that covers `value`. Exportable so pages can share the scale. */
export function niceMax(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 1
  const step = niceStep(value / 4)
  return Math.ceil(value / step) * step
}

function isNiceStep(step: number): boolean {
  if (!(step > 0)) return false
  const magnitude = Math.pow(10, Math.floor(Math.log10(step)))
  const normalised = step / magnitude
  return [1, 2, 2.5, 5].some((nice) => Math.abs(normalised - nice) < 1e-9)
}

/**
 * Tick values for an axis of height `max`, ascending from 0. The last tick is always
 * exactly `max`, so grid lines and their labels line up with the top of the plot.
 */
function axisTicks(max: number): number[] {
  if (!(max > 0)) return [0, 1]
  if (Number.isInteger(max) && max <= 4) {
    return Array.from({ length: max + 1 }, (_, index) => index)
  }
  for (let count = 2; count <= 6; count += 1) {
    const step = max / count
    if (Math.abs(count - 4) <= 1 && isNiceStep(step)) {
      return Array.from({ length: count + 1 }, (_, index) => index * step)
    }
  }
  /* Arbitrary caller-supplied maxima: split evenly rather than print off-axis labels. */
  return Array.from({ length: 5 }, (_, index) => (max * index) / 4)
}

/** Category indexes that get a printed label; the rest are thinned, never truncated. */
function labelIndexes(length: number): number[] {
  if (length <= 0) return []
  if (length <= MAX_X_LABELS) return Array.from({ length }, (_, index) => index)
  const step = Math.ceil(length / MAX_X_LABELS)
  const indexes: number[] = []
  for (let index = 0; index < length; index += step) indexes.push(index)
  return indexes
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000
}

function safeValues(values: number[]): number[] {
  return values.map((value) => (Number.isFinite(value) ? Math.max(0, value) : 0))
}

function peakOf(values: number[]): number {
  return values.reduce((top, value) => (value > top ? value : top), 0)
}

function totalOf(values: number[]): number {
  return values.reduce((sum, value) => sum + value, 0)
}

function barFill(index: number, tone: Tone, highlightIndex?: number): string {
  if (highlightIndex === undefined) return FILL[tone]
  return index === highlightIndex ? HIGHLIGHT_FILL : GHOST_FILL
}

/* -------------------------------------------------------------------------- */
/* Shared chart chrome                                                        */
/* -------------------------------------------------------------------------- */

function ValueAxis({
  max,
  height,
  format,
}: {
  max: number
  height: number
  format: (value: number) => string
}): ReactElement {
  const ticks = axisTicks(max)
  return (
    <div className="relative w-9 shrink-0" style={{ height }} aria-hidden="true">
      {ticks.map((tick, index) => (
        <span
          key={`${tick}-${index}`}
          className="absolute right-0 -translate-y-1/2 data-mono text-[10px] leading-none text-slate-500"
          style={{ top: `${(1 - tick / max) * 100}%` }}
        >
          {format(tick)}
        </span>
      ))}
    </div>
  )
}

function GridLines({ max, showGrid }: { max: number; showGrid: boolean }): ReactElement {
  if (!showGrid) return <></>
  return (
    <>
      {axisTicks(max).map((tick, index) =>
        tick <= 0 ? null : (
          <line
            key={`${tick}-${index}`}
            x1={0}
            x2={100}
            y1={100 - (tick / max) * 100}
            y2={100 - (tick / max) * 100}
            stroke={GRID_STROKE}
            strokeWidth={1}
            vectorEffect="non-scaling-stroke"
          />
        ),
      )}
    </>
  )
}

function CategoryAxis({
  data,
  left,
}: {
  data: ChartDatum[]
  left: (index: number) => number
}): ReactElement {
  return (
    <div className="relative mt-1.5 h-4 overflow-visible" aria-hidden="true">
      {labelIndexes(data.length).map((index) => (
        <span
          key={`${data[index].label}-${index}`}
          className="absolute top-0 -translate-x-1/2 whitespace-nowrap text-[10px] leading-none text-slate-500"
          style={{ left: `${left(index)}%` }}
        >
          {data[index].label}
        </span>
      ))}
    </div>
  )
}

function ChartEmpty({
  ariaLabel,
  height,
}: {
  ariaLabel: string
  height?: number
}): ReactElement {
  return (
    <div
      role="img"
      aria-label={`${ariaLabel}. No data in this range.`}
      className="flex w-full items-center justify-center text-[11.5px] text-slate-500"
      style={height ? { height } : undefined}
    >
      No data in this range
    </div>
  )
}

/* -------------------------------------------------------------------------- */
/* ChartFrame                                                                 */
/* -------------------------------------------------------------------------- */

/** Card wrapper with title / summary / range selector slot. No chart-specific chrome. */
export function ChartFrame({
  title,
  description,
  summary,
  action,
  footer,
  children,
  className,
}: {
  title: string
  description?: string
  summary?: ReactNode
  action?: ReactNode
  footer?: ReactNode
  children: ReactNode
  className?: string
}): ReactElement {
  return (
    <div className={cn('surface', className)}>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2.5 border-b border-white/[0.07] px-5 py-3.5">
        <div className="min-w-0">
          <h2 className="text-[13.5px] font-medium leading-5 text-slate-100">{title}</h2>
          {description ? (
            <p className="mt-0.5 text-[12.5px] leading-5 text-slate-500">{description}</p>
          ) : null}
          {summary ? <div className="mt-1 text-[11.5px] leading-4 text-slate-500">{summary}</div> : null}
        </div>
        {action ? <div className="flex shrink-0 items-center">{action}</div> : null}
      </div>
      <div className="px-5 py-4">{children}</div>
      {footer ? (
        <div className="border-t border-white/[0.07] px-5 py-2.5 text-[11.5px] leading-4 text-slate-500">
          {footer}
        </div>
      ) : null}
    </div>
  )
}

/* -------------------------------------------------------------------------- */
/* BarChart                                                                   */
/* -------------------------------------------------------------------------- */

/** Vertical bars. Grid lines + value axis + per-bar hover title. */
export function BarChart({
  data,
  height = 160,
  tone = 'purple',
  max,
  valueFormat,
  highlightIndex,
  showGrid = true,
  showValues = false,
  ariaLabel,
}: {
  data: ChartDatum[]
  height?: number
  tone?: Tone
  max?: number
  valueFormat?: (value: number) => string
  highlightIndex?: number
  showGrid?: boolean
  showValues?: boolean
  ariaLabel: string
}): ReactElement {
  const format = valueFormat ?? defaultFormat
  const values = safeValues(data.map((datum) => datum.value))
  const peak = peakOf(values)
  const total = totalOf(values)

  if (data.length === 0 || peak <= 0) return <ChartEmpty ariaLabel={ariaLabel} height={height} />

  const axisMax = max !== undefined && max > 0 ? max : niceMax(peak)
  const peakLabel = data[values.indexOf(peak)]?.label
  const summary = `Total ${format(total)} · Peak ${format(peak)}${peakLabel ? ` at ${peakLabel}` : ''}`
  const srSummary = `Bar chart with ${data.length} points. Total ${format(total)}. Highest ${format(peak)}${peakLabel ? ` at ${peakLabel}` : ''}.`
  const slot = 100 / data.length
  const barWidth = slot * 0.62

  return (
    <div className="w-full">
      <div role="img" aria-label={ariaLabel}>
        <div className="flex gap-2">
          <ValueAxis max={axisMax} height={height} format={format} />
          <div className="min-w-0 flex-1">
            <div className="relative" style={{ height }}>
              <svg
                width="100%"
                height="100%"
                viewBox="0 0 100 100"
                preserveAspectRatio="none"
                className="block overflow-visible"
                aria-hidden="true"
              >
                <GridLines max={axisMax} showGrid={showGrid} />
                {data.map((datum, index) => {
                  const value = values[index]
                  const barHeight = (value / axisMax) * 100
                  return (
                    <rect
                      key={`${datum.label}-${index}`}
                      x={index * slot + (slot - barWidth) / 2}
                      y={100 - barHeight}
                      width={barWidth}
                      height={Math.max(barHeight, value > 0 ? 0.75 : 0)}
                      fill={barFill(index, tone, highlightIndex)}
                      className="transition-opacity duration-150 hover:opacity-80"
                    >
                      <title>
                        {`${datum.label}${datum.sublabel ? ` · ${datum.sublabel}` : ''}: ${format(value)}`}
                      </title>
                    </rect>
                  )
                })}
                <line
                  x1={0}
                  x2={100}
                  y1={100}
                  y2={100}
                  stroke={AXIS_STROKE}
                  strokeWidth={1}
                  vectorEffect="non-scaling-stroke"
                />
              </svg>
              {showValues ? (
                <div className="pointer-events-none absolute inset-0 flex items-end">
                  {values.map((value, index) => (
                    <div
                      key={`${data[index].label}-${index}`}
                      className="relative flex flex-1 items-end justify-center"
                      style={{ height: `${(value / axisMax) * 100}%` }}
                    >
                      <span className="absolute -top-3 data-mono text-[10px] leading-none text-slate-400">
                        {format(value)}
                      </span>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
            <CategoryAxis data={data} left={(index) => ((index + 0.5) / data.length) * 100} />
          </div>
        </div>
      </div>
      <p className="sr-only">{srSummary}</p>
      <p className="mt-2 text-[10.5px] leading-4 text-slate-500">
        Total <span className="data-mono text-slate-400">{format(total)}</span> · Peak{' '}
        <span className="data-mono text-slate-400">{format(peak)}</span>
        {peakLabel ? (
          <>
            {' '}
            at <span className="text-slate-400">{peakLabel}</span>
          </>
        ) : null}
      </p>
    </div>
  )
}

/* -------------------------------------------------------------------------- */
/* LineChart                                                                  */
/* -------------------------------------------------------------------------- */

function linePath(values: number[], max: number, count: number): string {
  return values
    .map((value, index) => {
      const x = count > 1 ? (index / (count - 1)) * 100 : 50
      const y = 100 - (value / max) * 100
      return `${index === 0 ? 'M' : 'L'}${round(x)},${round(y)}`
    })
    .join(' ')
}

function areaPath(values: number[], max: number, count: number): string {
  if (values.length < 2 || count < 2) return ''
  const points = values.map((value, index) => {
    const x = (index / (count - 1)) * 100
    const y = 100 - (value / max) * 100
    return `${round(x)},${round(y)}`
  })
  const lastX = ((values.length - 1) / (count - 1)) * 100
  return `M${points[0].split(',')[0]},100 L${points.join(' L')} L${round(lastX)},100 Z`
}

/** Single line, or 2–3 series. Dots optional, area wash optional. */
export function LineChart({
  data,
  series,
  height = 160,
  tone = 'purple',
  showGrid = true,
  showDots = false,
  valueFormat,
  ariaLabel,
}: {
  data: ChartDatum[]
  series?: { name: string; values: number[]; tone: Tone }[]
  height?: number
  tone?: Tone
  showGrid?: boolean
  showDots?: boolean
  valueFormat?: (value: number) => string
  ariaLabel: string
}): ReactElement {
  const format = valueFormat ?? defaultFormat
  const seriesList = (
    series && series.length > 0 ? series : [{ name: 'Value', values: data.map((datum) => datum.value), tone }]
  ).map((entry) => ({ ...entry, values: safeValues(entry.values) }))
  const count = Math.max(data.length, ...seriesList.map((entry) => entry.values.length))
  const peak = Math.max(...seriesList.map((entry) => peakOf(entry.values)), 0)

  if (data.length === 0 || peak <= 0) return <ChartEmpty ariaLabel={ariaLabel} height={height} />

  const axisMax = niceMax(peak)
  const primary = seriesList[0]
  const latest = primary.values[primary.values.length - 1] ?? 0
  const xPercent = (index: number) => (count > 1 ? (index / (count - 1)) * 100 : 50)
  const seriesBreakdown =
    seriesList.length > 1
      ? ` ${seriesList
          .map((entry) => `${entry.name} latest ${format(entry.values[entry.values.length - 1] ?? 0)}`)
          .join(', ')}.`
      : ''
  const srSummary = `${
    seriesList.length > 1 ? `Line chart with ${seriesList.length} series` : 'Line chart'
  } over ${data.length} points. Peak ${format(peak)}. Latest ${format(latest)}.${seriesBreakdown}`

  return (
    <div className="w-full">
      {seriesList.length > 1 ? (
        <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1">
          {seriesList.map((entry, index) => (
            <span
              key={`${entry.name}-${index}`}
              className="flex items-center gap-1.5 text-[10.5px] leading-4 text-slate-500"
            >
              <span aria-hidden="true" className={cn('h-1.5 w-1.5 shrink-0', BG[entry.tone])} />
              {entry.name}
            </span>
          ))}
        </div>
      ) : null}
      <div role="img" aria-label={ariaLabel}>
        <div className="flex gap-2">
          <ValueAxis max={axisMax} height={height} format={format} />
          <div className="min-w-0 flex-1">
            <div className="relative" style={{ height }}>
              <svg
                width="100%"
                height="100%"
                viewBox="0 0 100 100"
                preserveAspectRatio="none"
                className="block overflow-visible"
                aria-hidden="true"
              >
                <GridLines max={axisMax} showGrid={showGrid} />
                {seriesList.map((entry, index) => {
                  const area = seriesList.length === 1 ? areaPath(entry.values, axisMax, count) : ''
                  return (
                    <g key={`${entry.name}-${index}`}>
                      {area ? <path d={area} fill={FILL[entry.tone]} opacity={0.1} /> : null}
                      <path
                        d={linePath(entry.values, axisMax, count)}
                        fill="none"
                        stroke={FILL[entry.tone]}
                        strokeWidth={2}
                        strokeLinejoin="round"
                        strokeLinecap="round"
                        vectorEffect="non-scaling-stroke"
                      />
                    </g>
                  )
                })}
                <line
                  x1={0}
                  x2={100}
                  y1={100}
                  y2={100}
                  stroke={AXIS_STROKE}
                  strokeWidth={1}
                  vectorEffect="non-scaling-stroke"
                />
              </svg>
              {showDots ? (
                <div className="pointer-events-none absolute inset-0" aria-hidden="true">
                  {seriesList.map((entry, seriesIndex) =>
                    entry.values.map((value, index) => (
                      <span
                        key={`${seriesIndex}-${index}`}
                        className={cn(
                          'absolute h-[3px] w-[3px] -translate-x-1/2 translate-y-1/2',
                          BG[entry.tone],
                        )}
                        style={{
                          left: `${xPercent(index)}%`,
                          bottom: `${(value / axisMax) * 100}%`,
                        }}
                      />
                    )),
                  )}
                </div>
              ) : null}
            </div>
            <CategoryAxis data={data} left={xPercent} />
          </div>
        </div>
      </div>
      <p className="sr-only">{srSummary}</p>
      <p className="mt-2 text-[10.5px] leading-4 text-slate-500">
        {seriesList.length > 1 ? `${seriesList.length} series · ` : null}
        Latest <span className="data-mono text-slate-400">{format(latest)}</span> · Peak{' '}
        <span className="data-mono text-slate-400">{format(peak)}</span>
      </p>
    </div>
  )
}

/* -------------------------------------------------------------------------- */
/* Sparkline                                                                  */
/* -------------------------------------------------------------------------- */

/** Inline trend for a Stat card. No axes, no labels. */
export function Sparkline({
  values,
  tone = 'purple',
  width = 96,
  height = 28,
  ariaLabel = 'Trend',
}: {
  values: number[]
  tone?: Tone
  width?: number
  height?: number
  ariaLabel?: string
}): ReactElement {
  const points = values.filter((value) => Number.isFinite(value))
  const peak = peakOf(points)

  if (points.length === 0 || peak <= 0) {
    return (
      <>
        <span role="img" aria-label={`${ariaLabel}. No data in this range.`} className="inline-flex items-center text-[10px] leading-none text-slate-600">
          —
        </span>
        <span className="sr-only">{`${ariaLabel}. No data in this range.`}</span>
      </>
    )
  }

  const low = points.reduce((bottom, value) => (value < bottom ? value : bottom), points[0])
  const range = peak - low
  const pad = 2
  const x = (index: number) => (points.length > 1 ? pad + (index / (points.length - 1)) * (width - pad * 2) : width / 2)
  const y = (value: number) =>
    range > 0 ? pad + (1 - (value - low) / range) * (height - pad * 2) : height / 2
  const path = points
    .map((value, index) => `${index === 0 ? 'M' : 'L'}${round(x(index))},${round(y(value))}`)
    .join(' ')
  const lastX = x(points.length - 1)
  const lastY = y(points[points.length - 1])
  const first = points[0]
  const last = points[points.length - 1]

  return (
    <>
      <span role="img" aria-label={ariaLabel} className="inline-flex">
        <svg
          width={width}
          height={height}
          viewBox={`0 0 ${width} ${height}`}
          className="block overflow-visible"
          aria-hidden="true"
        >
          <path
            d={path}
            fill="none"
            stroke={FILL[tone]}
            strokeWidth={1.5}
            strokeLinejoin="round"
            strokeLinecap="round"
          />
          <circle cx={lastX} cy={lastY} r={1.75} fill={FILL[tone]} />
        </svg>
      </span>
      <span className="sr-only">{`${ariaLabel}: ${points.length} points, from ${defaultFormat(first)} to ${defaultFormat(last)}.`}</span>
    </>
  )
}

/* -------------------------------------------------------------------------- */
/* BreakdownBar                                                               */
/* -------------------------------------------------------------------------- */

/** Horizontal stacked bar with a legend. For composition (done / partial / missing). */
export function BreakdownBar({
  segments,
  showLegend = true,
  ariaLabel,
}: {
  segments: { label: string; value: number; tone: Tone }[]
  showLegend?: boolean
  ariaLabel: string
}): ReactElement {
  const safeSegments = segments.map((segment) => ({
    ...segment,
    value: Number.isFinite(segment.value) ? Math.max(0, segment.value) : 0,
  }))
  const total = totalOf(safeSegments.map((segment) => segment.value))

  if (total <= 0) {
    return (
      <div className="w-full">
        <ChartEmpty ariaLabel={ariaLabel} />
      </div>
    )
  }

  const srSummary = safeSegments
    .map(
      (segment) =>
        `${segment.label} ${defaultFormat(segment.value)} (${Math.round((segment.value / total) * 100)}%)`,
    )
    .join(', ')

  return (
    <div className="w-full">
      <div
        role="img"
        aria-label={ariaLabel}
        className={cn('flex h-2 w-full overflow-hidden rounded-[2px]', TRACK_FILL)}
      >
        {safeSegments.map((segment, index) =>
          segment.value > 0 ? (
            <div
              key={`${segment.label}-${index}`}
              className={cn('h-full transition-[width] duration-200', BG[segment.tone])}
              style={{ width: `${(segment.value / total) * 100}%` }}
              title={`${segment.label}: ${defaultFormat(segment.value)} (${Math.round((segment.value / total) * 100)}%)`}
            />
          ) : null,
        )}
      </div>
      {showLegend ? (
        <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
          {safeSegments.map((segment, index) => (
            <li
              key={`${segment.label}-${index}`}
              className="flex items-baseline gap-1.5 text-[10.5px] leading-4 text-slate-500"
            >
              <span aria-hidden="true" className={cn('h-1.5 w-1.5 shrink-0', BG[segment.tone])} />
              <span>{segment.label}</span>
              <span className="data-mono text-slate-300">{defaultFormat(segment.value)}</span>
              <span className="data-mono text-[10px] text-slate-500">
                {Math.round((segment.value / total) * 100)}%
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      <p className="sr-only">{srSummary}</p>
    </div>
  )
}

/* -------------------------------------------------------------------------- */
/* RangeTabs                                                                  */
/* -------------------------------------------------------------------------- */

/** Date/range selector for a chart. Small, tab-rail styled. */
export function RangeTabs({
  options,
  value,
  onChange,
  ariaLabel,
}: {
  options: { id: string; label: string }[]
  value: string
  onChange: (id: string) => void
  ariaLabel: string
}): ReactElement {
  return (
    <div role="group" aria-label={ariaLabel} className="tab-rail w-fit">
      {options.map((option) => {
        const active = option.id === value
        return (
          <button
            key={option.id}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(option.id)}
            className={cn('tab-item', active && 'text-slate-100')}
          >
            {option.label}
            {active ? (
              <span aria-hidden="true" className="absolute inset-x-2 -bottom-px h-0.5 bg-accent-500" />
            ) : null}
          </button>
        )
      })}
    </div>
  )
}
