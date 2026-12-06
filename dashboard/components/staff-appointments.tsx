'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { Save, Trash2, UserRound, X } from 'lucide-react'
import {
  Alert,
  Badge,
  Button,
  Card,
  CardBody,
  CardHeader,
  EmptyState,
  Field,
  Select,
  Spinner,
  TextInput,
} from '@/components/ui'
import {
  appointGuildStaff,
  listGuildStaff,
  removeGuildStaff,
  updateGuildStaff,
} from '@/lib/data'
import {
  defaultFeaturesFor,
  FEATURES,
  FEATURE_HINTS,
  FEATURE_LABELS,
  normalizeFeatureList,
  STAFF_TIERS,
  STAFF_TIER_HINTS,
  STAFF_TIER_LABELS,
  validateAppointmentInput,
  type Feature,
  type GuildStaffMember,
  type StaffTier,
} from '@/lib/permissions'
import { useToast } from '@/lib/toast'
import type { Alias } from '@/lib/types'

export interface StaffAppointmentsProps {
  guildId: string
  /** The guild's alias list; the membership source for every appointment. */
  aliases: Alias[]
}

interface FormState {
  /** Null while creating; the Discord id being edited otherwise. */
  discordId: string | null
  aliasName: string
  tier: StaffTier
  features: Feature[]
}

const EMPTY_FORM: FormState = {
  discordId: null,
  aliasName: '',
  tier: 'staff',
  features: defaultFeaturesFor('staff'),
}

/**
 * Server setup → Staff appointments (owner/creator only; the setup page does not
 * render this for anyone else). One appointment = an alias, a tier and the feature
 * checkboxes the owner ticks. The server owner and platform creators never appear
 * here: they hold every feature implicitly.
 */
export function StaffAppointments({ guildId, aliases }: StaffAppointmentsProps) {
  const toast = useToast()
  const [staff, setStaff] = useState<GuildStaffMember[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [form, setForm] = useState<FormState>(EMPTY_FORM)
  const [query, setQuery] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      setStaff(await listGuildStaff(guildId))
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : 'Could not load the appointed staff.',
      )
    } finally {
      setLoading(false)
    }
  }, [guildId])

  useEffect(() => {
    void load()
  }, [load])

  const appointedIds = useMemo(
    () => new Set(staff.map((member) => String(member.discordId))),
    [staff],
  )

  // Only aliases that are not appointed yet can be picked for a new appointment.
  const aliasChoices = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return aliases
      .filter((alias) => !appointedIds.has(String(alias.discord_id)))
      .filter((alias) => !needle || alias.alias_name.toLowerCase().includes(needle))
      .sort((a, b) => a.alias_name.localeCompare(b.alias_name))
  }, [aliases, appointedIds, query])

  const startCreate = () => {
    setQuery('')
    setForm(EMPTY_FORM)
  }

  const startEdit = (member: GuildStaffMember) => {
    setQuery('')
    setForm({
      discordId: String(member.discordId),
      aliasName: member.aliasName ?? `Discord ${member.discordId}`,
      tier: member.tier,
      features: [...member.features],
    })
  }

  const changeTier = (tier: StaffTier) => {
    // Picking a tier applies the approved default tick set; the owner may then
    // tick or untick anything.
    setForm((current) => ({ ...current, tier, features: defaultFeaturesFor(tier) }))
  }

  const toggleFeature = (feature: Feature) => {
    setForm((current) => ({
      ...current,
      features: current.features.includes(feature)
        ? current.features.filter((item) => item !== feature)
        : normalizeFeatureList([...current.features, feature]),
    }))
  }

  const save = async () => {
    setError(null)
    const features = normalizeFeatureList(form.features)
    if (features.length === 0) {
      setError('Tick at least one feature.')
      return
    }

    if (form.discordId) {
      setBusy('save')
      try {
        await updateGuildStaff({
          guildId,
          discordId: form.discordId,
          tier: form.tier,
          features,
        })
        toast.success('Staff access updated')
        setForm(EMPTY_FORM)
        await load()
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : 'Could not save the appointment.')
      } finally {
        setBusy(null)
      }
      return
    }

    const validated = validateAppointmentInput({
      guildId,
      aliasName: form.aliasName,
      tier: form.tier,
      features,
    })
    if (!validated.ok) {
      setError(validated.error)
      return
    }

    setBusy('save')
    try {
      await appointGuildStaff(validated.value)
      toast.success('Staff member appointed')
      setForm(EMPTY_FORM)
      await load()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not save the appointment.')
    } finally {
      setBusy(null)
    }
  }

  const remove = async (member: GuildStaffMember) => {
    const label = member.aliasName ?? member.discordId
    if (!window.confirm(`Remove staff access for ${label}?`)) return
    setBusy(`remove-${member.discordId}`)
    setError(null)
    try {
      await removeGuildStaff(guildId, String(member.discordId))
      toast.success('Staff access removed')
      if (form.discordId === String(member.discordId)) setForm(EMPTY_FORM)
      await load()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not remove the appointment.')
    } finally {
      setBusy(null)
    }
  }

  const editing = form.discordId !== null
  const noAliases = aliases.length === 0

  return (
    <section id="setup-staff" className="scroll-mt-20">
      <Card>
        <CardHeader
          title="Staff appointments"
          description="Only the server owner can appoint staff. The owner and platform creators always hold every feature and never appear here."
        />
        <CardBody className="space-y-4">
          {error ? (
            <Alert tone="red" onDismiss={() => setError(null)}>
              {error}
            </Alert>
          ) : null}

          {noAliases ? (
            <Alert tone="amber" title="No aliases yet">
              Run <span className="data-mono">!alias sync</span> in Discord first, then come
              back. Appointments are picked from the alias list.
            </Alert>
          ) : (
            <div className="space-y-4">
              <div className="grid gap-4 sm:grid-cols-2">
                {editing ? (
                  <Field label="Member" hint="Editing an existing appointment.">
                    <TextInput
                      value={form.aliasName || `Discord ${form.discordId}`}
                      readOnly
                      className="data-mono"
                    />
                  </Field>
                ) : (
                  <>
                    <Field label="Search aliases" htmlFor="staff-alias-search">
                      <TextInput
                        id="staff-alias-search"
                        value={query}
                        onChange={(event) => setQuery(event.target.value)}
                        placeholder="Type a name"
                      />
                    </Field>
                    <Field label="Alias" htmlFor="staff-alias">
                      <Select
                        id="staff-alias"
                        value={form.aliasName}
                        onChange={(event) =>
                          setForm((current) => ({ ...current, aliasName: event.target.value }))
                        }
                      >
                        <option value="">Select alias</option>
                        {aliasChoices.map((alias) => (
                          <option key={alias.id} value={alias.alias_name}>
                            {alias.alias_name}
                          </option>
                        ))}
                      </Select>
                    </Field>
                  </>
                )}
                <Field label="Tier" htmlFor="staff-tier" hint={STAFF_TIER_HINTS[form.tier]}>
                  <Select
                    id="staff-tier"
                    value={form.tier}
                    onChange={(event) => changeTier(event.target.value as StaffTier)}
                  >
                    {STAFF_TIERS.map((tier) => (
                      <option key={tier} value={tier}>
                        {STAFF_TIER_LABELS[tier]}
                      </option>
                    ))}
                  </Select>
                </Field>
              </div>

              <div>
                <p className="mono-label mb-2">Features</p>
                <div className="grid gap-2 sm:grid-cols-2">
                  {FEATURES.map((feature) => (
                    <label
                      key={feature}
                      className="flex cursor-pointer items-start gap-2.5 border border-white/[0.07] px-3 py-2 transition-colors hover:border-white/[0.14]"
                    >
                      <input
                        type="checkbox"
                        checked={form.features.includes(feature)}
                        onChange={() => toggleFeature(feature)}
                        className="mt-0.5 h-3.5 w-3.5 shrink-0 cursor-pointer accent-accent-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/70"
                      />
                      <span className="min-w-0">
                        <span className="block text-[12.5px] font-medium text-slate-200">
                          {FEATURE_LABELS[feature]}
                        </span>
                        <span className="mt-0.5 block text-[11px] leading-4 text-slate-500">
                          {FEATURE_HINTS[feature]}
                        </span>
                      </span>
                    </label>
                  ))}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Button onClick={() => void save()} loading={busy === 'save'} size="sm">
                  <Save className="h-3.5 w-3.5" /> {editing ? 'Save changes' : 'Appoint'}
                </Button>
                {editing ? (
                  <Button variant="secondary" size="sm" onClick={startCreate}>
                    <X className="h-3.5 w-3.5" /> Cancel
                  </Button>
                ) : null}
              </div>
            </div>
          )}

          <div className="border-t border-white/[0.07] pt-4">
            <p className="mono-label mb-2">Appointed staff</p>
            {loading ? (
              <Spinner label="Loading staff" />
            ) : staff.length === 0 ? (
              <EmptyState
                icon={<UserRound className="h-7 w-7" />}
                title="No staff appointed"
                description="Pick an alias above to give someone feature access."
              />
            ) : (
              <ul className="divide-y divide-white/[0.07] border-t border-white/[0.07]">
                {staff.map((member) => (
                  <li
                    key={member.discordId}
                    className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2 py-3"
                  >
                    <div className="min-w-0">
                      <p className="flex flex-wrap items-center gap-2 text-[13px] font-medium text-slate-200">
                        <span className="truncate">{member.aliasName ?? member.discordId}</span>
                        <Badge tone="purple">{STAFF_TIER_LABELS[member.tier]}</Badge>
                      </p>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5">
                        {member.features.length === 0 ? (
                          <span className="text-[11.5px] text-slate-500">No features</span>
                        ) : (
                          member.features.map((feature) => (
                            <span
                              key={feature}
                              className="border border-white/[0.09] px-1.5 py-0.5 text-[11px] text-slate-400"
                            >
                              {FEATURE_LABELS[feature]}
                            </span>
                          ))
                        )}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => startEdit(member)}
                        disabled={busy !== null}
                      >
                        Edit
                      </Button>
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => void remove(member)}
                        loading={busy === `remove-${member.discordId}`}
                        disabled={busy !== null}
                      >
                        <Trash2 className="h-3.5 w-3.5" /> Remove
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </CardBody>
      </Card>
    </section>
  )
}
