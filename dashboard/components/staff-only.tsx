'use client'

import { Card, CardBody } from '@/components/ui'

/**
 * Shown instead of staff-only pages (setup, aliases, billing, maze) when the viewer is not
 * server staff. Team captains manage only their own team's war channel; read-only alias
 * members can view the snapshot but change nothing.
 */
export function StaffOnlyPanel({ area }: { area: string }) {
  return (
    <div className="max-w-xl">
      <Card>
        <CardBody className="py-8">
          <p className="text-[13.5px] font-medium text-slate-200">Staff only</p>
          <p className="mt-2 text-[12.5px] leading-5 text-slate-500">
            {area} is limited to server staff. Team captains manage only their own team’s war
            channel.
          </p>
          <p className="mt-3 text-[12px] leading-5 text-slate-500">
            Ask a server manager for the staff role, or use Switch server in the sidebar.
          </p>
        </CardBody>
      </Card>
    </div>
  )
}
