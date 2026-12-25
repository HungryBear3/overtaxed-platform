/** OFFLINE operator queue reducer. No I/O, filing, dispatch, billing or send capability.
 * Every ledger and event must come from trusted server adapters, never request JSON.
 * `verified`, `valid` and `settled` are adapter assertions; nothing is authenticated here.
 * `at` is the trusted clock when an event is APPLIED, not when it originally occurred.
 * Accepted handoff means operator custody only: never proof or permission of filing. */
import { z } from 'zod'
import { assessService, type ServiceReview } from './assessor-service'

export const MAX_EVIDENCE_AGE_MS = 15 * 60 * 1000

const time = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
const ref = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/)
const scopeSchema = z.object({
  pin: z.string().regex(/^[0-9]{14}$/),
  ownerRef: z.string().min(1).max(256).refine(v => v.trim() === v),
  year: z.literal(2026),
  stage: z.literal('assessor'),
}).strict()
const bound = z.object({ caseId: ref, scope: scopeSchema, checkedAt: time }).strict()

const evidenceSchema = z.object({
  practitioner: bound.extend({ verified: z.boolean(), eligible: z.boolean(), capacity: z.boolean(), validUntil: time }),
  window: bound.extend({ status: z.enum(['verified-open', 'closed', 'unverified']), opensAt: time, closesAt: time }),
  filing: bound.extend({ status: z.enum(['none', 'in-flight', 'unknown', 'filed']) }),
  consent: bound.extend({ consentRef: ref, status: z.enum(['valid', 'revoked', 'unknown']), grantedAt: time, expiresAt: time }),
  payment: bound.extend({
    paymentRef: ref, status: z.enum(['settled', 'reversed', 'unknown']), cents: z.number().int(),
    currency: z.string(), recurring: z.boolean(), priorServiceComplete: z.boolean(),
  }),
}).strict()

const base = z.object({ at: time, caseId: ref, scope: scopeSchema }).strict()
const eventSchema = z.discriminatedUnion('type', [
  base.extend({ type: z.literal('enqueue'), evidence: evidenceSchema }),
  base.extend({
    type: z.literal('handoff'), evidence: evidenceSchema,
    review: bound.extend({ operatorRef: ref,
      officialAuthorization: z.boolean(), soleAuthority: z.boolean(), smartFileReady: z.boolean(), anonymizedSet: z.boolean(), signedOriginals: z.boolean(), evidenceComplete: z.boolean(),
      decision: z.enum(['approved', 'declined']) }),
  }),
  base.extend({ type: z.literal('outcome'), outcome: z.enum(['pending', 'unknown']) }),
  base.extend({ type: z.literal('receipt'), receipt: bound.extend({ receiptRef: ref, issuedAt: time, verified: z.boolean() }) }),
  base.extend({ type: z.literal('revoke'), consentRef: ref }),
  base.extend({ type: z.literal('reverse'), paymentRef: ref }),
])

const caseSchema = z.object({
  caseId: ref, scope: scopeSchema, consentRef: ref, paymentRef: ref,
  phase: z.enum(['queued', 'handed-off', 'pending', 'unknown', 'receipted']),
  blocked: z.enum(['revoked', 'reversed']).nullable(),
  queuedAt: time, handedOffAt: time.nullable(), operatorRef: ref.nullable(), receiptRef: ref.nullable(),
}).strict().refine(c =>
  (c.phase === 'queued') === (c.handedOffAt === null) &&
  (c.handedOffAt === null) === (c.operatorRef === null) &&
  (c.phase === 'receipted') === (c.receiptRef !== null) &&
  (c.handedOffAt === null || c.handedOffAt > c.queuedAt))

const unique = (values: string[]) => new Set(values).size === values.length
const ledgerSchema = z.object({ version: z.literal(1), lastAt: time, cases: z.array(caseSchema) }).strict().refine(l =>
  unique(l.cases.map(c => c.caseId)) && unique(l.cases.map(c => c.scope.pin)) &&
  unique(l.cases.map(c => c.consentRef)) && unique(l.cases.map(c => c.paymentRef)) &&
  unique(l.cases.flatMap(c => c.receiptRef === null ? [] : [c.receiptRef])) &&
  l.cases.every(c => c.queuedAt <= l.lastAt && (c.handedOffAt ?? 0) <= l.lastAt))

export type QueueScope = z.infer<typeof scopeSchema>
export type QueueEvidence = z.infer<typeof evidenceSchema>
export type QueueEvent = z.infer<typeof eventSchema>
export type QueueLedger = z.infer<typeof ledgerSchema>
type QueueCase = z.infer<typeof caseSchema>
export type QueueReason = 'invalid' | 'clock' | 'duplicate' | 'not-found' | 'scope' | 'blocked' | 'phase' |
  'stale' | 'expired' | 'ineligible' | 'review' | 'receipt'
export type QueueResult = { ledger: QueueLedger; accepted: boolean; reason: QueueReason | null }

function freeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(child => { freeze(child) })
    Object.freeze(value)
  }
  return value
}
// Zod returns fresh objects, so results never alias or freeze caller input.
function parseLedger(input: unknown): QueueLedger {
  const parsed = ledgerSchema.safeParse(input)
  if (!parsed.success) throw new Error('assessor-queue ledger hold')
  return parsed.data
}

const sameScope = (a: QueueScope, b: QueueScope) =>
  a.pin === b.pin && a.ownerRef === b.ownerRef && a.year === b.year && a.stage === b.stage
const isBound = (e: { caseId: string; scope: QueueScope }, to: { caseId: string; scope: QueueScope }) =>
  e.caseId === to.caseId && sameScope(e.scope, to.scope)
const isFresh = (checkedAt: number, at: number, after: number) =>
  checkedAt <= at && at - checkedAt <= MAX_EVIDENCE_AGE_MS && checkedAt > after
const allEvidence = (e: QueueEvidence) => [e.practitioner, e.window, e.filing, e.consent, e.payment]

function gate(e: QueueEvidence, scope: QueueScope, at: number, after: number): QueueReason | null {
  const { practitioner, window, filing, consent, payment } = e
  if (!allEvidence(e).every(item => isFresh(item.checkedAt, at, after))) return 'stale'
  // This pilot has no authority for a new year. Receipt reconciliation remains available.
  if (at < Date.UTC(2026,0,1,6) || at >= Date.UTC(2027,0,1,6)) return 'expired'
  if (practitioner.validUntil <= at || window.opensAt > at || window.closesAt <= at ||
    consent.grantedAt > consent.checkedAt || consent.expiresAt <= at) return 'expired'
  const decision = assessService({
    ...scope,
    // Monitoring is a separate optional product: never read, required or inferred here.
    activeMonitoring: false, verifiedRecipient: false, reminder: 'none',
    filing: filing.status, window: window.status,
    eligible: practitioner.eligible, practitionerVerified: practitioner.verified, capacity: practitioner.capacity,
    authorization: { ...consent.scope, valid: consent.status === 'valid' },
    payment: {
      ...payment.scope, status: payment.status, cents: payment.cents, currency: payment.currency,
      recurring: payment.recurring, priorServiceComplete: payment.priorServiceComplete,
    },
  })
  return decision.action === 'manual-filing-review' ? null : 'ineligible'
}

export function createQueue(): QueueLedger {
  return freeze<QueueLedger>({ version: 1, lastAt: 0, cases: [] })
}

/** Pure reducer. Refusals leave state unchanged, except that revoked/reversed evidence
 * found at handoff durably blocks the case. A corrupt ledger throws a generic error. */
export function reduceQueue(ledger: QueueLedger, input: unknown): QueueResult {
  const state = parseLedger(ledger)
  const refuse = (reason: QueueReason): QueueResult => ({ ledger: freeze(state), accepted: false, reason })
  const parsed = eventSchema.safeParse(input)
  if (!parsed.success) return refuse('invalid')
  const event = parsed.data
  if (event.at < state.lastAt) return refuse('clock')
  const current = state.cases.find(c => c.caseId === event.caseId)
  const commit = (next: QueueCase, reason: QueueReason | null = null): QueueResult => ({
    ledger: freeze<QueueLedger>({
      version: 1, lastAt: event.at,
      cases: current ? state.cases.map(c => c === current ? next : c) : [...state.cases, next],
    }),
    accepted: reason === null, reason,
  })

  if (event.type === 'enqueue') {
    const { consent, payment } = event.evidence
    if (current || state.cases.some(c => c.scope.pin === event.scope.pin ||
      c.consentRef === consent.consentRef || c.paymentRef === payment.paymentRef)) return refuse('duplicate')
    if (!allEvidence(event.evidence).every(item => isBound(item, event))) return refuse('scope')
    const failure = gate(event.evidence, event.scope, event.at, -1)
    if (failure) return refuse(failure)
    return commit({
      caseId: event.caseId, scope: event.scope, consentRef: consent.consentRef, paymentRef: payment.paymentRef,
      phase: 'queued', blocked: null, queuedAt: event.at, handedOffAt: null, operatorRef: null, receiptRef: null,
    })
  }

  if (!current) return refuse('not-found')
  if (!sameScope(event.scope, current.scope)) return refuse('scope')
  // Reconciliation records evidence only; the original hold is never cleared.
  // All actions other than receipt validation remain permanently blocked.
  if (current.blocked && event.type !== 'receipt') return refuse('blocked')

  switch (event.type) {
    case 'revoke':
      return event.consentRef === current.consentRef ? commit({ ...current, blocked: 'revoked' }) : refuse('scope')
    case 'reverse':
      return event.paymentRef === current.paymentRef ? commit({ ...current, blocked: 'reversed' }) : refuse('scope')
    case 'handoff': {
      const { evidence, review } = event
      // One handoff per case, ever: pending and unknown can never be retried.
      if (current.phase !== 'queued') return refuse('phase')
      if (![...allEvidence(evidence), review].every(item => isBound(item, current)) ||
        evidence.consent.consentRef !== current.consentRef ||
        evidence.payment.paymentRef !== current.paymentRef) return refuse('scope')
      if (evidence.consent.status === 'revoked') return commit({ ...current, blocked: 'revoked' }, 'blocked')
      if (evidence.payment.status === 'reversed') return commit({ ...current, blocked: 'reversed' }, 'blocked')
      // Everything must be rechecked after queueing, and reviewed after it was rechecked.
      const failure = gate(evidence, current.scope, event.at, current.queuedAt)
      if (failure) return refuse(failure)
      if (!isFresh(review.checkedAt, event.at, current.queuedAt) ||
        allEvidence(evidence).some(item => item.checkedAt > review.checkedAt)) return refuse('stale')
      if (review.decision !== 'approved' ||
        !review.officialAuthorization || !review.soleAuthority || !review.smartFileReady || !review.anonymizedSet || !review.signedOriginals || !review.evidenceComplete) return refuse('review')
      return commit({ ...current, phase: 'handed-off', handedOffAt: event.at, operatorRef: review.operatorRef })
    }
    case 'outcome':
      if (current.phase !== 'handed-off' && !(current.phase === 'pending' && event.outcome === 'unknown')) return refuse('phase')
      return commit({ ...current, phase: event.outcome })
    case 'receipt': {
      const { receipt } = event
      if (!isBound(receipt, current)) return refuse('scope')
      if (state.cases.some(c => c.receiptRef === receipt.receiptRef)) return refuse('duplicate')
      if (current.handedOffAt === null || current.phase === 'receipted') return refuse('phase')
      if (!isFresh(receipt.checkedAt, event.at, -1)) return refuse('stale')
      if (!receipt.verified || receipt.issuedAt < current.handedOffAt || receipt.issuedAt > receipt.checkedAt) return refuse('receipt')
      return commit({ ...current, phase: 'receipted', receiptRef: receipt.receiptRef })
    }
  }
}

/** Offline composition boundary, not a route or dispatcher. Re-evaluate the full
 * trusted service review; never treat a cached annual action as queue authority.
 * Monitoring opt-in is intentionally irrelevant to a separately paid filing.
 * Queue evidence must still be resolved independently by trusted adapters: this
 * does not authenticate payment/consent references or expand the 2026 pilot. */
export function enqueueReviewedCase(ledger: QueueLedger, review: ServiceReview, input: unknown): QueueResult {
  const state = parseLedger(ledger)
  const refuse = (reason: QueueReason): QueueResult => ({ ledger: freeze(state), accepted: false, reason })
  const parsed = eventSchema.safeParse(input)
  if (!parsed.success || parsed.data.type !== 'enqueue') return refuse('invalid')
  const event = parsed.data
  try {
    if (assessService(review).action !== 'manual-filing-review' ||
      review.pin !== event.scope.pin || review.ownerRef !== event.scope.ownerRef ||
      review.year !== event.scope.year || review.stage !== event.scope.stage) return refuse('review')
  } catch {
    return refuse('review')
  }
  // The reducer independently rechecks current scoped payment, authorization,
  // freshness, pilot year and duplicate identities. No handoff or filing occurs.
  return reduceQueue(state, event)
}

/** Optional trusted read-side snapshot. Not request JSON or admission authority.
 * The caller authenticates ownerRef separately and resolves one unambiguous last
 * known payment/admission observation. Absence of a queue row is NOT a refusal.
 * checkedAt records a fresh trusted observation, not a new attempt or settlement. */
const admissionStatusSchema = z.object({
  scope: scopeSchema, paymentRef: ref, at: time,
  payment: evidenceSchema.shape.payment,
  admission: bound.extend({
    paymentRef: ref, status: z.enum(['refused', 'admitted', 'unknown']), attemptedAt: time,
  }),
}).strict()
export type AdmissionStatusEvidence = z.infer<typeof admissionStatusSchema>

const customerMessages = {
  unavailable: 'Status is not available.',
  'paid-admission-review': 'The last recorded status shows your $149 payment settled, but queue admission was not completed. Manual review is needed. Filing status is not confirmed.',
  'under-review': 'Your case is awaiting operator review. Nothing has been confirmed as filed.',
  'with-operator': 'Your case is with an operator. Nothing has been confirmed as filed.',
  'awaiting-confirmation': 'We do not have a verified receipt yet. Filing is not confirmed.',
  'receipt-verified': 'A verified receipt is recorded for your case.',
  'on-hold': 'Your case is on hold and needs manual review.',
  'receipt-verified-on-hold': 'A verified receipt is recorded for your case. Your case remains on hold and needs manual review.',
} as const
export type CustomerStatus = { status: keyof typeof customerMessages; message: string }

export type OperatorExceptionReason = 'queued-review-required' | 'handoff-outcome-unconfirmed' |
  'payment-reversal-hold' | 'authorization-revocation-hold' | 'paid-admission-refused'
export type OperatorExceptionRow = {
  caseId: string; scope: QueueScope; paymentRef: string; consentRef: string | null;
  phase: QueueCase['phase'] | 'admission-refused'; hold: QueueCase['blocked']; receiptRef: string | null;
  admissionObservedAt: number | null; reasons: OperatorExceptionReason[]; nextInternalReview: string;
  /** This view never grants retry authority. A signal only: it enforces nothing.
   * `hold: null` means no ledger hold is recorded, not clearance to retry. */
  retryAuthority: 'none';
}

/** Internal offline read-side only. Feed a successful versioned replay, never a
 * replacement empty ledger after a replay hold. Optional admission observations
 * must be independently retained trusted snapshots, not reconstructed refusals.
 * No wall-clock filtering: old obligations must not age out of this view.
 * No latest-observation resolver, mutation, remedy, closing or action authority. */
export function operatorExceptions(ledger: QueueLedger,
  observations: readonly { caseId: string; evidence: AdmissionStatusEvidence }[] = [],
): { rows: OperatorExceptionRow[]; limits: readonly string[] } {
  const state = parseLedger(ledger)
  const rows = new Map<string, OperatorExceptionRow>()
  const nextInternalReview = 'Review the recorded case and obtain missing observations; do not infer filing or retry authority.'
  for (const c of state.cases) {
    const reasons: OperatorExceptionReason[] = []
    if (c.phase === 'queued') reasons.push('queued-review-required')
    else if (c.phase !== 'receipted') reasons.push('handoff-outcome-unconfirmed')
    if (c.blocked === 'reversed') reasons.push('payment-reversal-hold')
    if (c.blocked === 'revoked') reasons.push('authorization-revocation-hold')
    if (reasons.length) rows.set(c.caseId, {
      caseId: c.caseId, scope: c.scope, paymentRef: c.paymentRef, consentRef: c.consentRef,
      phase: c.phase, hold: c.blocked, receiptRef: c.receiptRef, admissionObservedAt: null,
      reasons, nextInternalReview, retryAuthority: 'none',
    })
  }
  const seen = new Map<string, string>()
  const identities = new Map<string, string>()
  for (const observation of observations) {
    const parsed = admissionStatusSchema.safeParse(observation.evidence)
    if (!ref.safeParse(observation.caseId).success || !parsed.success) throw new Error('operator exception evidence hold')
    const evidence = parsed.data
    const fingerprint = JSON.stringify(evidence)
    if (seen.has(observation.caseId) && seen.get(observation.caseId) !== fingerprint) throw new Error('operator exception evidence hold')
    seen.set(observation.caseId, fingerprint)
    for (const identity of ['pin:' + evidence.scope.pin, 'payment:' + evidence.paymentRef]) {
      if (identities.has(identity) && identities.get(identity) !== observation.caseId) throw new Error('operator exception evidence hold')
      identities.set(identity, observation.caseId)
    }
    // Validate the historical refusal at its own recorded clock, not the
    // global replay clock advanced by unrelated cases. Independently reject
    // collisions against the full replay before allowing that historical view.
    const target = { caseId: observation.caseId, scope: evidence.scope }
    if (state.cases.some(c => (c.caseId === target.caseId || c.scope.pin === target.scope.pin || c.paymentRef === evidence.paymentRef) &&
      (!isBound(c, target) || c.paymentRef !== evidence.paymentRef))) throw new Error('operator exception evidence hold')
    const status = customerStatus(createQueue(), observation.caseId, evidence.scope.ownerRef, evidence).status
    if (status !== 'paid-admission-review') throw new Error('operator exception evidence hold')
    // A later queued case wins over its historical admission refusal.
    if (state.cases.some(c => c.caseId === observation.caseId)) continue
    rows.set(observation.caseId, {
      caseId: observation.caseId, scope: evidence.scope, paymentRef: evidence.paymentRef,
      consentRef: null, phase: 'admission-refused', hold: null, receiptRef: null,
      admissionObservedAt: evidence.at, reasons: ['paid-admission-refused'], nextInternalReview,
      retryAuthority: 'none',
    })
  }
  return freeze({
    rows: [...rows.values()].sort((a, b) => a.caseId < b.caseId ? -1 : a.caseId > b.caseId ? 1 : 0),
    limits: [
      'Non-state-changing refusals, window closure, owner changes and review decisions are not retained by queue replay.',
      'Admission observations are historical snapshots, not current payment or authorization verification.',
      'This list is not a complete paid-case inventory and absence establishes neither nonfiling nor finality.',
      'Monitoring is separate and is not evaluated. Holds and verified receipts remain independent.',
      'Replay or observation conflicts require internal evidence review; never replace failed replay with an empty ledger.',
    ],
  })
}

/** Caller must authenticate the owner first. Returns fixed text only; a missing case and
 * an owner mismatch are indistinguishable. Optional evidence is read-only: it never
 * creates a case, retries admission, charges, files, or establishes a refund remedy.
 * Existing receipt/hold facts outrank a well-formed, identically bound snapshot. */
export function customerStatus(ledger: QueueLedger, caseId: string, ownerRef: string, context?: unknown): CustomerStatus {
  const state = parseLedger(ledger)
  const row = state.cases.find(c => c.caseId === caseId && c.scope.ownerRef === ownerRef)
  if (context !== undefined) {
    const unavailable: CustomerStatus = { status: 'unavailable', message: customerMessages.unavailable }
    const parsed = admissionStatusSchema.safeParse(context)
    if (!parsed.success) return unavailable
    const { scope, paymentRef, at, payment, admission } = parsed.data
    const target = { caseId, scope }
    if (scope.ownerRef !== ownerRef || !isBound(payment, target) || !isBound(admission, target) ||
      payment.paymentRef !== paymentRef || admission.paymentRef !== paymentRef) return unavailable
    // A partial collision is ambiguous, not evidence for a different paid case.
    if (state.cases.some(c => (c.caseId === caseId || c.scope.pin === scope.pin || c.paymentRef === paymentRef) &&
      (!isBound(c, target) || c.paymentRef !== paymentRef))) return unavailable
    if (payment.cents !== 14900 || payment.currency !== 'usd' || payment.recurring || payment.priorServiceComplete ||
      admission.attemptedAt > admission.checkedAt || payment.checkedAt < admission.attemptedAt ||
      payment.checkedAt > at || admission.checkedAt > at) return unavailable
    if (!(row?.blocked || row?.phase === 'receipted')) {
      if (payment.status !== 'settled' || at < state.lastAt ||
        !isFresh(payment.checkedAt, at, -1) || !isFresh(admission.checkedAt, at, -1)) return unavailable
      if (!row) {
        if (admission.status !== 'refused') return unavailable
        return { status: 'paid-admission-review', message: customerMessages['paid-admission-review'] }
      }
    }
  }
  const phases = {
    queued: 'under-review', 'handed-off': 'with-operator', pending: 'awaiting-confirmation',
    unknown: 'awaiting-confirmation', receipted: 'receipt-verified',
  } as const
  const status = !row ? 'unavailable'
    : row.blocked ? (row.phase === 'receipted' ? 'receipt-verified-on-hold' : 'on-hold')
    : phases[row.phase]
  return { status, message: customerMessages[status] }
}
