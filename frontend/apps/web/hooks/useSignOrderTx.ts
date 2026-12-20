'use client'

import { useMutation } from '@tanstack/react-query'
import { rpc, TransactionBuilder } from '@stellar/stellar-sdk'
import type { ApiClient, TxEnvelope } from '@lolipay/api-client'
import { SUBMISSION_WINDOW_CLOSED, submissionFailure, useWallet } from '@lolipay/wallet'
import { client } from '@/lib/client'

export function retryAtMs(maxTime: number) {
  return Math.ceil((maxTime + 15) / 60) * 60 * 1000
}

export function retryAfter(maxTime: number) {
  return new Date(retryAtMs(maxTime)).toLocaleString()
}

export class OutcomeUnknown extends Error {
  maxTime: number | undefined

  constructor(maxTime: number | undefined) {
    super('Not confirmed yet')
    this.maxTime = maxTime
  }
}

export class NetworkRefused extends Error {
  code: string | undefined

  constructor(code: string | undefined) {
    super('The network refused this')
    this.code = code
  }
}

export const TRY_AGAIN_LATER =
  'The network did not take this transaction, so this try did nothing. It may be busy, or an earlier transaction from your wallet may still be waiting. Try again in a few seconds.'

function unanswered(err: unknown) {
  if (!(err instanceof Error)) {
    return typeof err === 'object' && err !== null && 'code' in err && ![-32700, -32600, -32601, -32602].includes((err as { code: number }).code)
  }
  const { response } = err as Error & { response?: { status: number } }
  return !response || response.status >= 500
}

function refusal(res: { status: string; errorResult?: unknown }) {
  const failure = submissionFailure(res)
  if (failure === SUBMISSION_WINDOW_CLOSED) return new Error(failure)
  return new NetworkRefused(/, (\w+)\)$/.exec(failure)?.[1])
}

export const submitTiming = { capMs: 45_000, pauseMs: 1_000 }

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms))

export async function defaultSubmit(signedXdr: string, networkPassphrase: string) {
  const server = new rpc.Server(
    process.env.NEXT_PUBLIC_RPC_URL ?? 'https://soroban-testnet.stellar.org',
  )
  const tx = TransactionBuilder.fromXDR(signedXdr, networkPassphrase)
  const maxTime = ('timeBounds' in tx && Number(tx.timeBounds?.maxTime)) || undefined

  let over = false

  const run = async () => {
    const res = await server.sendTransaction(tx).catch((err: unknown) => {
      if ((err as { response?: { status?: number } }).response?.status === 429) throw new Error(TRY_AGAIN_LATER)
      if (unanswered(err)) throw new OutcomeUnknown(maxTime)
      throw new NetworkRefused(undefined)
    })

    if (res.status === 'DUPLICATE') throw new OutcomeUnknown(maxTime)
    if (res.status === 'TRY_AGAIN_LATER') throw new Error(TRY_AGAIN_LATER)
    if (res.status !== 'PENDING') throw refusal(res)

    while (!over) {
      const final = await server.pollTransaction(res.hash, { attempts: 5 }).catch(() => null)
      if (final?.status === 'SUCCESS') return final
      if (final && final.status !== 'NOT_FOUND') throw refusal({ status: final.status, errorResult: final.resultXdr })
      await pause(submitTiming.pauseMs)
      if (final && !over) void server.sendTransaction(tx).catch(() => null)
    }
    throw new OutcomeUnknown(maxTime)
  }

  let timer: ReturnType<typeof setTimeout> | undefined
  const cap = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new OutcomeUnknown(maxTime)), submitTiming.capMs)
  })
  try {
    return await Promise.race([run(), cap])
  } finally {
    over = true
    clearTimeout(timer)
  }
}

export type SubmitFn = (signedXdr: string, networkPassphrase: string) => Promise<unknown>

export function useSignOrderTx(
  getTx: (c: ApiClient, orderId: string) => Promise<TxEnvelope>,
  submitFn: SubmitFn = defaultSubmit,
) {
  const wallet = useWallet()

  const { mutateAsync, isPending, isSuccess, error, reset } = useMutation({
    mutationFn: async (orderId: string) => {
      const { xdr, networkPassphrase } = await getTx(client, orderId)
      const signedXdr = await wallet.signTransaction(xdr, networkPassphrase)
      return submitFn(signedXdr, networkPassphrase)
    },
  })

  return {
    submit: mutateAsync,
    isPending,
    isSuccess,
    error: error as Error | null,
    isUnconfirmed: error instanceof OutcomeUnknown,
    reset,
  }
}
