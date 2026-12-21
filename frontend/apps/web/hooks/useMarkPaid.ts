'use client'

import { useMutation } from '@tanstack/react-query'
import { getMarkPaidTx } from '@lolipay/api-client'
import { useWallet } from '@lolipay/wallet'
import { client } from '@/lib/client'
import { defaultSubmit, OutcomeUnknown } from '@/hooks/useSignOrderTx'

export type SubmitFn = (signedXdr: string, networkPassphrase: string) => Promise<unknown>

export function useMarkPaid(submitFn: SubmitFn = defaultSubmit) {
  const wallet = useWallet()

  const { mutateAsync, isPending, error, reset } = useMutation({
    mutationFn: async (orderId: string) => {
      const { xdr, networkPassphrase } = await getMarkPaidTx(client, orderId)

      const signedXdr = await wallet.signTransaction(xdr, networkPassphrase)

      return submitFn(signedXdr, networkPassphrase)
    },
  })

  return {
    submit: mutateAsync,
    isPending,

    error: error as Error | null,
    isUnconfirmed: error instanceof OutcomeUnknown,
    reset,
  }
}
