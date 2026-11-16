'use client'

import { useEffect, useState } from 'react'
import { formatDate, formatDateTime } from '@/lib/format'

/**
 * Renders a date only after mount so server-rendered HTML never bakes in the
 * server timezone. The visitor always sees their local time.
 */
export default function LocalDate({
  value,
  mode = 'date',
}: {
  value: string | Date | null | undefined
  mode?: 'date' | 'dateTime'
}) {
  const [text, setText] = useState<string | null>(null)

  useEffect(() => {
    setText(mode === 'date' ? formatDate(value) : formatDateTime(value))
  }, [value, mode])

  return <span suppressHydrationWarning>{text ?? '…'}</span>
}
