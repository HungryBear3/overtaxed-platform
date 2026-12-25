/** Synthetic child only. No environment, credentials, providers or network. */
import { OfflineAssessorQueue } from './offline-assessor-queue'
import { enqueue, handoff, review } from './queue-replay-fixture'
const [path, kind, revision] = process.argv.slice(2)
const event = kind === 'handoff' ? handoff() : enqueue()
const queue = new OfflineAssessorQueue(path, async stage => {
  await new Promise<void>(resolve => {
    process.once('message', () => resolve())
    process.send!({ stage, caseId: event.caseId, revision: Number(revision), pid: process.pid })
  })
})
queue.apply(Number(revision), event, review).then(result => {
  process.send!({ result }, () => process.disconnect())
}, () => { process.exitCode = 1; process.disconnect() })
