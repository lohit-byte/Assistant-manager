import GuildShell from '@/components/guild-shell'

export default async function DashboardLayout({
  children,
  params,
}: {
  children: React.ReactNode
  params: Promise<{ guildId: string }>
}) {
  const { guildId } = await params
  return (
    <GuildShell key={guildId} guildId={guildId}>
      {children}
    </GuildShell>
  )
}
