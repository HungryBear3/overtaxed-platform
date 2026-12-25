/** OFFLINE SYNTHETIC TEST SUPPORT ONLY. Not imported by application code.
 * Private, exclusively controlled local scratch directory; not a production
 * store, distributed lock, request boundary, filing dispatcher or recovery tool.
 * Pattern follows AnnualMonitor: exclusive lock, reread, append + fsync; any
 * uncertain history/write retains the lock indefinitely for manual inspection.
 * No lock expiry, automatic recovery, reset, deletion or implicit bootstrap.
 */
import { openSync, closeSync, fsyncSync, writeSync, readFileSync, unlinkSync, fstatSync } from 'node:fs'
import { dirname } from 'node:path'
import { z } from 'zod'
import { createQueue, reduceQueue, enqueueReviewedCase, type QueueLedger, type QueueResult } from '../lib/commerce/assessor-queue'
import type { ServiceReview } from '../lib/commerce/assessor-service'

type Stage = 'before-lock' | 'locked' | 'before-append' | 'after-sync'
type Snapshot = { revision: number; ledger: QueueLedger }
type Result = { accepted: boolean; reason: QueueResult['reason'] | 'revision' | 'busy'; revision: number | null }
const MAX_BYTES = 4 * 1024 * 1024
const header = { version: 1, revision: 0 }
const rowSchema = z.object({
  revision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  reducerVersion: z.literal(2).optional(), event: z.unknown(), review: z.unknown(),
}).strict()
const hold = () => new Error('offline queue hold')
function syncDirectory(path: string) {
  const fd = openSync(dirname(path), 'r')
  try { fsyncSync(fd) } finally { closeSync(fd) }
}
function append(fd: number, text: string) {
  const bytes = Buffer.from(text)
  let offset = 0
  while (offset < bytes.length) {
    const written = writeSync(fd, bytes, offset, bytes.length - offset)
    if (!written) throw hold()
    offset += written
  }
  fsyncSync(fd)
}
function applyEvent(ledger: QueueLedger, event: unknown, review: unknown): QueueResult {
  if (event && typeof event === 'object' && 'type' in event && event.type === 'enqueue') {
    return enqueueReviewedCase(ledger, review as ServiceReview, event)
  }
  return reduceQueue(ledger, event)
}
function changed(a: QueueLedger, b: QueueLedger) { return JSON.stringify(a) !== JSON.stringify(b) }

export class OfflineAssessorQueue {
  /** Hook exists only for deterministic offline process interruption tests. */
  constructor(private readonly path: string, private readonly checkpoint: (stage: Stage) => Promise<void> = async () => {}) {}
  static create(path: string): OfflineAssessorQueue {
    let lock: number | undefined, out: number | undefined
    let complete = false
    try {
      lock = openSync(path + '.lock', 'wx', 0o600)
      fsyncSync(lock); syncDirectory(path)
      try { out = openSync(path, 'wx', 0o600) }
      catch (error) {
        // Only a definite exclusive-open collision leaves history untouched.
        // Release our acquired lock; all ambiguous open/write faults stay held.
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') complete = true
        throw error
      }
      append(out, JSON.stringify(header) + '\n'); syncDirectory(path)
      complete = true
    } catch { throw hold() }
    finally {
      if (out !== undefined) closeSync(out)
      if (lock !== undefined) {
        closeSync(lock)
        if (complete) { unlinkSync(path + '.lock'); syncDirectory(path) }
      }
    }
    return new OfflineAssessorQueue(path)
  }
  private history(fd: number): Snapshot {
    if (fstatSync(fd).size > MAX_BYTES) throw hold()
    const text = readFileSync(fd, 'utf8')
    if (!text.endsWith('\n')) throw hold()
    const lines = text.slice(0, -1).split('\n')
    if (lines.shift() !== JSON.stringify(header)) throw hold()
    let ledger = createQueue(), revision = 0
    for (const line of lines) {
      const row = rowSchema.parse(JSON.parse(line))
      if (row.revision !== revision + 1) throw hold()
      // Untagged rows retain the old blocked-receipt refusal semantics. Such a
      // no-op was never a valid stored transition; preserve the history/lock
      // for inspection rather than accepting it now or silently skipping it.
      if (row.reducerVersion === undefined && row.event && typeof row.event === 'object' &&
        'type' in row.event && row.event.type === 'receipt' && 'caseId' in row.event) {
        const caseId = row.event.caseId
        if (ledger.cases.some(c => c.caseId === caseId && c.blocked)) throw hold()
      }
      const result = applyEvent(ledger, row.event, row.review)
      // Store only transitions, including refusals that durably block a case.
      if (!changed(ledger, result.ledger)) throw hold()
      ledger = result.ledger; revision = row.revision
    }
    return { revision, ledger }
  }
  private async transaction<T>(busy: () => T, operation: (state: Snapshot, fd: number, uncertain: () => void, safe: () => void) => Promise<T>): Promise<T> {
    await this.checkpoint('before-lock')
    let lock: number
    try { lock = openSync(this.path + '.lock', 'wx', 0o600) }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') return busy()
      throw hold()
    }
    let release = false, fd: number | undefined
    try {
      fsyncSync(lock); syncDirectory(this.path)
      await this.checkpoint('locked')
      // One pinned descriptor for history read and append. Never create on read.
      fd = openSync(this.path, 'r+')
      const state = this.history(fd)
      release = true
      return await operation(state, fd, () => { release = false }, () => { release = true })
    } catch { throw hold() }
    finally {
      // A close failure also leaves the lock; nested finally still closes it.
      try { if (fd !== undefined) closeSync(fd) }
      catch { release = false; throw hold() }
      finally {
        closeSync(lock)
        if (release) { unlinkSync(this.path + '.lock'); syncDirectory(this.path) }
      }
    }
  }
  read(): Promise<Snapshot> {
    return this.transaction(() => { throw hold() }, async state => state)
  }
  apply(expectedRevision: number, input: unknown, review?: ServiceReview): Promise<Result> {
    // Copy before the first await: caller changes cannot race reducer/persistence.
    let command: { event: unknown; review: unknown }
    try { command = JSON.parse(JSON.stringify(structuredClone({ event: input, review: review ?? null }))) }
    catch { return Promise.resolve({ accepted: false, reason: 'invalid', revision: null }) }
    return this.transaction<Result>(() => ({ accepted: false, reason: 'busy', revision: null }), async (state, fd, uncertain, safe) => {
      if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0 || expectedRevision !== state.revision || state.revision === Number.MAX_SAFE_INTEGER) {
        return { accepted: false, reason: 'revision', revision: state.revision }
      }
      const result = applyEvent(state.ledger, command.event, command.review)
      if (!changed(state.ledger, result.ledger)) return { accepted: result.accepted, reason: result.reason, revision: state.revision }
      const revision = state.revision + 1
      // Tag only newly applied transitions. Never rewrite the legacy prefix.
      const line = JSON.stringify({ revision, reducerVersion: 2, ...command }) + '\n'
      if (Buffer.byteLength(line) + fstatSync(fd).size > MAX_BYTES) throw hold()
      uncertain()
      await this.checkpoint('before-append')
      // history() consumed this same descriptor through EOF; write at that offset.
      append(fd, line)
      await this.checkpoint('after-sync')
      safe()
      return { accepted: result.accepted, reason: result.reason, revision }
    })
  }
}