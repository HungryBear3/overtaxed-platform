'use client'
import { useCallback, useEffect, useRef, useState } from 'react'

/** Client intent ownership, not a claim that server work can be cancelled. */
export function useCheckRequest() {
  const [loading, setLoading] = useState(false)
  const active = useRef<{ controller: AbortController; timer: ReturnType<typeof setTimeout> } | null>(null)
  const release = useCallback(() => {
    const owned = active.current
    active.current = null
    if (owned) { clearTimeout(owned.timer); owned.controller.abort() }
  }, [])
  const cancel = useCallback(() => { release(); setLoading(false) }, [release])
  useEffect(() => release, [release])
  const isPending = useCallback(() => active.current !== null, [])
  const begin = useCallback(() => {
    if (active.current) return null
    const controller = new AbortController()
    const owned = { controller, timer: setTimeout(() => controller.abort(), 50_000) }
    active.current = owned
    setLoading(true)
    return {
      signal: controller.signal,
      isCurrent: () => active.current === owned,
      finish: () => {
        clearTimeout(owned.timer)
        if (active.current === owned) { active.current = null; setLoading(false) }
      },
    }
  }, [])
  return { loading, begin, cancel, isPending }
}
