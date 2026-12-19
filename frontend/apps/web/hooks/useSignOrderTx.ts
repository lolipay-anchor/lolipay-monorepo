'use client'

import { useMutation } from '@tanstack/react-query'
import { rpc, TransactionBuilder } from '@stellar/stellar-sdk'
import type { ApiClient, TxEnvelope } from '@lolipay/api-client'
import { submissionFailure, useWallet } from '@lolipay/wallet'
import { client } from '@/lib/client'

function retryAfter(maxTime: number) {
  return new Date(Math.ceil((maxTime + 15) / 60) * 60 * 1000).toLocaleString()
}

export class OutcomeUnknown extends Error {}

function unanswered(err: unknown) {
  if (!(err instanceof Error)) {
    return typeof err === 'object' && err !== null && 'code' in err && ![-32700, -32600, -32601, -32602].includes((err as { code: number }).code)
  }
  const { response } = err as Error & { response?: { status: number } }
  return !response || response.status >= 500
}

export async function defaultSubmit(signedXdr: string, networkPassphrase: string) {
  const server = new rpc.Server(
    process.env.NEXT_PUBLIC_RPC_URL ?? 'https://soroban-testnet.stellar.org',
  )
  const tx = TransactionBuilder.fromXDR(signedXdr, networkPassphrase)
  const maxTime = ('timeBounds' in tx && Number(tx.timeBounds?.maxTime)) || undefined
  const notConfirmed = `This has not been confirmed yet, and it may already have gone through. Reload this page${maxTime ? ` after ${retryAfter(maxTime)}` : ''} and check your order before you try again.`
  const res = await server.sendTransaction(tx).catch((err: unknown) => {
    if (unanswered(err)) throw new OutcomeUnknown(notConfirmed)
    throw err
  })

  if (res.status === 'DUPLICATE') throw new OutcomeUnknown(notConfirmed)
  if (res.status !== 'PENDING') throw new Error(submissionFailure(res))

  const final = await server.pollTransaction(res.hash).catch(() => null)
  if (!final || final.status === 'NOT_FOUND') throw new OutcomeUnknown(notConfirmed)
  if (final.status !== 'SUCCESS') {
    throw new Error(submissionFailure({ status: final.status, errorResult: final.resultXdr }))
  }
  return final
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
