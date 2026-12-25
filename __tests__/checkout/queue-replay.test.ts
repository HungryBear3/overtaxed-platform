/** @jest-environment node */
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync, fstatSync } from 'node:fs'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawn, type ChildProcess } from 'node:child_process'
import { OfflineAssessorQueue } from '../../test-support/offline-assessor-queue'
import { enqueue, handoff, review } from '../../test-support/queue-replay-fixture'

let dir: string, path: string
const children: ChildProcess[] = []
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'ot-queue-replay-')); path = join(dir, 'queue.jsonl'); OfflineAssessorQueue.create(path) })
afterEach(async () => {
  await Promise.all(children.splice(0).map(child => new Promise<void>(done => {
    if (child.exitCode !== null || child.signalCode !== null) return done()
    child.once('exit', () => done()); child.kill('SIGKILL')
  })))
  rmSync(dir, { recursive: true, force: true })
})
function worker(kind: string, revision: number) {
  const child = spawn(process.execPath, ['--max-old-space-size=128', '--import', 'tsx', resolve('test-support/queue-replay-worker.ts'), path, kind, String(revision)], {
    cwd: process.cwd(), env: { NODE_ENV: 'test', PATH: process.env.PATH, TMPDIR: process.env.TMPDIR }, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  })
  children.push(child)
  const messages: any[] = []
  let wake: (() => void) | undefined
  let stderr = ''
  child.stderr!.on('data', chunk => { stderr += chunk })
  child.on('message', message => { messages.push(message); wake?.() })
  child.on('exit', () => wake?.())
  return { child, go: () => child.send('go'), next: async () => {
    if (!messages.length) await new Promise<void>((done, reject) => {
      const timer = setTimeout(() => reject(new Error('worker barrier timeout: ' + stderr)), 5000)
      wake = () => { clearTimeout(timer); done() }
    })
    const message = messages.shift()
    expect(message).toBeDefined()
    return message
  } }
}

test('duplicate create preserves exact history, readability and appendability', async () => {
  const queue = new OfflineAssessorQueue(path)
  expect(await queue.apply(0, enqueue(), review)).toMatchObject({ accepted: true, revision: 1 })
  const bytes = readFileSync(path), snapshot = await queue.read()
  expect(() => OfflineAssessorQueue.create(path)).toThrow('offline queue hold')
  expect(readFileSync(path)).toEqual(bytes)
  expect(existsSync(path + '.lock')).toBe(false)
  const restarted = new OfflineAssessorQueue(path)
  expect(await restarted.read()).toEqual(snapshot)
  expect(await restarted.apply(1, handoff())).toMatchObject({ accepted: true, revision: 2 })
  expect(readFileSync(path).subarray(0, bytes.length)).toEqual(bytes)
  expect((await new OfflineAssessorQueue(path).read()).revision).toBe(2)
})

test('duplicate create leaves a pre-existing lock and exact history untouched', async () => {
  expect(await new OfflineAssessorQueue(path).apply(0, enqueue(), review)).toMatchObject({ accepted: true })
  const bytes = readFileSync(path), lockBytes = Buffer.from('synthetic other owner\n')
  writeFileSync(path + '.lock', lockBytes, { flag: 'wx' })
  expect(() => OfflineAssessorQueue.create(path)).toThrow('offline queue hold')
  expect(readFileSync(path + '.lock')).toEqual(lockBytes)
  expect(readFileSync(path)).toEqual(bytes)
  await expect(new OfflineAssessorQueue(path).read()).rejects.toThrow('offline queue hold')
  expect(await new OfflineAssessorQueue(path).apply(1, handoff())).toMatchObject({ reason: 'busy' })
  expect(readFileSync(path + '.lock')).toEqual(lockBytes)
  expect(readFileSync(path)).toEqual(bytes)
})

test.each(['open-EIO', 'write-EEXIST'])('create retains its lock on ambiguous %s failure', fault => {
  const target = join(dir, 'ambiguous.jsonl'), originalOpen = fs.openSync
  const spy = fault === 'open-EIO'
    ? jest.spyOn(fs, 'openSync').mockImplementation(((name: fs.PathLike, flags: string, mode?: number) => {
      if (name === target && flags === 'wx') throw Object.assign(new Error('synthetic open failure'), { code: 'EIO' })
      return originalOpen(name, flags, mode)
    }) as typeof fs.openSync)
    : jest.spyOn(fs, 'writeSync').mockImplementation(() => {
      throw Object.assign(new Error('synthetic write failure'), { code: 'EEXIST' })
    })
  try { expect(() => OfflineAssessorQueue.create(target)).toThrow('offline queue hold') }
  finally { spy.mockRestore() }
  expect(existsSync(target + '.lock')).toBe(true)
})

test('restart preserves revision, refuses stale writes and rejects duplicate enqueue without changing bytes', async () => {
  const first = new OfflineAssessorQueue(path)
  expect(await first.apply(0, enqueue(), review)).toMatchObject({ accepted: true, revision: 1 })
  const bytes = readFileSync(path)
  const restarted = new OfflineAssessorQueue(path)
  expect(await restarted.apply(0, handoff())).toMatchObject({ accepted: false, reason: 'revision', revision: 1 })
  expect(await restarted.apply(0, enqueue(), review)).toMatchObject({ accepted: false, reason: 'revision', revision: 1 })
  expect(await restarted.apply(1, enqueue(), review)).toMatchObject({ accepted: false, reason: 'duplicate', revision: 1 })
  expect(readFileSync(path)).toEqual(bytes)
  expect((await restarted.read()).ledger.cases).toHaveLength(1)
})

test.each(['enqueue', 'handoff'])('two actual %s processes contend on the same revision and case', async kind => {
  const revision = kind === 'handoff' ? 1 : 0
  if (revision) await new OfflineAssessorQueue(path).apply(0, enqueue(), review)
  const a = worker(kind, revision), b = worker(kind, revision)
  const arrivals = await Promise.all([a.next(), b.next()])
  expect(arrivals.map(row => [row.stage, row.caseId, row.revision])).toEqual([
    ['before-lock', 'synthetic-case', revision], ['before-lock', 'synthetic-case', revision],
  ])
  expect(new Set(arrivals.map(row => row.pid)).size).toBe(2)
  a.go(); expect((await a.next()).stage).toBe('locked')
  b.go(); expect(await b.next()).toMatchObject({ result: { accepted: false, reason: 'busy' } })
  a.go(); expect((await a.next()).stage).toBe('before-append')
  a.go(); expect((await a.next()).stage).toBe('after-sync')
  a.go(); expect((await a.next()).result).toMatchObject({ accepted: true, revision: revision + 1 })
  const restarted = new OfflineAssessorQueue(path)
  const event = kind === 'handoff' ? handoff() : enqueue()
  expect(await restarted.apply(revision, event, review)).toMatchObject({ reason: 'revision' })
  expect(await restarted.apply(revision + 1, event, review)).toMatchObject({ accepted: false, reason: kind === 'handoff' ? 'phase' : 'duplicate' })
  expect((await restarted.read()).revision).toBe(revision + 1)
})

test.each(['locked', 'before-append', 'after-sync'])('SIGKILL at %s retains reconciliation hold across restart', async stop => {
  const w = worker('enqueue', 0)
  expect((await w.next()).stage).toBe('before-lock')
  for (const stage of ['locked', 'before-append', 'after-sync']) {
    w.go(); expect((await w.next()).stage).toBe(stage)
    if (stage === stop) break
  }
  await new Promise<void>(done => { w.child.once('exit', () => done()); w.child.kill('SIGKILL') })
  expect(existsSync(path + '.lock')).toBe(true)
  const bytes = readFileSync(path)
  expect(bytes.toString().split('\n').filter(Boolean)).toHaveLength(stop === 'after-sync' ? 2 : 1)
  expect(await new OfflineAssessorQueue(path).apply(0, enqueue(), review)).toMatchObject({ accepted: false, reason: 'busy' })
  await expect(new OfflineAssessorQueue(path).read()).rejects.toThrow('offline queue hold')
  expect(readFileSync(path)).toEqual(bytes)
})

test('adverse handoff refusal is durably recorded, not discarded because accepted is false', async () => {
  const queue = new OfflineAssessorQueue(path)
  await queue.apply(0, enqueue(), review)
  const event = handoff()
  if (event.type !== 'handoff') throw new Error('fixture')
  event.evidence.payment.status = 'reversed'
  expect(await queue.apply(1, event)).toMatchObject({ accepted: false, reason: 'blocked', revision: 2 })
  expect((await new OfflineAssessorQueue(path).read()).ledger.cases[0].blocked).toBe('reversed')
})

test.each(['missing', 'partial', 'revision', 'duplicate'])('fails closed on %s history; never bootstraps implicitly', async damage => {
  const queue = new OfflineAssessorQueue(path)
  await queue.apply(0, enqueue(), review)
  const text = readFileSync(path, 'utf8')
  if (damage === 'missing') rmSync(path)
  if (damage === 'partial') writeFileSync(path, text + '{')
  if (damage === 'revision') writeFileSync(path, text.replace('"revision":1', '"revision":9'))
  if (damage === 'duplicate') writeFileSync(path, text + text.split('\n')[1].replace('"revision":1', '"revision":2') + '\n')
  await expect(queue.apply(1, handoff())).rejects.toThrow('offline queue hold')
  expect(existsSync(path + '.lock')).toBe(true)
  expect(existsSync(path)).toBe(damage !== 'missing')
})

test.each(['partial-write', 'fsync'])('retains the lock on actual journal %s failure', async fault => {
  const originalWrite = fs.writeSync, originalSync = fs.fsyncSync
  let injected = false
  const spy = fault === 'partial-write'
    ? jest.spyOn(fs, 'writeSync').mockImplementation(((fd: number, buffer: Buffer) => {
      injected = true
      originalWrite(fd, buffer.subarray(0, 8))
      throw new Error('synthetic interruption')
    }) as unknown as typeof fs.writeSync)
    : jest.spyOn(fs, 'fsyncSync').mockImplementation(fd => {
      if (fstatSync(fd).isFile() && fstatSync(fd).size > 100) {
        injected = true; throw new Error('synthetic sync failure')
      }
      originalSync(fd)
    })
  try { await expect(new OfflineAssessorQueue(path).apply(0, enqueue(), review)).rejects.toThrow('offline queue hold') }
  finally { spy.mockRestore() }
  expect(injected).toBe(true)
  expect(existsSync(path + '.lock')).toBe(true)
  const bytes = readFileSync(path)
  expect(await new OfflineAssessorQueue(path).apply(0, enqueue(), review)).toMatchObject({ reason: 'busy' })
  expect(readFileSync(path)).toEqual(bytes)
})

test.each(['cutoff', 'year', 'authorization', 'purchase', 'prior-service', 'recurring', '69-tier', 'stale-evidence'])('durable boundary preserves %s refusal without writes', async violation => {
  const queue = new OfflineAssessorQueue(path), before = readFileSync(path)
  const event = enqueue(), paid = structuredClone(review)
  if (event.type !== 'enqueue') throw new Error('fixture')
  if (violation === 'cutoff') {
    event.at = Date.UTC(2027, 0, 1, 6)
    Object.values(event.evidence).forEach(item => { item.checkedAt = event.at })
    event.evidence.practitioner.validUntil = event.at + 60000
    event.evidence.window.opensAt = event.at - 60000
    event.evidence.window.closesAt = event.at + 60000
    event.evidence.consent.expiresAt = event.at + 60000
  }
  if (violation === 'year') paid.year = 2027
  if (violation === 'authorization') paid.authorization = null
  if (violation === 'purchase') paid.payment = null
  if (violation === 'prior-service') event.evidence.payment.priorServiceComplete = true
  if (violation === 'recurring') event.evidence.payment.recurring = true
  if (violation === '69-tier') event.evidence.payment.cents = 6900
  if (violation === 'stale-evidence') event.evidence.consent.checkedAt = 0
  const reason = violation === 'cutoff' ? 'expired' : violation === 'stale-evidence' ? 'stale' :
    ['year', 'authorization', 'purchase'].includes(violation) ? 'review' : 'ineligible'
  expect(await queue.apply(0, event, paid)).toMatchObject({ accepted: false, reason, revision: 0 })
  expect(readFileSync(path)).toEqual(before)
})

test('refuses missing review and invalid revisions without consuming state', async () => {
  const queue = new OfflineAssessorQueue(path), before = readFileSync(path)
  expect(await queue.apply(0, enqueue())).toMatchObject({ accepted: false, reason: 'review' })
  for (const revision of [-1, 0.5, NaN, Number.MAX_SAFE_INTEGER + 1]) {
    expect(await queue.apply(revision, enqueue(), review)).toMatchObject({ accepted: false, reason: 'revision' })
  }
  expect(readFileSync(path)).toEqual(before)
})
