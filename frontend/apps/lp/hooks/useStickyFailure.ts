import * as React from 'react'

export function useStickyFailure(isError: boolean, hasData: boolean): boolean {
  const failed = React.useRef(false)
  if (hasData) failed.current = false
  else if (isError) failed.current = true
  return failed.current
}
