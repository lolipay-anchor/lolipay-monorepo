'use client'

import * as React from 'react'

export function Announce({ text, testId }: { text: string; testId: string }) {
  const ref = React.useRef<HTMLDivElement>(null)
  React.useEffect(() => {
    if (ref.current) ref.current.textContent = text
  }, [text])
  return <div ref={ref} role="status" aria-live="polite" className="sr-only" data-testid={testId} />
}
