'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'
import { readLastServer, serverConsoleHref, type LastServer } from '@/lib/last-server'

/** Footer link that opens the server the user last worked in, not the picker. */
export default function ConsoleLink({
  className,
  children,
}: {
  className?: string
  children: React.ReactNode
}) {
  const [server, setServer] = useState<LastServer | null>(null)

  useEffect(() => {
    setServer(readLastServer())
  }, [])

  return (
    <Link href={serverConsoleHref(server)} className={className}>
      {children}
    </Link>
  )
}
