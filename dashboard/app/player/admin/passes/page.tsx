import { redirect } from 'next/navigation'

/** Legacy URL: the operator tools live outside the player product at /operator. */
export default function LegacyPlayerAdminPassesPage() {
  redirect('/operator/passes')
}
