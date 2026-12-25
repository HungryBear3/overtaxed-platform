/** @jest-environment node */
import {
  createQueue, customerStatus, reduceQueue, MAX_EVIDENCE_AGE_MS,
  type QueueLedger, type CustomerStatus,
} from '../../lib/commerce/assessor-queue'
import { at, scope, enqueue, handoff } from '../../test-support/queue-replay-fixture'

// The optional-argument call reaches the original real projector during RED.
const project: (ledger: QueueLedger, caseId: string, ownerRef: string, context?: unknown) => CustomerStatus = customerStatus
const unavailable = { status: 'unavailable', message: 'Status is not available.' }
const expected = {
  status: 'paid-admission-review',
  message: 'The last recorded status shows your $149 payment settled, but queue admission was not completed. Manual review is needed. Filing status is not confirmed.',
}
function fixture() {
  const event = enqueue()
  if (event.type !== 'enqueue') throw new Error('fixture')
  event.evidence.window.status = 'closed'
  const result = reduceQueue(createQueue(), event)
  expect(result).toMatchObject({ accepted: false, reason: 'ineligible' })
  expect(result.ledger.cases).toEqual([])
  return {
    ledger: result.ledger,
    context: {
      scope, paymentRef: event.evidence.payment.paymentRef, at: at + 2000,
      payment: { ...event.evidence.payment, checkedAt: at + 2000 },
      admission: {
        caseId: event.caseId, scope, paymentRef: event.evidence.payment.paymentRef,
        status: 'refused', attemptedAt: at, checkedAt: at + 1000,
      },
    },
  }
}
const read = (ledger: QueueLedger, context: unknown, owner = scope.ownerRef as string, id = 'synthetic-case') =>
  project(ledger, id, owner, context)

test('projects an actual paid enqueue refusal without creating a queue case or mutating inputs', () => {
  const { ledger, context } = fixture()
  const before = JSON.stringify({ ledger, context })
  expect(read(ledger, context)).toEqual(expected)
  expect(read(ledger, context)).toEqual(expected)
  expect(JSON.stringify({ ledger, context })).toBe(before)
  expect(Object.isFrozen(context)).toBe(false)
  expect(customerStatus(ledger, 'synthetic-case', scope.ownerRef)).toEqual(unavailable)
  expect(Object.keys(read(ledger, context)).sort()).toEqual(['message', 'status'])
  expect(JSON.stringify(read(ledger, context))).not.toMatch(/synthetic|14000000000000|refund|retry|charge again|nothing.*filed/i)
})

test('owner mismatch and missing case are indistinguishable from missing payment evidence', () => {
  const { ledger, context } = fixture()
  expect(read(ledger, context, 'foreign')).toEqual(unavailable)
  expect(read(ledger, context, '', 'synthetic-case')).toEqual(unavailable)
  expect(read(ledger, context, scope.ownerRef, 'missing')).toEqual(unavailable)
  expect(read(ledger, undefined)).toEqual(unavailable)
})

test.each(['caseId', 'pin', 'ownerRef', 'year', 'stage', 'paymentRef'])('requires exact %s binding on each evidence item', field => {
  const { ledger, context } = fixture()
  for (const section of ['payment', 'admission'] as const) {
    const copy = structuredClone(context)
    const row = copy[section] as any
    if (field === 'caseId') row.caseId = 'foreign-case'
    else if (field === 'paymentRef') row.paymentRef = 'foreign-payment'
    else row.scope = { ...row.scope, [field]: ({ pin: '14000000000001', ownerRef: 'foreign', year: 2027, stage: 'bor' } as any)[field] }
    expect(read(ledger, copy)).toEqual(unavailable)
  }
})

test.each([
  { status: 'reversed' }, { status: 'unknown' }, { cents: 6900 }, { cents: 14900.1 },
  { currency: 'USD' }, { recurring: true }, { priorServiceComplete: true },
  { paymentRef: '' }, { checkedAt: at - 1 }, { checkedAt: at + 2001 },
])('does not project settlement from invalid or reversed payment %j', change => {
  const { ledger, context } = fixture()
  expect(read(ledger, { ...context, payment: { ...context.payment, ...change } })).toEqual(unavailable)
})

test.each([
  { status: 'admitted' }, { status: 'unknown' }, { attemptedAt: at + 1001 },
  { checkedAt: at - 1 }, { checkedAt: at + 2001 }, { paymentRef: 'other' },
])('requires a well-ordered recorded admission refusal %j', change => {
  const { ledger, context } = fixture()
  expect(read(ledger, { ...context, admission: { ...context.admission, ...change } })).toEqual(unavailable)
})

test('malformed, incomplete, ambiguous and stale snapshots fail closed', () => {
  const { ledger, context } = fixture()
  for (const invalid of [null, {}, [], [context, context], { ...context, extra: true },
    { ...context, at: NaN }, { ...context, payment: null }, { ...context, admission: null },
    { ...context, payment: [context.payment, context.payment] },
    { ...context, admission: [context.admission, context.admission] },
    { ...context, scope: { ...scope, pin: '14000000000001' } },
    { ...context, paymentRef: 'other-payment' },
    { ...context, at: context.at + MAX_EVIDENCE_AGE_MS + 1 },
  ]) expect(read(ledger, invalid)).toEqual(unavailable)
})

function apply(ledger: QueueLedger, event: unknown) {
  const next = reduceQueue(ledger, event)
  expect(next.accepted).toBe(true)
  return next.ledger
}
function queued() { return apply(createQueue(), enqueue()) }

test('existing queue status, receipt and permanent hold take precedence over admission failure', () => {
  const { context } = fixture()
  const q = queued()
  const handed = apply(q, handoff())
  const base = { caseId: 'synthetic-case', scope }
  const receipt = { ...base, type: 'receipt', at: at + 1500, receipt: { ...base, checkedAt: at + 1500, issuedAt: at + 1500, receiptRef: 'synthetic-receipt', verified: true } }
  const receipted = apply(handed, receipt)
  const hold = { ...base, type: 'reverse', at: at + 1900, paymentRef: context.paymentRef }
  for (const ledger of [q, handed, receipted, apply(handed, hold), apply(receipted, hold)]) {
    const before = JSON.stringify(ledger)
    expect(read(ledger, context)).toEqual(customerStatus(ledger, base.caseId, scope.ownerRef))
    const row = ledger.cases[0]
    expect(read(ledger, { ...context, payment: { ...context.payment, status: 'reversed' } })).toEqual(
      row.blocked || row.phase === 'receipted' ? customerStatus(ledger, base.caseId, scope.ownerRef) : unavailable,
    )
    expect(read(ledger, context, 'foreign')).toEqual(unavailable)
    expect(read(ledger, context, scope.ownerRef, 'missing')).toEqual(unavailable)
    expect(read(ledger, { ...context, paymentRef: 'other-payment' })).toEqual(unavailable)
    expect(JSON.stringify(ledger)).toBe(before)
  }
})

test('malformed chronology cannot bypass validation through permanent hold precedence', () => {
  const { context } = fixture()
  const held = apply(apply(queued(), handoff()), {
    caseId: 'synthetic-case', scope, type: 'reverse', at: at + 1900, paymentRef: context.paymentRef,
  })
  for (const invalid of [
    { ...context, admission: { ...context.admission, attemptedAt: context.at + 1 } },
    { ...context, admission: { ...context.admission, checkedAt: context.at + 1 } },
    { ...context, payment: { ...context.payment, checkedAt: context.at + 1 } },
    { ...context, payment: { ...context.payment, checkedAt: at - 1 } },
  ]) expect(read(held, invalid)).toEqual(unavailable)
})

test('conflicting ledger identities and corrupt history cannot create a paid-admission view', () => {
  const { context } = fixture()
  const q = queued()
  const other = { ...q, cases: q.cases.map(row => ({ ...row, caseId: 'other-case' })) }
  expect(read(other, context)).toEqual(unavailable)
  expect(() => read({ ...q, cases: [q.cases[0], q.cases[0]] }, context)).toThrow('assessor-queue ledger hold')
})

test('2027 read-only reconciliation does not reopen admission for an existing 2026 payment', () => {
  const { context } = fixture()
  const late = Date.UTC(2027, 0, 2, 6)
  const snapshot = { ...context, at: late, payment: { ...context.payment, checkedAt: late }, admission: { ...context.admission, checkedAt: late } }
  expect(read(createQueue(), snapshot)).toEqual(expected)
  const event = enqueue()
  if (event.type !== 'enqueue') throw new Error('fixture')
  event.at = late
  for (const row of Object.values(event.evidence)) row.checkedAt = late
  event.evidence.window.closesAt = late + 60000
  event.evidence.practitioner.validUntil = late + 60000
  event.evidence.consent.expiresAt = late + 60000
  expect(reduceQueue(createQueue(), event)).toMatchObject({ accepted: false, reason: 'expired', ledger: { cases: [] } })
})
