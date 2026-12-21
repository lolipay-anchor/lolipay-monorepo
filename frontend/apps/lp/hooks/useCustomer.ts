'use client'

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { getCustomer, putCustomer, type CustomerRecord } from '@lolipay/api-client'
import { client } from '@/lib/client'

export const CUSTOMER_KEY = ['customer']

export function useCustomer() {
  return useQuery({
    queryKey: CUSTOMER_KEY,
    queryFn: () => getCustomer(client),
    staleTime: 30_000,
    refetchOnWindowFocus: true,
    refetchInterval: (q) =>
      q.state.status === 'error' || q.state.data?.status === 'PROCESSING' ? 10_000 : false,
  })
}

export function useSubmitCustomer(onSubmitted: () => void) {
  const queries = useQueryClient()
  return useMutation({
    mutationFn: (fields: Record<string, string>) => putCustomer(client, fields),
    onSuccess: async () => {
      queries.setQueryData<CustomerRecord>(CUSTOMER_KEY, (old) => old && { ...old, message: undefined }, { updatedAt: 0 })
      await queries.invalidateQueries({ queryKey: CUSTOMER_KEY })
      onSubmitted()
    },
  })
}
