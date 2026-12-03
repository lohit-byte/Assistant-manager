import { NextResponse } from 'next/server'
import { getDiscordUserId } from '@/lib/discord'
import { listGuildPassCoupons } from '@/lib/coupons'
import { createClient, createServiceClient } from '@/lib/supabase/server'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * Coupons of one server for the Billing page.
 *
 * Only the owner and admins (the same staff check the checkout routes use) can
 * read the code again; the buyer purchases through this page and is staff, so
 * they see it there too. Nothing is returned to a signed-out or unrelated user.
 */
export async function GET(request: Request) {
  try {
    const guildId = new URL(request.url).searchParams.get('guildId') ?? ''
    if (!/^\d+$/.test(guildId)) {
      return NextResponse.json({ error: 'Invalid request.' }, { status: 400 })
    }

    const supabase = createClient()
    const {
      data: { user },
    } = await supabase.auth.getUser()
    const discordId = getDiscordUserId(user)
    if (!discordId) {
      return NextResponse.json({ error: 'Sign in with Discord first.' }, { status: 401 })
    }

    const service = createServiceClient()
    const { data: member, error: memberError } = await service
      .from('guild_members')
      .select('is_staff')
      .eq('guild_id', guildId)
      .eq('discord_id', discordId)
      .maybeSingle()
    if (memberError) {
      console.error('Could not check guild staff for coupons:', memberError.message)
      return NextResponse.json({ error: 'Could not verify server access. Try again.' }, { status: 500 })
    }
    if (!member?.is_staff) {
      return NextResponse.json(
        { error: 'You need the Manage Server permission in that server to see its coupons.' },
        { status: 403 },
      )
    }

    const coupons = await listGuildPassCoupons(service, guildId)
    return NextResponse.json({ coupons })
  } catch (error) {
    console.error('Coupon list failed:', error instanceof Error ? error.message : error)
    return NextResponse.json({ error: 'Could not load the coupons. Try again.' }, { status: 500 })
  }
}