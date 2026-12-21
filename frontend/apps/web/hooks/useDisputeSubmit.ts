'use client'

import * as React from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ApiError, postDispute, uploadDisputeEvidence } from '@lolipay/api-client'
import type { DisputeReason, Order } from '@lolipay/api-client'
import { useWallet } from '@lolipay/wallet'
import { client } from '@/lib/client'
import { disputeFormKey } from '@lolipay/api-client'
import type { GoneOrder } from '@/lib/submit-text'
import { defaultSubmit, OutcomeUnknown, type SubmitFn } from '@/hooks/useSignOrderTx'

export type { SubmitFn }

export interface DisputeInput {
  orderId: string
  reason: DisputeReason
  note: string

  file?: File | null
}

export class DisputeFormGone extends Error {
  constructor(readonly order: GoneOrder | null = null) {
    super('DisputeFormGone')
  }
}

export function useDisputeSubmit(submitFn: SubmitFn = defaultSubmit, phaseKey?: string, onGone?: (order: GoneOrder | null) => void) {
  const wallet = useWallet()
  const queryClient = useQueryClient()
  const uploaded = React.useRef<{ file: File; evidenceUrl: string } | null>(null)

  const { mutateAsync, isPending, error, reset: resetMutation } = useMutation({
    mutationFn: async ({ orderId, reason, note, file }: DisputeInput) => {
      let evidenceUrl: string | undefined
      let reused = false
      if (file) {
        if (uploaded.current?.file === file) {
          evidenceUrl = uploaded.current.evidenceUrl
          reused = true
        } else {
          const { evidence_url } = await uploadDisputeEvidence(client, orderId, file)
          uploaded.current = { file, evidenceUrl: evidence_url }
          evidenceUrl = evidence_url
        }
      }
      let dispute
      try {
        dispute = await postDispute(client, orderId, { reason, note, evidenceUrl })
      } catch (e) {
        if (reused && e instanceof ApiError && e.status === 400) uploaded.current = null
        throw e
      }
      const { dispute_tx } = dispute
      const moved = () => {
        const now = queryClient.getQueryData<Order>(['order', orderId])
        return phaseKey !== undefined && !!now && disputeFormKey(now) !== phaseKey
      }
      if (phaseKey !== undefined && disputeFormKey(dispute.order) !== phaseKey) {
        queryClient.invalidateQueries({ queryKey: ['order', orderId] })
        onGone?.(dispute.order)
        throw new DisputeFormGone(dispute.order)
      }
      if (moved()) {
        onGone?.(null)
        throw new DisputeFormGone()
      }
      const signedXdr = await wallet.signTransaction(dispute_tx.xdr, dispute_tx.networkPassphrase)
      if (moved()) {
        queryClient.invalidateQueries({ queryKey: ['order', orderId] })
        onGone?.(null)
        throw new DisputeFormGone()
      }
      return submitFn(signedXdr, dispute_tx.networkPassphrase)
    },
  })

  const reset = React.useCallback(() => {
    uploaded.current = null
    resetMutation()
  }, [resetMutation])

  return {
    submit: mutateAsync,
    isPending,
    error: error as Error | null,
    isUnconfirmed: error instanceof OutcomeUnknown,
    reset,
  }
}
