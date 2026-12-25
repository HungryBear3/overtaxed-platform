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

// retryAuthority states what this view grants. It does not enforce retry prevention.
// It is asserted last so existing facts are established before the new field is read.
const noRetryAuthority = { retryAuthority: 'none' }
const phases = ['queued', 'handed-off', 'pending', 'unknown', 'receipted'] as const
async function recorded(phase: typeof phases[number], hold?: 'reverse' | 'revoke') {
  const queue = OfflineAssessorQueue.create(path)
  const events: unknown[] = []
  if (phase !== 'queued') events.push(handoff())
  if (phase === 'pending' || phase === 'unknown') events.push({ ...base, type: 'outcome', at: at + 2000, outcome: phase })
  if (phase === 'receipted') events.push({ ...base, type: 'receipt', at: at + 2000,
    receipt: { ...base, checkedAt: at + 2000, issuedAt: at + 1500, verified: true, receiptRef: 'synthetic-receipt' } })
  if (hold) events.push({ ...base, type: hold, at: at + 3000,
    ...(hold === 'reverse' ? { paymentRef: 'synthetic-payment' } : { consentRef: 'synthetic-consent' }) })
  expect(await queue.apply(0, enqueue(), review)).toMatchObject({ accepted: true, revision: 1 })
  for (const [index, event] of events.entries()) {
    expect(await queue.apply(index + 1, event)).toMatchObject({ accepted: true, revision: index + 2 })
  }
  return (await new OfflineAssessorQueue(path).read()).ledger
}

test('paid admission refusal carries no retry authority while hold stays truthfully null', () => {
  const list = operatorExceptions(createQueue(), [{ caseId: base.caseId, evidence: refused() }])
  expect(list.rows).toHaveLength(1)
  expect(list.rows[0]).toMatchObject({ phase: 'admission-refused', reasons: ['paid-admission-refused'],
    hold: null, consentRef: null, receiptRef: null, admissionObservedAt: at })
  expect(list.rows[0]).toMatchObject(noRetryAuthority)
})

test.each(['queued', 'handed-off', 'pending', 'unknown'] as const)(
  'unheld %s row carries no retry authority and invents no hold', async phase => {
    const ledger = await recorded(phase)
    const bytes = readFileSync(path)
    const list = operatorExceptions(ledger)
    expect(list.rows).toHaveLength(1)
    expect(list.rows[0]).toMatchObject({ phase, hold: null, receiptRef: null, admissionObservedAt: null,
      reasons: [phase === 'queued' ? 'queued-review-required' : 'handoff-outcome-unconfirmed'] })
    expect(readFileSync(path)).toEqual(bytes)
    expect(list.rows[0]).toMatchObject(noRetryAuthority)
  })

test.each(phases.flatMap(phase => (['reverse', 'revoke'] as const).map(hold => [phase, hold] as const)))(
  '%s row with permanent %s hold keeps its recorded facts and carries no retry authority', async (phase, hold) => {
    const ledger = await recorded(phase, hold)
    const bytes = readFileSync(path)
    const list = operatorExceptions(ledger)
    const holdReason = hold === 'reverse' ? 'payment-reversal-hold' : 'authorization-revocation-hold'
    const phaseReasons = phase === 'receipted' ? [] : [phase === 'queued' ? 'queued-review-required' : 'handoff-outcome-unconfirmed']
    expect(list.rows).toHaveLength(1)
    expect(list.rows[0]).toMatchObject({ phase, hold: hold === 'reverse' ? 'reversed' : 'revoked',
      receiptRef: phase === 'receipted' ? 'synthetic-receipt' : null, reasons: [...phaseReasons, holdReason] })
    expect(readFileSync(path)).toEqual(bytes)
    expect(list.rows[0]).toMatchObject(noRetryAuthority)
  })

test('fresh valid enqueue supersedes a historical refusal without the view granting retry authority', async () => {
  const queue = OfflineAssessorQueue.create(path)
  const closed = enqueue(), rechecked = handoff()
  if (closed.type !== 'enqueue' || rechecked.type !== 'handoff') throw Error('fixture')
  closed.evidence.window.status = 'closed'
  expect(await queue.apply(0, closed, review)).toEqual({ accepted: false, reason: 'ineligible', revision: 0 })
  const observations = [{ caseId: base.caseId, evidence: refused() }]
  const before = operatorExceptions((await queue.read()).ledger, observations)
  expect(before.rows.map(r => [r.phase, r.reasons])).toEqual([['admission-refused', ['paid-admission-refused']]])

  // Existing admission behavior is unchanged: only newly checked, valid evidence is admitted.
  const fresh = { ...enqueue(), at: rechecked.at, evidence: rechecked.evidence }
  expect(await queue.apply(0, fresh, review)).toEqual({ accepted: true, reason: null, revision: 1 })
  const bytes = readFileSync(path)
  const after = operatorExceptions((await new OfflineAssessorQueue(path).read()).ledger, observations)
  expect(after.rows).toHaveLength(1)
  expect(after.rows[0]).toMatchObject({ phase: 'queued', reasons: ['queued-review-required'], hold: null,
    consentRef: 'synthetic-consent', admissionObservedAt: null })
  expect(await queue.apply(1, fresh, review)).toEqual({ accepted: false, reason: 'duplicate', revision: 1 })
  expect(readFileSync(path)).toEqual(bytes)
  expect(before.rows[0]).toMatchObject(noRetryAuthority)
  expect(after.rows[0]).toMatchObject(noRetryAuthority)
})

test('duplicate snapshots collapse into frozen detached rows and leave inputs and journal unchanged', async () => {
  const ledger = await recorded('queued')
  const evidence = JSON.parse(JSON.stringify(refused()).replaceAll('synthetic-case', 'other-case').replaceAll('14000000000000', '16000000000000').replaceAll('synthetic-payment', 'other-payment'))
  const observations = [{ caseId: 'other-case', evidence }, { caseId: 'other-case', evidence: structuredClone(evidence) }]
  const bytes = readFileSync(path)
  const inputs = JSON.stringify({ ledger, observations })
  const list = operatorExceptions(ledger, observations)
  expect(list.rows.map(r => r.caseId)).toEqual(['other-case', 'synthetic-case'])
  expect(JSON.stringify({ ledger, observations })).toBe(inputs)
  expect(readFileSync(path)).toEqual(bytes)
  for (const input of [observations, observations[0], evidence, evidence.scope, evidence.payment, evidence.admission]) {
    expect(Object.isFrozen(input)).toBe(false)
  }
  for (const output of [list, list.rows, list.limits, ...list.rows.flatMap(r => [r, r.scope, r.reasons])]) {
    expect(Object.isFrozen(output)).toBe(true)
  }
  const projected = JSON.stringify(list)
  evidence.scope.ownerRef = 'changed-after-projection'
  evidence.paymentRef = 'changed-after-projection'
  expect(JSON.stringify(list)).toBe(projected)
  for (const row of list.rows) {
    expect(Reflect.set(row, 'retryAuthority', 'granted')).toBe(false)
    expect(row).toMatchObject(noRetryAuthority)
  }
})

test('control: a receipted case stays absent despite an old refusal, and reversed evidence still fails visibly', async () => {
  const ledger = await recorded('receipted')
  const evidence = refused()
  expect(operatorExceptions(ledger, [{ caseId: base.caseId, evidence }]).rows).toEqual([])
  expect(() => operatorExceptions(createQueue(), [{ caseId: base.caseId,
    evidence: { ...evidence, payment: { ...evidence.payment, status: 'reversed' } } }])).toThrow('operator exception evidence hold')
})
