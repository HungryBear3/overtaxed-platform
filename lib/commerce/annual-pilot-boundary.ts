/** Explicit OFFLINE pilot policy, not a sender, scheduler or commerce grant.
 * Clock and consent resolver are trusted local adapters, never request fields.
 * Keep this boundary separate from the legacy multi-year decision model. */
import { z } from 'zod'
import { assessService, type ServiceReview } from './assessor-service'

type Scope = Pick<ServiceReview, 'pin' | 'ownerRef' | 'year' | 'stage'>
export type AnnualPilotContext = {
  mode: 'pilot'
  now: () => number
  currentConsent: (scope: Readonly<Scope>) => unknown
} | { mode: 'information-only' }

// America/Chicago is UTC-06:00 at both year boundaries; not UTC midnight.
const START = Date.UTC(2026, 0, 1, 6)
const CUTOFF = Date.UTC(2027, 0, 1, 6)
const withinPilot = (at: number) => Number.isSafeInteger(at) && at >= START && at < CUTOFF
const callable = <T extends (...args: any[]) => unknown>() => z.custom<T>(value => typeof value === 'function')
const pilotSchema = z.object({
  mode: z.literal('pilot'), now: callable<() => number>(),
  currentConsent: callable<(scope: Readonly<Scope>) => unknown>(),
}).strict()
const informationSchema = z.object({ mode: z.literal('information-only') }).strict()
const currentSchema = z.object({
  scope: z.object({
    pin: z.string().regex(/^\d{14}$/), ownerRef: z.string().min(1).refine(v => v.trim() === v),
    year: z.literal(2026), stage: z.literal('assessor'),
  }).strict(),
  monitoring: z.enum(['opted-in', 'opted-out', 'unknown', 'conflict']),
  recipient: z.enum(['eligible', 'ineligible', 'unknown']),
  filingAuthorization: z.enum(['valid', 'withdrawn', 'unknown', 'conflict']),
}).strict()

export function isAnnualInformationOnly(context: unknown): boolean {
  return informationSchema.safeParse(context).success
}

/** Called while the monitor holds its ledger lock, immediately before evaluation.
 * A failed/ambiguous current read holds this operation; it never unsubscribes.
 * A later real dispatcher would still require its own fresh consent check. */
export function resolveAnnualPilotReview(review: ServiceReview, context: unknown): ServiceReview | null {
  try {
    const parsed = pilotSchema.safeParse(context)
    if (!parsed.success || review.year !== 2026 || review.stage !== 'assessor' ||
      !review.activeMonitoring || !review.verifiedRecipient) return null
    const { now, currentConsent } = parsed.data
    const before = now()
    if (!withinPilot(before)) return null
    const scope = Object.freeze({ pin: review.pin, ownerRef: review.ownerRef, year: review.year, stage: review.stage })
    const current = currentSchema.safeParse(currentConsent(scope))
    const after = now()
    if (!withinPilot(after) || after < before || !current.success) return null
    const evidence = current.data
    if (evidence.scope.pin !== scope.pin || evidence.scope.ownerRef !== scope.ownerRef ||
      evidence.scope.year !== scope.year || evidence.scope.stage !== scope.stage ||
      evidence.monitoring !== 'opted-in' || evidence.recipient !== 'eligible' ||
      evidence.filingAuthorization === 'unknown' || evidence.filingAuthorization === 'conflict') return null
    // Withdrawal invalidates filing authority, not a separate explicit monitoring opt-in.
    // Never mint authorization from the resolver's 'valid' status either.
    return evidence.filingAuthorization === 'withdrawn' ? { ...review, authorization: null } : review
  } catch {
    return null
  }
}

/** Pure informational projection: no offer/action grant, reservation or ledger write. */
export function annualInformation(review: ServiceReview) {
  const decision = assessService({ ...review, activeMonitoring: false })
  switch (decision.action) {
    case 'complete': return { status: 'complete' as const }
    case 'reconcile': return { status: 'reconcile' as const }
    case 'manual-filing-review': return { status: 'case-review-required' as const }
    case 'request-new-authorization': return { status: 'authorization-required' as const }
    case 'offer-one-time-149': return { status: 'new-purchase-required' as const }
    default: return { status: 'hold' as const }
  }
}
