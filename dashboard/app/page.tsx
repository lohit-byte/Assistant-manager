import { redirect } from 'next/navigation'
import Landing from '@/components/landing'
import { createClient } from '@/lib/supabase/server'

export const dynamic = 'force-dynamic'

export default async function HomePage() {
  const supabase = createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()

  // Signed-in visitors are routed by /choose: staff get the two-door chooser,
  // everyone else is sent to the Player Hub.
  if (user) redirect('/choose')

  return <Landing />
}
