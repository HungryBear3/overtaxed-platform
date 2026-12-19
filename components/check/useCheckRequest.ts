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

export const SUBJECT_PIN_MISMATCH_TEXT =
  "The county record returned did not match the PIN you asked for, so it is not shown. Check the PIN and try again."

const pinDigits = (value: unknown) => (typeof value === "string" ? value.replace(/\D/g, "") : "")

/**
 * Whether a successful response answers for the parcel the reader asked about.
 * `expectedPin` is the explicitly submitted PIN or the selected ambiguous
 * candidate PIN; null/undefined means an address-only lookup, which has no
 * expected PIN and is never compared by address string. When a PIN is expected,
 * both sides are normalized to digits and must be the same valid 14 digits.
 * Reads only the exact payload passed in. It never unwraps a nested `result`:
 * callers pass the object they are about to publish, so identity is decided on
 * the same object the renderer and analytics receive.
 */
export function responseSubjectPinMatches(response: unknown, expectedPin: string | null | undefined): boolean {
  if (expectedPin == null) return true
  const expected = pinDigits(expectedPin)
  if (!/^\d{14}$/.test(expected)) return false
  if (!response || typeof response !== "object") return false
  const subject = (response as Record<string, unknown>).subject as Record<string, unknown> | null | undefined
  const actual = pinDigits(subject?.pin)
  return /^\d{14}$/.test(actual) && actual === expected
}

export const MALFORMED_RESPONSE_TEXT =
  "The county record returned could not be read, so it is not shown. Please try again."

/**
 * The /check success contract: one flat payload. A response that carries a
 * nested `result` at all — alone, or beside flat fields that may disagree with
 * it — is refused rather than reconciled, and so is one without a usable flat
 * subject. Nothing nested can stand in for the flat rendering identity.
 */
export function isFlatFreeCheckSuccess(response: unknown): boolean {
  if (!response || typeof response !== "object" || Array.isArray(response)) return false
  const r = response as Record<string, unknown>
  if ("result" in r) return false
  const subject = r.subject
  if (!subject || typeof subject !== "object" || Array.isArray(subject)) return false
  const s = subject as Record<string, unknown>
  if (typeof s.address !== "string") return false
  return s.pin === undefined || s.pin === null || typeof s.pin === "string"
}
