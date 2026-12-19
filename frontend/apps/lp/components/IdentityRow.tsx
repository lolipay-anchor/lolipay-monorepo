'use client'
import * as React from 'react'
import type { KycFieldDescriptor, LpMe } from '@lolipay/api-client'
import { splitProviderLink } from '@lolipay/api-client'
import { StatusPill } from '@lolipay/ui'
import { useCustomer, useSubmitCustomer } from '@/hooks/useCustomer'
import { useQueryClient } from '@tanstack/react-query'
import { acceptedAwaitingServer, explainIdentityRefusal, identityBadge } from '@/lib/identity'
import { networkPassphrase } from '@/lib/trustline'

const TESTNET_PASSPHRASE = 'Test SDF Network ; September 2015'

const TESTNET_NOTE =
  "On testnet this check runs in Didit's test mode, which returns a test result and does not confirm a real document. Do not upload your own identity document. Use only a sample document that Didit offers you."
const ELSEWHERE =
  'If you already passed a check somewhere else and this still says To do, that check does not count for this provider wallet. Do the check again from this app.'
const LOAD_FAILED = 'The status of your identity check could not be loaded. This page tries again by itself. If this message stays for more than a minute, close this tab, open the app again and sign in.'
const ACCEPTED_WAIT =
  'Your identity check has passed. This page is waiting for the server to confirm that it counts for this provider wallet, and updates by itself. If this message stays for more than a minute, close this tab, open the app again and sign in.'

function Sentence({ message }: { message: string }) {
  const [before, url, after] = splitProviderLink(message)
  if (!url) return <>{message}</>
  return (
    <>
      {before}
      <a
        href={url}
        target="_blank"
        rel="noopener noreferrer"
        className="break-all font-medium text-lp-accent underline"
      >
        {url}
      </a>
      {after}
    </>
  )
}

function IdentityForm({
  fields,
  onSubmitted,
}: {
  fields: Record<string, KycFieldDescriptor>
  onSubmitted: () => void
}) {
  const submit = useSubmitCustomer(onSubmitted)
  const [values, setValues] = React.useState<Record<string, string>>({})

  return (
    <form
      data-testid="identity-form"
      onSubmit={(e) => {
        e.preventDefault()
        submit.mutate(values)
      }}
      className="mt-3 space-y-2.5"
    >
      {Object.keys(fields).map((name) => (
        <div key={name}>
          <label htmlFor={`identity-${name}`} className="block text-[11px] leading-[1.35] text-lp-ink-soft">
            {fields[name].description}
          </label>
          <input
            id={`identity-${name}`}
            name={name}
            required
            type={name === 'email_address' ? 'email' : 'text'}
            value={values[name] ?? ''}
            onChange={(e) => setValues((v) => ({ ...v, [name]: e.target.value }))}
            className="mt-1 w-full rounded-[10px] border border-lp-line bg-lp-surface px-3 py-2.5 text-sm text-lp-ink outline-none focus-visible:ring-2 focus-visible:ring-lp-accent"
          />
        </div>
      ))}
      {submit.isError && (
        <p role="alert" data-testid="identity-refusal" className="text-xs text-lp-danger">
          {explainIdentityRefusal((submit.error as Error).message)}
        </p>
      )}
      <button
        type="submit"
        disabled={submit.isPending}
        className="w-full rounded-lp-cta bg-lp-ink py-3 font-geist text-sm font-semibold text-lp-paper transition disabled:cursor-not-allowed disabled:opacity-50"
      >
        {submit.isPending ? 'Starting…' : 'Start verification'}
      </button>
    </form>
  )
}

export function IdentityRow({ me, as: Tag = 'li' }: { me: Pick<LpMe, 'identityAccepted'>; as?: 'li' | 'div' }) {
  const qc = useQueryClient()
  const { data: customer, errorUpdateCount } = useCustomer()
  const loadFailed = customer === undefined && errorUpdateCount > 0
  const badge = identityBadge(me, customer)
  const done = badge === 'Done'
  const waiting = acceptedAwaitingServer(me, customer)
  const message = done ? undefined : waiting ? ACCEPTED_WAIT : customer?.message
  const [submitted, setSubmitted] = React.useState(false)
  const focusedFor = React.useRef(true)
  const messageRef = React.useRef<HTMLParagraphElement>(null)

  React.useEffect(() => {
    if (submitted && message && !focusedFor.current) {
      messageRef.current?.focus()
      focusedFor.current = true
    }
  }, [submitted, message])

  React.useEffect(() => {
    if (waiting) qc.invalidateQueries({ queryKey: ['lpMe'] })
  }, [waiting, qc])

  const showForm = !done && badge === 'To do' && customer?.fields !== undefined
  const ok = done ? true : badge === 'Unknown' ? null : false

  return (
    <Tag
      className="space-y-2"
      data-testid="prereq-identity"
      data-ok={ok === null ? 'unknown' : String(ok)}
    >
      <div className="flex items-center justify-between gap-3">
        <span className="text-sm text-lp-ink">Identity check passed</span>
        <StatusPill
          tone={
            badge === 'Done' ? 'green' : badge === 'Refused' ? 'danger' : badge === 'Unknown' ? 'neutral' : 'amber'
          }
        >
          <span data-testid="identity-badge">{badge === 'Unknown' ? '—' : badge}</span>
        </StatusPill>
      </div>

      {loadFailed && !done && (
        <p role="alert" className="text-xs text-lp-danger">
          {LOAD_FAILED}
        </p>
      )}

      <div aria-live="polite">
        {message && (
          <p
            ref={messageRef}
            tabIndex={-1}
            data-testid="identity-message"
            className="text-xs leading-[1.45] text-lp-ink-soft outline-none"
          >
            <Sentence message={message} />
          </p>
        )}
      </div>

      {showForm && customer?.fields && (
        <IdentityForm fields={customer.fields} onSubmitted={() => {
            focusedFor.current = false
            setSubmitted(true)
          }} />
      )}

      {badge === 'To do' && (
        <p data-testid="identity-elsewhere" className="text-xs leading-[1.45] text-lp-muted">
          {ELSEWHERE}
        </p>
      )}

      {networkPassphrase === TESTNET_PASSPHRASE && (
        <p data-testid="identity-testnet-note" className="text-xs leading-[1.45] text-lp-muted">
          {TESTNET_NOTE}
        </p>
      )}
    </Tag>
  )
}
