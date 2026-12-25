import {
  MAX_EVIDENCE_AGE_MS, createQueue, customerStatus, reduceQueue,
  type QueueEvidence, type QueueLedger, type QueueScope,
} from '@/lib/commerce/assessor-queue'

const T0 = Date.UTC(2026, 5, 1)
const DAY = 24 * 60 * 60 * 1000
const scope: QueueScope = { pin: '14000000000000', ownerRef: 'owner-private', year: 2026, stage: 'assessor' }
const otherScope: QueueScope = { ...scope, pin: '14000000000001' }

function evidence(caseId: string, checkedAt: number, s: QueueScope, tag: string): QueueEvidence {
  const bound = { caseId, scope: s, checkedAt }
  return {
    practitioner: { ...bound, verified: true, eligible: true, capacity: true, validUntil: T0 + DAY },
    window: { ...bound, status: 'verified-open', opensAt: T0 - DAY, closesAt: T0 + DAY },
    filing: { ...bound, status: 'none' },
    consent: { ...bound, consentRef: `consent-private-${tag}`, status: 'valid', grantedAt: T0 - 1000, expiresAt: T0 + DAY },
    payment: {
      ...bound, paymentRef: `payment-private-${tag}`, status: 'settled', cents: 14900,
      currency: 'usd', recurring: false, priorServiceComplete: false,
    },
  }
}
const patch = (e: QueueEvidence, section: keyof QueueEvidence, change: object) =>
  ({ ...e, [section]: { ...e[section], ...change } })
const enqueue = (at = T0, id = 'case-a', s = scope, tag = 'a') =>
  ({ type: 'enqueue', at, caseId: id, scope: s, evidence: evidence(id, at, s, tag) })
const handoff = (at = T0 + 1000, id = 'case-a', s = scope, tag = 'a') => ({
  type: 'handoff', at, caseId: id, scope: s, evidence: evidence(id, at, s, tag),
  review: { caseId: id, scope: s, checkedAt: at, operatorRef: 'operator-private', decision: 'approved',
    officialAuthorization: true, soleAuthority: true, smartFileReady: true, anonymizedSet: true, signedOriginals: true, evidenceComplete: true },
})
const outcome = (at: number, value: string) => ({ type: 'outcome', at, caseId: 'case-a', scope, outcome: value })
const receipt = (at: number, id = 'case-a', s = scope, receiptRef = 'receipt-private') => ({
  type: 'receipt', at, caseId: id, scope: s,
  receipt: { caseId: id, scope: s, checkedAt: at, issuedAt: at, receiptRef, verified: true },
})
const revoke = (at: number) => ({ type: 'revoke', at, caseId: 'case-a', scope, consentRef: 'consent-private-a' })
const reverse = (at: number) => ({ type: 'reverse', at, caseId: 'case-a', scope, paymentRef: 'payment-private-a' })

function run(...events: unknown[]): QueueLedger {
  return events.reduce<QueueLedger>((ledger, event) => {
    const result = reduceQueue(ledger, event)
    expect(result).toMatchObject({ accepted: true, reason: null })
    return result.ledger
  }, createQueue())
}
function refused(ledger: QueueLedger, event: unknown, reason: string) {
  const result = reduceQueue(ledger, event)
  expect(result).toMatchObject({ accepted: false, reason })
  expect(result.ledger).toEqual(ledger)
}
const status = (ledger: QueueLedger) => customerStatus(ledger, 'case-a', scope.ownerRef).status

test('tracks one case from review to a verified receipt', () => {
  let ledger = run(enqueue())
  expect(status(ledger)).toBe('under-review')
  ledger = run(enqueue(), handoff())
  expect(status(ledger)).toBe('with-operator')
  ledger = run(enqueue(), handoff(), outcome(T0 + 2000, 'pending'))
  expect(status(ledger)).toBe('awaiting-confirmation')
  ledger = run(enqueue(), handoff(), outcome(T0 + 2000, 'pending'), receipt(T0 + 3000))
  expect(status(ledger)).toBe('receipt-verified')
})

const badEvidence: [keyof QueueEvidence, object, string][] = [
  ['practitioner', { verified: false }, 'ineligible'],
  ['practitioner', { eligible: false }, 'ineligible'],
  ['practitioner', { capacity: false }, 'ineligible'],
  ['practitioner', { validUntil: T0 }, 'expired'],
  ['practitioner', { checkedAt: T0 - MAX_EVIDENCE_AGE_MS - 1 }, 'stale'],
  ['window', { status: 'closed' }, 'ineligible'],
  ['window', { status: 'unverified' }, 'ineligible'],
  ['window', { closesAt: T0 }, 'expired'],
  ['window', { opensAt: T0 + 1 }, 'expired'],
  ['window', { checkedAt: T0 + 1 }, 'stale'],
  ['filing', { status: 'filed' }, 'ineligible'],
  ['filing', { status: 'in-flight' }, 'ineligible'],
  ['filing', { status: 'unknown' }, 'ineligible'],
  ['consent', { status: 'revoked' }, 'ineligible'],
  ['consent', { status: 'unknown' }, 'ineligible'],
  ['consent', { expiresAt: T0 }, 'expired'],
  ['consent', { grantedAt: T0 + 1 }, 'expired'],
  ['consent', { caseId: 'case-b' }, 'scope'],
  ['consent', { scope: { ...scope, ownerRef: 'other' } }, 'scope'],
  ['payment', { status: 'reversed' }, 'ineligible'],
  ['payment', { status: 'unknown' }, 'ineligible'],
  ['payment', { cents: 6900 }, 'ineligible'],
  ['payment', { currency: 'eur' }, 'ineligible'],
  ['payment', { recurring: true }, 'ineligible'],
  ['payment', { priorServiceComplete: true }, 'ineligible'],
  ['payment', { scope: otherScope }, 'scope'],
  ['payment', { scope: { ...scope, year: 2027 } }, 'invalid'],
]
test.each(badEvidence)('refuses enqueue with %s %j', (section, change, reason) => {
  const event = enqueue()
  refused(createQueue(), { ...event, evidence: patch(event.evidence, section, change) }, reason)
})

test('refuses malformed and out-of-scope events', () => {
  const event = enqueue()
  for (const bad of [
    null, {}, { ...event, type: 'file' }, { ...event, extra: true }, { ...event, at: NaN },
    { ...event, scope: { ...scope, year: 2027 } }, { ...event, scope: { ...scope, stage: 'bor' } },
    { ...event, scope: { ...scope, pin: '1400000000000' } },
  ]) refused(createQueue(), bad, 'invalid')
})

test('handoff requires evidence rechecked after queueing', () => {
  const ledger = run(enqueue())
  refused(ledger, { ...handoff(), evidence: evidence('case-a', T0, scope, 'a') }, 'stale')
  const late = handoff(T0 + MAX_EVIDENCE_AGE_MS + 5000)
  refused(ledger, { ...late, evidence: patch(late.evidence, 'window', { checkedAt: T0 + 1 }) }, 'stale')
  refused(ledger, handoff(T0 + DAY), 'expired')
  expect(reduceQueue(ledger, handoff()).accepted).toBe(true)
})

test('handoff requires approved, case-bound review of the current evidence', () => {
  const ledger = run(enqueue())
  const event = handoff()
  const withReview = (change: object) => ({ ...event, review: { ...event.review, ...change } })
  refused(ledger, withReview({ decision: 'declined' }), 'review')
  refused(ledger, withReview({ caseId: 'case-b' }), 'scope')
  refused(ledger, withReview({ checkedAt: event.at - 1 }), 'stale')
  refused(ledger, { ...event, evidence: patch(event.evidence, 'payment', { paymentRef: 'swapped' }) }, 'scope')
  refused(ledger, { ...event, evidence: patch(event.evidence, 'consent', { consentRef: 'swapped' }) }, 'scope')
})

const adverse: [keyof QueueEvidence, string][] = [['consent', 'revoked'], ['payment', 'reversed']]
test.each(adverse)('%s %s found at recheck blocks the case permanently', (section, value) => {
  const event = handoff()
  const result = reduceQueue(run(enqueue()), { ...event, evidence: patch(event.evidence, section, { status: value }) })
  expect(result).toMatchObject({ accepted: false, reason: 'blocked' })
  expect(result.ledger.cases[0]).toMatchObject({ phase: 'queued', blocked: value })
  expect(status(result.ledger)).toBe('on-hold')
  refused(result.ledger, handoff(T0 + 2000), 'blocked')
})

test.each([['revoke', revoke], ['reverse', reverse]] as const)('%s holds a case before and after handoff', (_name, block) => {
  const queued = run(enqueue(), block(T0 + 500))
  refused(queued, handoff(), 'blocked')
  const handedOff = run(enqueue(), handoff(), block(T0 + 2000))
  expect(reduceQueue(handedOff, receipt(T0 + 3000)).accepted).toBe(true)
  refused(handedOff, outcome(T0 + 3000, 'pending'), 'blocked')
  const receipted = run(enqueue(), handoff(), receipt(T0 + 2000), block(T0 + 3000))
  expect(receipted.cases[0].receiptRef).toBe('receipt-private')
  for (const ledger of [queued, handedOff]) expect(status(ledger)).toBe('on-hold')
  expect(status(receipted)).toBe('receipt-verified-on-hold')
})

test('rejects duplicate cases, PINs, payments and consents', () => {
  const ledger = run(enqueue())
  const second = enqueue(T0 + 1, 'case-b', otherScope, 'b')
  refused(ledger, enqueue(T0 + 1), 'duplicate')
  refused(ledger, enqueue(T0 + 1, 'case-b', scope, 'b'), 'duplicate')
  refused(ledger, { ...second, evidence: patch(second.evidence, 'payment', { paymentRef: 'payment-private-a' }) }, 'duplicate')
  refused(ledger, { ...second, evidence: patch(second.evidence, 'consent', { consentRef: 'consent-private-a' }) }, 'duplicate')
  expect(reduceQueue(ledger, second).accepted).toBe(true)
})

test('pending and unknown never retry, regress or infer success', () => {
  refused(run(enqueue()), outcome(T0 + 1000, 'pending'), 'phase')
  const pending = run(enqueue(), handoff(), outcome(T0 + 2000, 'pending'))
  const unknown = run(enqueue(), handoff(), outcome(T0 + 2000, 'pending'), outcome(T0 + 3000, 'unknown'))
  for (const ledger of [pending, unknown]) {
    refused(ledger, handoff(T0 + 4000), 'phase')
    refused(ledger, outcome(T0 + 4000, 'pending'), 'phase')
    refused(ledger, outcome(T0 + 4000, 'filed'), 'invalid')
    expect(status(ledger)).toBe('awaiting-confirmation')
  }
  expect(status(reduceQueue(unknown, receipt(T0 + 4000)).ledger)).toBe('receipt-verified')
})

test('receipts are verified, case-bound and unique across cases', () => {
  refused(run(enqueue()), receipt(T0 + 1000), 'phase')
  const both = run(
    enqueue(), enqueue(T0 + 1, 'case-b', otherScope, 'b'),
    handoff(), handoff(T0 + 1001, 'case-b', otherScope, 'b'),
  )
  const event = receipt(T0 + 2000)
  const withReceipt = (change: object) => ({ ...event, receipt: { ...event.receipt, ...change } })
  refused(both, withReceipt({ verified: false }), 'receipt')
  refused(both, withReceipt({ issuedAt: T0 + 999 }), 'receipt')
  refused(both, withReceipt({ issuedAt: T0 + 2001 }), 'receipt')
  refused(both, withReceipt({ checkedAt: T0 + 2001 }), 'stale')
  refused(both, withReceipt({ caseId: 'case-b' }), 'scope')
  refused(both, withReceipt({ scope: otherScope }), 'scope')
  const accepted = reduceQueue(both, event)
  expect(accepted.accepted).toBe(true)
  refused(accepted.ledger, receipt(T0 + 3000), 'duplicate')
  refused(accepted.ledger, receipt(T0 + 3000, 'case-b', otherScope), 'duplicate')
  refused(accepted.ledger, receipt(T0 + 3000, 'case-a', scope, 'receipt-second'), 'phase')
})

test('refuses unknown cases, mismatched events and clock rollback', () => {
  const ledger = run(enqueue())
  refused(createQueue(), handoff(), 'not-found')
  refused(ledger, { ...revoke(T0 + 1), scope: otherScope }, 'scope')
  refused(ledger, { ...revoke(T0 + 1), consentRef: 'other' }, 'scope')
  refused(ledger, { ...reverse(T0 + 1), paymentRef: 'other' }, 'scope')
  refused(ledger, handoff(T0 - 1), 'clock')
})

test('never mutates or aliases inputs and returns a frozen ledger', () => {
  const ledger: QueueLedger = { version: 1, lastAt: 0, cases: [] }
  const event = enqueue()
  const before = JSON.stringify({ ledger, event })
  const next = reduceQueue(ledger, event).ledger
  expect(JSON.stringify({ ledger, event })).toBe(before)
  expect(Object.isFrozen(ledger)).toBe(false)
  expect(Object.isFrozen(event.evidence)).toBe(false)
  expect(next.cases[0].scope).not.toBe(event.scope)
  for (const value of [next, next.cases, next.cases[0], next.cases[0].scope]) expect(Object.isFrozen(value)).toBe(true)
})

test('customer projection exposes only fixed status text', () => {
  const ledgers = [
    run(enqueue()), run(enqueue(), handoff()), run(enqueue(), handoff(), outcome(T0 + 2000, 'unknown')),
    run(enqueue(), handoff(), receipt(T0 + 2000)), run(enqueue(), revoke(T0 + 1)), run(enqueue(), reverse(T0 + 1)),
  ]
  for (const ledger of ledgers) {
    const view = customerStatus(ledger, 'case-a', scope.ownerRef)
    expect(Object.keys(view).sort()).toEqual(['message', 'status'])
    const text = JSON.stringify(view)
    for (const secret of ['private', 'case-a', scope.pin, String(T0), '14900', 'revoked', 'reversed']) expect(text).not.toContain(secret)
    const wrongOwner = customerStatus(ledger, 'case-a', 'other')
    expect(wrongOwner.status).toBe('unavailable')
    expect(wrongOwner).toEqual(customerStatus(ledger, 'missing', scope.ownerRef))
  }
})

test.each(['officialAuthorization','soleAuthority','smartFileReady','anonymizedSet','signedOriginals','evidenceComplete'])('operator handoff requires %s', field => {
  const event = handoff()
  refused(run(enqueue()), {...event, review:{...event.review, [field]:false}}, 'review')
})
test('no queue entry after the Chicago year boundary, even with open evidence', () => {
  const at = Date.UTC(2027,0,1,6)
  const item = enqueue(at)
  item.evidence.window.closesAt = at + DAY
  item.evidence.practitioner.validUntil = at + DAY
  item.evidence.consent.expiresAt = at + DAY
  refused(createQueue(), item, 'expired')
})
test('corrupt ledgers fail closed without leaking contents', () => {
  const ledger = run(enqueue())
  const row = ledger.cases[0]
  for (const cases of [[row, row], [{ ...row, phase: 'receipted' as const }], [{ ...row, queuedAt: T0 + 1 }]]) {
    const corrupt: QueueLedger = { ...ledger, cases }
    expect(() => reduceQueue(corrupt, handoff())).toThrow(/^assessor-queue ledger hold$/)
    expect(() => customerStatus(corrupt, 'case-a', scope.ownerRef)).toThrow(/^assessor-queue ledger hold$/)
  }
})

const heldReceiptView = {
  status: 'receipt-verified-on-hold',
  message: 'A verified receipt is recorded for your case. Your case remains on hold and needs manual review.',
}
test.each([['revoked', revoke], ['reversed', reverse]] as const)(
  'late receipt preserves %s through every custody phase and both event orders', (blocked, block) => {
    const late = Date.UTC(2027, 0, 2, 6)
    for (const phase of ['handed-off', 'pending', 'unknown']) {
      const history = [enqueue(), handoff(), ...(phase === 'handed-off' ? [] : [outcome(T0 + 1500, phase)])]
      const held = run(...history, block(T0 + 2000))
      const result = reduceQueue(held, receipt(late))
      expect(result).toMatchObject({ accepted: true, reason: null })
      expect(result.ledger.cases[0]).toEqual({ ...held.cases[0], phase: 'receipted', receiptRef: 'receipt-private' })
      expect(result.ledger.version).toBe(1)
      const reopened = JSON.parse(JSON.stringify(result.ledger))
      expect(customerStatus(reopened, 'case-a', scope.ownerRef)).toEqual(heldReceiptView)
      expect(customerStatus(reopened, 'case-a', 'other')).toEqual({ status: 'unavailable', message: 'Status is not available.' })
      expect(customerStatus(reopened, 'missing', scope.ownerRef)).toEqual(customerStatus(reopened, 'case-a', 'other'))
      refused(reopened, handoff(late + 1), 'blocked')
      refused(reopened, outcome(late + 1, 'pending'), 'blocked')
      refused(reopened, enqueue(late + 1), 'duplicate')
      refused(reopened, receipt(late + 1), 'duplicate')
      refused(reopened, receipt(late + 1, 'case-a', scope, 'second-receipt'), 'phase')
      refused(reopened, revoke(late + 1), 'blocked')
      refused(reopened, reverse(late + 1), 'blocked')
      const oppositeOrder = run(...history, receipt(T0 + 2000), block(late))
      expect(oppositeOrder.cases[0]).toEqual(reopened.cases[0])
      expect(customerStatus(oppositeOrder, 'case-a', scope.ownerRef)).toEqual(heldReceiptView)
      expect(reopened.cases[0].blocked).toBe(blocked)
    }
  },
)

test.each([revoke, reverse])('invalid reconciliation never changes an existing hold', block => {
  const held = run(enqueue(), handoff(), block(T0 + 2000))
  const event = receipt(T0 + MAX_EVIDENCE_AGE_MS + 3000)
  const altered = (change: object) => ({ ...event, receipt: { ...event.receipt, ...change } })
  refused(held, { ...event, scope: otherScope }, 'scope')
  refused(held, altered({ scope: otherScope }), 'scope')
  refused(held, altered({ caseId: 'wrong-case' }), 'scope')
  refused(held, altered({ scope: { ...scope, ownerRef: 'foreign-owner' } }), 'scope')
  refused(held, altered({ scope: { ...scope, year: 2027 } }), 'invalid')
  refused(held, altered({ scope: { ...scope, stage: 'bor' } }), 'invalid')
  refused(held, altered({ checkedAt: event.at - MAX_EVIDENCE_AGE_MS - 1 }), 'stale')
  refused(held, altered({ checkedAt: event.at + 1 }), 'stale')
  refused(held, altered({ verified: false }), 'receipt')
  refused(held, altered({ issuedAt: T0 + 999 }), 'receipt')
  refused(held, altered({ issuedAt: event.at + 1 }), 'receipt')
  refused(held, altered({ receiptRef: '' }), 'invalid')
  refused(held, { ...event, extra: true }, 'invalid')
  refused(held, receipt(T0 + 1999), 'clock')
  refused(run(enqueue(), block(T0 + 500)), receipt(T0 + 1000), 'phase')
  const both = run(enqueue(), enqueue(T0 + 1, 'case-b', otherScope, 'b'), handoff(),
    handoff(T0 + 1001, 'case-b', otherScope, 'b'), receipt(T0 + 1500, 'case-b', otherScope), block(T0 + 2000))
  refused(both, event, 'duplicate')
  expect(customerStatus(held, 'case-a', scope.ownerRef)).toEqual({ status: 'on-hold', message: 'Your case is on hold and needs manual review.' })
})
