'use client'

import * as React from 'react'
import { useCustomer, useSubmitCustomer } from '@/hooks/useCustomer'
import {
  afterSubmitSentence,
  explainIdentityRefusal,
  identityFieldProps,
  initialIdentityValues,
  splitProviderLink,
  type KycFieldDescriptor,
} from '@/lib/kyc'

function AnchorSentence({ message }: { message: string }) {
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
  'mt-1 w-full rounded-[10px] border border-lp-line bg-lp-surface px-3 py-2.5 text-sm text-lp-ink outline-none'

function IdentityForm({ fields }: { fields: Record<string, KycFieldDescriptor> }) {
  const submit = useSubmitCustomer()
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
      className="mt-3.5 space-y-2.5"
    >
      <div id="identity-form-fields" className="space-y-2.5">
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
      </div>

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

const TEST_NOTE =
  'This is a test. Do not upload your own identity document. Use only a sample document that Didit offers you.'

function onTestnet(): boolean {
  const named = process.env.NEXT_PUBLIC_STELLAR_NETWORK
  if (named) return named === 'testnet'
  const rpc = process.env.NEXT_PUBLIC_RPC_URL ?? ''
  return rpc === '' || rpc.includes('testnet')
}

export function IdentityCard() {
  const { data } = useCustomer()
  if (!data) return null
  const providerLink = data.message ? splitProviderLink(data.message)[1] : null

  return (
    <div
      className="rounded-lp-card border border-lp-line bg-lp-surface p-4"
      data-testid="identity-card"
    >
      <div className="flex items-center justify-between">
        <span className="text-[11px] font-semibold uppercase tracking-[.09em] text-lp-muted">
          Identity verification
        </span>
        {data.status === 'ACCEPTED' && (
          <span className="rounded-lp-pill bg-lp-accent-soft px-2.5 py-1 text-xs font-bold text-lp-accent-ink">
            Verified
          </span>
        )}
      </div>

      {data.message && (
        <p className="mt-2.5 text-xs leading-[1.45] text-lp-ink-soft">
          <AnchorSentence message={data.message} />
        </p>
      )}

      {providerLink && onTestnet() && (
        <p className="mt-2 text-xs font-semibold leading-[1.45] text-lp-amber" data-testid="identity-test-note">
          {TEST_NOTE}
        </p>
      )}

      {data.status === 'NEEDS_INFO' && data.fields && <IdentityForm fields={data.fields} />}
    </div>
  )
}
