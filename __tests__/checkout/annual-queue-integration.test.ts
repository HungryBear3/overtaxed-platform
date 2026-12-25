/** @jest-environment node */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AnnualMonitor } from '@/lib/commerce/annual-monitor'
import { assessService, type ServiceReview } from '@/lib/commerce/assessor-service'
import { createQueue, reduceQueue, enqueueReviewedCase, type QueueEvent } from '@/lib/commerce/assessor-queue'

const at = Date.UTC(2026, 5, 1)
const scope = { pin: '14000000000000', ownerRef: 'synthetic-owner', year: 2026, stage: 'assessor' } as const
const paid: ServiceReview = {
  ...scope, activeMonitoring: false, verifiedRecipient: true, reminder: 'none',
  filing: 'none', window: 'verified-open', eligible: true, practitionerVerified: true, capacity: true,
  authorization: { ...scope, valid: true },
  payment: { ...scope, status: 'settled', cents: 14900, currency: 'usd', recurring: false, priorServiceComplete: false },
}
function event(): Extract<QueueEvent, {type: 'enqueue'}> {
  const bound = { scope, caseId: 'synthetic-case', checkedAt: at }
  return { type: 'enqueue', caseId: bound.caseId, scope, at, evidence: {
    practitioner: { ...bound, verified: true, eligible: true, capacity: true, validUntil: at + 60000 },
    window: { ...bound, status: 'verified-open', opensAt: at - 60000, closesAt: at + 60000 },
    filing: { ...bound, status: 'none' },
    consent: { ...bound, consentRef: 'synthetic-consent', status: 'valid', grantedAt: at - 1000, expiresAt: at + 60000 },
    payment: { ...bound, paymentRef: 'synthetic-payment', status: 'settled', cents: 14900, currency: 'usd', recurring: false, priorServiceComplete: false },
  } }
}
let dir: string, monitor: AnnualMonitor
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'annual-queue-')); monitor = AnnualMonitor.create(join(dir, 'ledger.jsonl')) })
afterEach(() => rmSync(dir, { recursive: true, force: true }))

test('optional annual consent never gates a separately authorized one-time queue case', () => {
  expect(monitor.check(paid)).toMatchObject({ action: 'hold', remind: false })
  const admitted = enqueueReviewedCase(createQueue(), paid, event())
  expect(admitted.accepted).toBe(true)
  expect(admitted.ledger.cases[0]).toMatchObject({ phase: 'queued', handedOffAt: null, receiptRef: null })
  expect(() => monitor.optIn(paid, false)).toThrow()
  monitor.optIn(paid, true)
  monitor.unsubscribe(scope)
  expect(monitor.reserve(paid)).toMatchObject({ action: 'hold', remind: false, reserved: false })
  expect(enqueueReviewedCase(createQueue(), paid, event()).accepted).toBe(true)
})

test('annual repeat requires new year authorization and a fresh one-time $149 purchase, never autocharges or files', () => {
  monitor.optIn(paid, true)
  const next: ServiceReview = { ...paid, year: 2027, payment: { ...paid.payment!, priorServiceComplete: true } }
  expect(monitor.check(next)).toEqual({ action: 'request-new-authorization', remind: true, reserved: false })
  const authorized = { ...next, authorization: { ...scope, year: 2027, valid: true } }
  expect(monitor.check(authorized)).toEqual({ action: 'offer-one-time-149', remind: true, reserved: false })
  const fresh = { ...authorized, payment: { ...paid.payment!, year: 2027 } }
  expect(monitor.check(fresh)).toEqual({ action: 'manual-filing-review', remind: false, reserved: false })
  // A future-year decision is NOT current pilot queue authority, even when paid.
  expect(enqueueReviewedCase(createQueue(), fresh, event())).toMatchObject({ accepted: false, reason: 'review', ledger: { cases: [] } })
  const futureEvent = JSON.parse(JSON.stringify(event()))
  futureEvent.scope.year = 2027
  Object.values(futureEvent.evidence).forEach((value: any) => { value.scope.year = 2027 })
  expect(enqueueReviewedCase(createQueue(), fresh, futureEvent).accepted).toBe(false)
  monitor.unsubscribe(scope)
  expect(new AnnualMonitor(join(dir, 'ledger.jsonl')).reserve(authorized)).toEqual({ action: 'hold', remind: false, reserved: false })
  expect(assessService(fresh)).toEqual({ action: 'manual-filing-review', remind: false })
})

test.each([
  { ownerRef: 'different-owner' }, { pin: '14000000000001' },
  { authorization: null }, { payment: null }, { filing: 'unknown' },
  { window: 'closed' }, { capacity: false }, { eligible: false },
  { payment: { ...paid.payment!, recurring: true } },
  { payment: { ...paid.payment!, priorServiceComplete: true } },
  { authorization: { ...scope, valid: false } },
] as Partial<ServiceReview>[])('does not borrow a valid queue event to bypass the service review: %j', patch => {
  const ledger = createQueue()
  expect(reduceQueue(ledger, event()).accepted).toBe(true)
  expect(enqueueReviewedCase(ledger, { ...paid, ...patch }, event())).toMatchObject({ accepted: false, reason: 'review', ledger })
})

test('a stale decision cannot bypass fresh queue evidence, replay or event type checks', () => {
  const stale = event(); stale.evidence.consent.status = 'revoked'
  expect(enqueueReviewedCase(createQueue(), paid, stale).accepted).toBe(false)
  const first = enqueueReviewedCase(createQueue(), paid, event())
  expect(enqueueReviewedCase(first.ledger, paid, event())).toMatchObject({ accepted: false, reason: 'duplicate' })
  expect(enqueueReviewedCase(first.ledger, paid, { type: 'revoke', at, caseId: 'synthetic-case', scope, consentRef: 'synthetic-consent' })).toMatchObject({ accepted: false, ledger: first.ledger })
})
