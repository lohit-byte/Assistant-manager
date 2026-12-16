import Link from 'next/link'
import { Badge, InlineCode } from '@/components/ui'
import type { HelpBlock, HelpNoteTone } from '@/lib/help'

/** Renders the tiny inline markup the guides use: backticks become code chips. */
export function RichText({ text }: { text: string }) {
  const parts = text.split(/(`[^`]+`)/g)
  return (
    <>
      {parts.map((part, index) =>
        part.length > 1 && part.startsWith('`') && part.endsWith('`') ? (
          <InlineCode key={index}>{part.slice(1, -1)}</InlineCode>
        ) : (
          <span key={index}>{part}</span>
        ),
      )}
    </>
  )
}

const NOTE_STYLES: Record<HelpNoteTone, string> = {
  info: 'border-accent-500/30 bg-accent-500/[0.06]',
  tip: 'border-sage-500/30 bg-sage-500/[0.06]',
  warning: 'border-amber-500/30 bg-amber-500/[0.06]',
}

const NOTE_LABEL: Record<HelpNoteTone, string> = {
  info: 'Note',
  tip: 'Tip',
  warning: 'Watch out',
}

const NOTE_TONE: Record<HelpNoteTone, 'blue' | 'green' | 'amber'> = {
  info: 'blue',
  tip: 'green',
  warning: 'amber',
}

const AUDIENCE_COPY = {
  everyone: 'everyone',
  staff: 'server staff',
  captain: 'team staff',
  operator: 'platform operator',
} as const

export function HelpBlockView({ block }: { block: HelpBlock }) {
  if (block.kind === 'text') {
    return (
      <p className="text-[13px] leading-6 text-slate-300">
        <RichText text={block.text} />
      </p>
    )
  }

  if (block.kind === 'list') {
    const ListTag = block.ordered ? 'ol' : 'ul'
    return (
      <ListTag
        className={`space-y-1.5 pl-5 text-[13px] leading-6 text-slate-300 ${
          block.ordered ? 'list-decimal' : 'list-disc'
        } marker:text-slate-600`}
      >
        {block.items.map((item, index) => (
          <li key={index} className="pl-1">
            <RichText text={item} />
          </li>
        ))}
      </ListTag>
    )
  }

  if (block.kind === 'commands') {
    return (
      <div className="well divide-y divide-white/[0.06] overflow-hidden rounded-sm">
        {block.items.map((command) => (
          <div
            key={command.syntax}
            className="flex flex-col gap-1 px-3 py-2.5 sm:flex-row sm:items-baseline sm:justify-between sm:gap-4"
          >
            <code className="shrink-0 font-mono text-[12px] text-slate-100">{command.syntax}</code>
            <span className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1 text-[12.5px] leading-5 text-slate-400">
              <span>{command.description}</span>
              {command.audience && command.audience !== 'everyone' ? (
                <Badge tone="slate">{AUDIENCE_COPY[command.audience]}</Badge>
              ) : null}
            </span>
          </div>
        ))}
      </div>
    )
  }

  const tone = block.tone ?? 'info'
  return (
    <div className={`rounded-sm border px-3.5 py-3 ${NOTE_STYLES[tone]}`}>
      <div className="flex items-center gap-2">
        <Badge tone={NOTE_TONE[tone]}>{block.title ?? NOTE_LABEL[tone]}</Badge>
      </div>
      <p className="mt-2 text-[12.5px] leading-6 text-slate-300">
        <RichText text={block.text} />
      </p>
    </div>
  )
}

export function HelpSectionView({ heading, blocks }: { heading: string; blocks: HelpBlock[] }) {
  return (
    <section className="scroll-mt-24" id={slugify(heading)}>
      <h2 className="text-[16px] font-medium leading-6 tracking-tight text-slate-50">{heading}</h2>
      <div className="mt-3 space-y-4">
        {blocks.map((block, index) => (
          <HelpBlockView key={index} block={block} />
        ))}
      </div>
    </section>
  )
}

export function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
}

/** The contact row every help surface ends with. */
export function SupportContact({ className = '' }: { className?: string }) {
  return (
    <div className={`surface flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between ${className}`}>
      <div>
        <p className="text-[13px] font-medium text-slate-100">Still stuck?</p>
        <p className="mt-0.5 text-[12.5px] leading-5 text-slate-400">
          Send the server name, what you expected and what happened.
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <a className="btn-elevated btn-press rounded-sm border px-3 py-1.5 text-[12px] text-slate-200" href="mailto:warbot.support@gmail.com">
          warbot.support@gmail.com
        </a>
        <span className="text-[12px] text-slate-500">
          or Discord <span className="font-mono text-slate-300">lohit2884</span>
        </span>
      </div>
    </div>
  )
}
