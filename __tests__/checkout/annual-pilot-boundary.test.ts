/** @jest-environment node */
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AnnualMonitor } from '../../lib/commerce/annual-monitor'
import type { ServiceReview } from '../../lib/commerce/assessor-service'
import { review as paidReview } from '../../test-support/queue-replay-fixture'

const start = Date.UTC(2026, 0, 1, 6)
const cutoff = Date.UTC(2027, 0, 1, 6)
const scope = { pin: paidReview.pin, ownerRef: paidReview.ownerRef, year: 2026, stage: 'assessor' } as const
const paid: ServiceReview = { ...paidReview, activeMonitoring: true, verifiedRecipient: true }
const candidate: ServiceReview = { ...paid, payment: null }
const hold = { action: 'hold', remind: false, reserved: false }
let dir: string, path: string, monitor: AnnualMonitor, now: number
let consent: { scope: typeof scope; monitoring: string; recipient: string; filingAuthorization: string }
let reads: number
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'annual-pilot-'))
  path = join(dir, 'ledger.jsonl')
  monitor = AnnualMonitor.create(path)
  monitor.optIn(paid, true)
  now = cutoff - 1
  reads = 0
  consent = { scope, monitoring: 'opted-in', recipient: 'eligible', filingAuthorization: 'valid' }
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))
const boundary = () => ({ mode: 'pilot', now: () => now, currentConsent: () => { reads++; return structuredClone(consent) } })
// Original methods accept and ignore the extra argument during behavioral RED.
const check = (review = candidate, context: unknown = boundary()) => Reflect.apply(monitor.check, monitor, [review, context])
const reserve = (review = candidate, context: unknown = boundary()) => Reflect.apply(monitor.reserve, monitor, [review, context])
function refusedUnchanged(operation: () => unknown) {
  const bytes = readFileSync(path)
  expect(operation()).toEqual(hold)
  expect(readFileSync(path)).toEqual(bytes)
}

test.each([start, cutoff - 1])('2026 pilot permits a genuine offer/reservation at %s', instant => {
  now = instant
  expect(check()).toEqual({ action: 'offer-one-time-149', remind: true, reserved: false })
  expect(reserve()).toEqual({ action: 'offer-one-time-149', remind: true, reserved: true })
  expect(reads).toBe(2)
  expect(reserve().reserved).toBe(false)
})

test.each([start - 1, cutoff, cutoff + 1, Date.UTC(2027, 6, 1), NaN, Infinity, -1, 1.5])(
  'trusted clock %s cannot grant a commercial decision or reservation', instant => {
    now = instant
    refusedUnchanged(() => check())
    refusedUnchanged(() => reserve())
  },
)

test('UTC New Year is still Chicago 2026 until exactly 06:00 UTC', () => {
  now = Date.UTC(2027, 0, 1, 0)
  expect(reserve().reserved).toBe(true)
})

test('2027 commercial evidence is held even before the pilot cutoff', () => {
  const future = { ...candidate, year: 2027, authorization: null }
  refusedUnchanged(() => check(future))
  refusedUnchanged(() => reserve(future))
})

test('a consent resolver crossing midnight cannot reserve on an earlier clock read', () => {
  const context = { ...boundary(), currentConsent: () => { now = cutoff; return consent } }
  refusedUnchanged(() => reserve(candidate, context))
})

test('clock rollback during the current-consent read holds', () => {
  const context = { ...boundary(), currentConsent: () => { now--; return consent } }
  refusedUnchanged(() => reserve(candidate, context))
})

test.each([
  ['monitoring', 'opted-out'], ['monitoring', 'unknown'], ['monitoring', 'conflict'],
  ['recipient', 'ineligible'], ['recipient', 'unknown'],
  ['filingAuthorization', 'unknown'], ['filingAuthorization', 'conflict'],
])('current %s=%s cannot reserve or offer', (field, value) => {
  consent = { ...consent, [field]: value }
  refusedUnchanged(() => check())
  refusedUnchanged(() => reserve())
})

test.each([{ activeMonitoring: false }, { verifiedRecipient: false }])('caller review cannot ignore current eligibility %j', patch => {
  refusedUnchanged(() => reserve({ ...candidate, ...patch }))
})

test('fresh current opt-out between check and reserve is rechecked without altering enrollment', () => {
  expect(check().remind).toBe(true)
  consent.monitoring = 'opted-out'
  refusedUnchanged(() => reserve())
  consent.monitoring = 'opted-in'
  expect(reserve().reserved).toBe(true)
  expect(reads).toBe(3)
})

test('durable unsubscribe wins against a caller and resolver claiming opt-in', () => {
  monitor.unsubscribe(scope)
  expect(reserve()).toEqual(hold)
  expect(new AnnualMonitor(path).reserve(candidate)).toEqual(hold)
})

test('withdrawn filing authorization is not monitoring unsubscribe or fresh filing authority', () => {
  consent.filingAuthorization = 'withdrawn'
  expect(check(paid)).toEqual({ action: 'request-new-authorization', remind: true, reserved: false })
  expect(reserve(paid)).toEqual({ action: 'request-new-authorization', remind: true, reserved: true })
  monitor.recordOutcome(scope, 'unknown')
  expect(reserve(paid).reserved).toBe(false)
})

test('an unresolved consent conflict holds without permanently unsubscribing', () => {
  consent.filingAuthorization = 'conflict'
  refusedUnchanged(() => reserve())
  consent.filingAuthorization = 'withdrawn'
  expect(reserve().reserved).toBe(true)
})

test.each(['pin', 'ownerRef', 'year', 'stage'])('current consent must match %s exactly', field => {
  const values = { pin: '14000000000001', ownerRef: 'foreign-owner', year: 2027, stage: 'bor' }
  const context = { ...boundary(), currentConsent: () => ({ ...consent, scope: { ...scope, [field]: values[field as keyof typeof values] } }) }
  refusedUnchanged(() => reserve(candidate, context))
})

test('missing or malformed boundary and ambiguous consent never fall back to the legacy model', () => {
  for (const context of [null, {}, { mode: 'pilot' }, { ...boundary(), now: 0 },
    { ...boundary(), currentConsent: () => null }, { ...boundary(), currentConsent: () => [consent, consent] },
    { ...boundary(), currentConsent: () => ({ ...consent, extra: true }) },
  ]) refusedUnchanged(() => reserve(candidate, context))
})

test('future evaluation is informational only with no commercial action, ledger write or reservation', () => {
  now = cutoff
  const context = { mode: 'information-only' }
  const bytes = readFileSync(path)
  const future = { ...candidate, year: 2027, authorization: null }
  expect(check(future, context)).toEqual({ ...hold, information: { status: 'authorization-required' } })
  expect(check({ ...future, authorization: { ...scope, year: 2027, valid: true } }, context)).toEqual({ ...hold, information: { status: 'new-purchase-required' } })
  expect(reserve(future, context)).toEqual(hold)
  expect(readFileSync(path)).toEqual(bytes)
  expect(reads).toBe(0)
})

test('cutoff never disables unsubscribe or outcome reconciliation, and neither permits retry', () => {
  expect(reserve().reserved).toBe(true)
  now = cutoff
  monitor.unsubscribe(scope)
  monitor.recordOutcome(scope, 'sent')
  refusedUnchanged(() => reserve())
  expect(() => monitor.recordOutcome(scope, 'unknown')).toThrow('annual-monitor outcome hold')
  monitor = new AnnualMonitor(path)
  refusedUnchanged(() => check())
})
