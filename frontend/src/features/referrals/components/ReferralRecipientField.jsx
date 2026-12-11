import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { useAuthScope } from '@/features/auth/useAuthScope'
import { useAuth } from '@/lib/auth'
import { useReadOnlyMode } from '@/contexts/ReadOnlyModeContext'
import { v2Request } from '@/lib/api/v2/client'
import { hashQueryValue } from '@/shared/lib/privateQueryKey'
import { keyWith } from '@/shared/lib/queryKeys'

const kinds = { clinician: 'Named clinician', department: 'Department', service: 'Service' }

export function ReferralRecipientField({ value, onChange, error }) {
  const { user } = useAuth()
  const scope = useAuthScope(user)
  const network = useReadOnlyMode({ optional: true })
  const canRead = network?.networkConfirmed === true && network.canRead === true
  const [kind, setKind] = useState('clinician')
  const [search, setSearch] = useState('')
  const [submitted, setSubmitted] = useState('')
  const lookup = useQuery({
    queryKey: keyWith('referrals', 'recipient-options', scope, kind, hashQueryValue(submitted)),
    enabled: Boolean(user?.id && canRead && submitted.length >= 2),
    queryFn: async ({ signal }) => {
      const { data } = await v2Request({ path: '/api/v2/referrals/destinations', query: { kind, search: submitted }, signal })
      if (!Array.isArray(data) || data.some(row => typeof row?.id !== 'string' || typeof row.label !== 'string')) {
        throw new Error('Referral destinations could not be loaded.')
      }
      return data
    },
  })
  const options = canRead && lookup.isSuccess && submitted === search.trim() && submitted.length >= 2 ? lookup.data : []
  const current = value?.kind === kind && value.scope === scope ? value : null

  return <section aria-label="Referral recipient" className="grid gap-3 rounded-lg border bg-card p-4">
    <div className="grid gap-1.5">
      <Label htmlFor="referral-recipient-kind">Recipient type</Label>
      <Select value={kind} onValueChange={next => { setKind(next); setSearch(''); setSubmitted(''); onChange(null) }}>
        <SelectTrigger id="referral-recipient-kind"><SelectValue /></SelectTrigger>
        <SelectContent>{Object.entries(kinds).map(([id, label]) => <SelectItem key={id} value={id}>{label}</SelectItem>)}</SelectContent>
      </Select>
    </div>
    <div className="grid gap-1.5">
      <Label htmlFor="referral-recipient-search">Find {kinds[kind].toLowerCase()}</Label>
      <div className="flex gap-2">
        <Input id="referral-recipient-search" value={search} maxLength={80}
          onChange={event => { setSearch(event.target.value); setSubmitted(''); onChange(null) }}
          onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); setSubmitted(search.trim()) } }} />
        <Button type="button" variant="outline" disabled={!canRead || search.trim().length < 2} onClick={() => setSubmitted(search.trim())}>Search</Button>
      </div>
    </div>
    {submitted.length >= 2 && lookup.isFetching && <p role="status" className="text-sm">Finding recipients…</p>}
    {submitted.length >= 2 && lookup.isError && <p role="alert" className="text-sm text-destructive">Unable to load recipients.</p>}
    {lookup.isSuccess && submitted.length >= 2 && options.length === 0 && <p role="status" className="text-sm">No matching recipients.</p>}
    {options.length > 0 && <div className="grid gap-1.5">
      <Label htmlFor="referral-recipient">Recipient</Label>
      <Select value={current?.id || ''} onValueChange={id => {
        const option = options.find(row => row.id === id)
        if (option) onChange({ ...option, kind, scope })
      }}>
        <SelectTrigger id="referral-recipient"><SelectValue placeholder="Select a recipient" /></SelectTrigger>
        <SelectContent>{options.map(option => <SelectItem key={option.id} value={option.id}>{option.label}</SelectItem>)}</SelectContent>
      </Select>
    </div>}
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
  </section>
}
