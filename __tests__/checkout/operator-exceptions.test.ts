/** @jest-environment node */
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { OfflineAssessorQueue } from '../../test-support/offline-assessor-queue'
import { at, scope, enqueue, handoff, review } from '../../test-support/queue-replay-fixture'
import { operatorExceptions, createQueue, type AdmissionStatusEvidence } from '../../lib/commerce/assessor-queue'

let dir: string, path: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'exception-')); path = join(dir, 'queue.jsonl') })
afterEach(() => rmSync(dir, { recursive: true, force: true }))
const base = { caseId: 'synthetic-case', scope }
const late = Date.UTC(2027, 0, 2, 6)
function refused(): AdmissionStatusEvidence {
  const event = enqueue()
  if (event.type !== 'enqueue') throw Error('fixture')
  return { scope, paymentRef: 'synthetic-payment', at,
    payment: event.evidence.payment,
    admission: { ...base, paymentRef: 'synthetic-payment', status: 'refused', checkedAt: at, attemptedAt: at } }
}

test.each(['closed-window', 'year-ended', 'review-declined', 'owner-changed'])(
  'queued case remains visible after recorded %s refusal without inventing its cause', async scenario => {
    const queue = OfflineAssessorQueue.create(path)
    expect(await queue.apply(0, enqueue(), review)).toMatchObject({ accepted: true })
    const event = handoff()
    if (event.type !== 'handoff') throw Error('fixture')
    if (scenario === 'closed-window') event.evidence.window.closesAt = event.at
    if (scenario === 'year-ended') event.at = late
    if (scenario === 'review-declined') event.review.decision = 'declined'
    if (scenario === 'owner-changed') event.scope = { ...scope, ownerRef: 'changed-owner' }
    expect((await queue.apply(1, event)).accepted).toBe(false)
    const bytes = readFileSync(path)
    const state = await new OfflineAssessorQueue(path).read()
    const list = operatorExceptions(state.ledger)
    expect(list.rows).toHaveLength(1)
    expect(list.rows[0]).toMatchObject({ caseId: base.caseId, reasons: ['queued-review-required'], receiptRef: null,
      nextInternalReview: 'Review the recorded case and obtain missing observations; do not infer filing or retry authority.' })
    expect(list.limits).toContain('Non-state-changing refusals, window closure, owner changes and review decisions are not retained by queue replay.')
    expect(readFileSync(path)).toEqual(bytes)
  })

test.each(['reverse', 'revoke'] as const)('late receipt and %s hold remain separate after versioned replay and duplicate', async type => {
  const queue = OfflineAssessorQueue.create(path)
  await queue.apply(0, enqueue(), review)
  await queue.apply(1, handoff())
  await queue.apply(2, { ...base, type, at: at + 2000, ...(type === 'reverse' ? { paymentRef: 'synthetic-payment' } : { consentRef: 'synthetic-consent' }) })
  const receipt = { ...base, type: 'receipt', at: late, receipt: { ...base, checkedAt: late, issuedAt: at + 1500, verified: true, receiptRef: 'synthetic-receipt' } }
  expect((await queue.apply(3, receipt)).accepted).toBe(true)
  expect((await queue.apply(4, receipt)).reason).toBe('duplicate')
  const bytes = readFileSync(path)
  const state = await new OfflineAssessorQueue(path).read()
  const list = operatorExceptions(state.ledger)
  expect(list.rows).toHaveLength(1)
  expect(list.rows[0]).toMatchObject({ hold: type === 'reverse' ? 'reversed' : 'revoked', receiptRef: 'synthetic-receipt',
    reasons: [type === 'reverse' ? 'payment-reversal-hold' : 'authorization-revocation-hold'] })
  expect(readFileSync(path)).toEqual(bytes)
})

test('unknown outcome and unrelated queued case stay isolated; projection is detached', async () => {
  const queue = OfflineAssessorQueue.create(path)
  await queue.apply(0, enqueue(), review)
  const second = JSON.parse(JSON.stringify(enqueue()).replaceAll('synthetic-case', 'second-case').replaceAll('14000000000000', '15000000000000').replaceAll('synthetic-payment', 'second-payment').replaceAll('synthetic-consent', 'second-consent'))
  expect((await queue.apply(1, second, { ...review, pin: '15000000000000', authorization: { ...review.authorization!, pin: '15000000000000' }, payment: { ...review.payment!, pin: '15000000000000' } })).accepted).toBe(true)
  await queue.apply(2, handoff())
  await queue.apply(3, { ...base, type: 'outcome', at: at + 2000, outcome: 'unknown' })
  const state = await new OfflineAssessorQueue(path).read()
  const before = JSON.stringify(state)
  const rows = operatorExceptions(state.ledger).rows
  expect(rows.map(r => [r.caseId, r.reasons])).toEqual([
    ['second-case', ['queued-review-required']], ['synthetic-case', ['handoff-outcome-unconfirmed']]])
  expect(JSON.stringify(state)).toBe(before)
})

test('recorded paid admission refusal survives date passage without inventing fresh payment; duplicates collapse', () => {
  const evidence = refused()
  const observation = { caseId: base.caseId, evidence }
  const list = operatorExceptions(createQueue(), [observation, structuredClone(observation)])
  expect(list.rows).toHaveLength(1)
  expect(list.rows[0]).toMatchObject({ reasons: ['paid-admission-refused'], paymentRef: 'synthetic-payment', receiptRef: null, hold: null })
  expect(list.limits).toContain('Admission observations are historical snapshots, not current payment or authorization verification.')
  expect(operatorExceptions(createQueue()).rows).toEqual([])
})

test('an unrelated later queue event cannot hide an older paid refusal observation', async () => {
  const queue = OfflineAssessorQueue.create(path)
  await queue.apply(0, enqueue(), review); await queue.apply(1, handoff())
  const evidence = JSON.parse(JSON.stringify(refused()).replaceAll('synthetic-case', 'other-case').replaceAll('14000000000000', '16000000000000').replaceAll('synthetic-payment', 'other-payment'))
  const list = operatorExceptions((await queue.read()).ledger, [{ caseId: 'other-case', evidence }])
  expect(list.rows.map(r => r.caseId)).toEqual(['other-case', 'synthetic-case'])
  expect(list.rows[0].reasons).toEqual(['paid-admission-refused'])
  expect(() => operatorExceptions((createQueue()), [{ caseId: 'other-case', evidence }, { caseId: 'third-case', evidence }])).toThrow('operator exception evidence hold')
})

test('conflicting or invalid observations fail visibly rather than silently dropping a paid case', () => {
  const evidence = refused()
  expect(() => operatorExceptions(createQueue(), [{ caseId: base.caseId, evidence: { ...evidence, paymentRef: 'wrong' } }])).toThrow('operator exception evidence hold')
  expect(() => operatorExceptions(createQueue(), [{ caseId: base.caseId, evidence }, { caseId: base.caseId, evidence: { ...evidence, at: at + 1 } }])).toThrow('operator exception evidence hold')
})

test('receipt without hold is not an exception and absence never establishes nonfiling', async () => {
  const queue = OfflineAssessorQueue.create(path)
  await queue.apply(0, enqueue(), review); await queue.apply(1, handoff())
  await queue.apply(2, { ...base, type: 'receipt', at: late, receipt: { ...base, checkedAt: late, issuedAt: at + 1500, verified: true, receiptRef: 'synthetic-receipt' } })
  expect(operatorExceptions((await queue.read()).ledger).rows).toEqual([])
  expect(operatorExceptions(createQueue()).limits).toContain('This list is not a complete paid-case inventory and absence establishes neither nonfiling nor finality.')
})
