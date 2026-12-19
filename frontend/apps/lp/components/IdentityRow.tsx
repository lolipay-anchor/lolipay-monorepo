'use client'
import * as React from 'react'
import type { KycFieldDescriptor, LpMe } from '@lolipay/api-client'
import {
  afterSubmitSentence,
  explainIdentityRefusal,
  identityFieldProps,
  initialIdentityValues,
  splitProviderLink,
} from '@lolipay/api-client'
import { StatusPill } from '@lolipay/ui'
import { useCustomer, useSubmitCustomer } from '@/hooks/useCustomer'
import { useQueryClient } from '@tanstack/react-query'
import { acceptedAwaitingServer, identityBadge } from '@/lib/identity'
import { networkPassphrase } from '@/lib/trustline'

const TESTNET_PASSPHRASE = 'Test SDF Network ; September 2015'

const TESTNET_NOTE =
  "On testnet this check runs in Didit's test mode, which returns a test result and does not confirm a real document. Do not upload your own identity document. Use only a sample document that Didit offers you."
const ELSEWHERE =
  'If you already passed a check somewhere else and this still says To do, that check does not count for this provider wallet. Do the check again from this app.'
const LOAD_FAILED = 'The status of your identity check could not be loaded. This page tries again by itself. If this message stays, check your internet connection.'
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

const FIELD_CLASS =
  'mt-1 w-full rounded-[10px] border border-lp-line bg-lp-surface px-3 py-2.5 text-sm text-lp-ink outline-none focus-visible:ring-2 focus-visible:ring-lp-accent'

function IdentityForm({
  fields,
  onSubmitted,
}: {
  fields: Record<string, KycFieldDescriptor>
  onSubmitted: () => void
}) {
  const submit = useSubmitCustomer(onSubmitted)
  const { data: customer, isError, dataUpdatedAt } = useCustomer()
  const names = Object.keys(fields)
  const [values, setValues] = React.useState<Record<string, string>>(() => initialIdentityValues(names))
  const readFailed = isError && dataUpdatedAt < (submit.submittedAt ?? 0)
  const after = submit.isSuccess ? afterSubmitSentence(readFailed, customer?.status) : null

  return (
    <form
      data-testid="identity-form"
      onSubmit={(e) => {
        e.preventDefault()
        submit.mutate(values)
      }}
      className="mt-3 space-y-2.5"
    >
      {names.map((name) => {
        const f = identityFieldProps(name, fields[name].description)
        const id = `identity-${name}`
        const common = {
          id,
          name,
          required: true,
          value: values[name] ?? '',
          'aria-describedby': f.hint ? `${id}-hint` : undefined,
          className: FIELD_CLASS,
          onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
            setValues((v) => ({ ...v, [name]: e.target.value })),
        }
        return (
          <div key={name}>
            <label htmlFor={id} className="block text-[11px] leading-[1.35] text-lp-ink-soft">
              {f.label}
            </label>
            {f.type === 'select' ? (
              <select {...common}>
                {f.options?.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            ) : (
              <input {...common} type={f.type} pattern={f.pattern} title={f.title} maxLength={f.maxLength} />
            )}
            {f.hint && (
              <p id={`${id}-hint`} className="mt-1 text-[11px] leading-[1.35] text-lp-muted">
                {f.hint}
              </p>
            )}
          </div>
        )
      })}
      {(submit.isError || after) && (
        <p role="alert" data-testid="identity-refusal" className="text-xs text-lp-danger">
          {submit.isError ? explainIdentityRefusal(submit.error) : after}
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
  const [submits, setSubmits] = React.useState(0)
  const focusedFor = React.useRef(0)
  const messageRef = React.useRef<HTMLParagraphElement>(null)

  React.useEffect(() => {
    if (message && submits > focusedFor.current) {
      messageRef.current?.focus()
      focusedFor.current = submits
    }
  }, [submits, message])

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
        <IdentityForm fields={customer.fields} onSubmitted={() => setSubmits((n) => n + 1)} />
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
