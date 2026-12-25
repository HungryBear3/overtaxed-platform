/** @jest-environment node */
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { OfflineAssessorQueue } from '../../test-support/offline-assessor-queue'
import { at, scope, enqueue, handoff, review } from '../../test-support/queue-replay-fixture'
import { customerStatus } from '../../lib/commerce/assessor-queue'

let dir: string, path: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'desk247-')); path = join(dir, 'queue.jsonl') })
afterEach(() => rmSync(dir, { recursive: true, force: true }))
const base = { caseId: 'synthetic-case', scope }
const late = Date.UTC(2027, 0, 2, 6)
const receipt = { ...base, type: 'receipt', at: late, receipt: { ...base, checkedAt: late, issuedAt: at + 1500, verified: true, receiptRef: 'synthetic-receipt' } }
const block = (type: 'reverse' | 'revoke') => ({ ...base, type, at: at + 2000, ...(type === 'reverse' ? { paymentRef: 'synthetic-payment' } : { consentRef: 'synthetic-consent' }) })
// Exact legacy row shape: no semantic version tag. These are synthetic fixtures,
// not rewritten production journals or a migration of historical refusals.
function legacy(events: unknown[]) {
  writeFileSync(path, [JSON.stringify({ version: 1, revision: 0 }), ...events.map((event, i) =>
    JSON.stringify({ revision: i + 1, event, review: i === 0 ? review : null })), ''].join('\n'))
}

test.each(['reverse', 'revoke'] as const)('legacy %s prefix stays byte-identical; new late receipt survives reopen', async type => {
  legacy([enqueue(), handoff(), block(type)])
  const prefix = readFileSync(path)
  const queue = new OfflineAssessorQueue(path)
  const before = await queue.read()
  expect(before.revision).toBe(3)
  expect(before.ledger.cases[0].receiptRef).toBeNull()
  expect(readFileSync(path)).toEqual(prefix)
  expect(await queue.apply(3, receipt)).toEqual({ accepted: true, reason: null, revision: 4 })
  const bytes = readFileSync(path)
  expect(bytes.subarray(0, prefix.length)).toEqual(prefix)
  const rows = bytes.toString().trim().split('\n').map(line => JSON.parse(line))
  expect(rows[4]).toMatchObject({ revision: 4, reducerVersion: 2, event: receipt })
  const restarted = new OfflineAssessorQueue(path)
  const after = await restarted.read()
  expect(after.ledger.cases[0]).toEqual({ ...before.ledger.cases[0], phase: 'receipted', receiptRef: 'synthetic-receipt' })
  expect(customerStatus(after.ledger, base.caseId, scope.ownerRef)).toEqual({
    status: 'receipt-verified-on-hold',
    message: 'A verified receipt is recorded for your case. Your case remains on hold and needs manual review.',
  })
  expect(customerStatus(after.ledger, base.caseId, 'foreign')).toEqual(customerStatus(after.ledger, 'missing', scope.ownerRef))
  expect(await restarted.apply(3, receipt)).toMatchObject({ accepted: false, reason: 'revision' })
  expect(await restarted.apply(4, receipt)).toMatchObject({ accepted: false, reason: 'duplicate' })
  expect(await restarted.apply(4, { ...handoff(), at: late + 1 })).toMatchObject({ accepted: false, reason: 'blocked' })
  expect(readFileSync(path)).toEqual(bytes)
})

test.each(['reverse', 'revoke'] as const)('legacy denied receipt after %s is never reinterpreted or discarded', async type => {
  // A denied no-op was never a valid transition row. It must remain a history
  // hold, not become a new acceptance when reducer semantics change.
  legacy([enqueue(), handoff(), block(type), receipt])
  const bytes = readFileSync(path)
  await expect(new OfflineAssessorQueue(path).read()).rejects.toThrow('offline queue hold')
  expect(readFileSync(path)).toEqual(bytes)
  expect(existsSync(path + '.lock')).toBe(true)
  expect(await new OfflineAssessorQueue(path).apply(4, receipt)).toMatchObject({ accepted: false, reason: 'busy' })
  expect(readFileSync(path)).toEqual(bytes)
})

test.each(['reverse', 'revoke'] as const)('legacy receipt-before-%s projects receipt and hold without rewriting history', async type => {
  legacy([enqueue(), handoff(), { ...receipt, at: at + 1600, receipt: { ...receipt.receipt, checkedAt: at + 1600 } }, block(type)])
  const bytes = readFileSync(path)
  const restored = await new OfflineAssessorQueue(path).read()
  expect(restored.revision).toBe(4)
  expect(customerStatus(restored.ledger, base.caseId, scope.ownerRef).status).toBe('receipt-verified-on-hold')
  expect(readFileSync(path)).toEqual(bytes)
})

test('unknown replay semantic version retains the entire history and lock', async () => {
  legacy([enqueue()])
  const rows = readFileSync(path, 'utf8').trim().split('\n')
  rows[1] = JSON.stringify({ ...JSON.parse(rows[1]), reducerVersion: 3 })
  writeFileSync(path, rows.join('\n') + '\n')
  const bytes = readFileSync(path)
  await expect(new OfflineAssessorQueue(path).read()).rejects.toThrow('offline queue hold')
  expect(readFileSync(path)).toEqual(bytes)
  expect(existsSync(path + '.lock')).toBe(true)
})
