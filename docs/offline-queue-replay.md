# Offline $149 queue replay qualification

Historical qualification below. For the subsequent late-receipt/hold correction,
version-tagged replay semantics and current evidence, see
[Offline receipt/hold correction](offline-receipt-hold-correction.md).

Base: `43204baf1698e2d346a50c739db89a92f9b1edb3`.
Branch: `rex/ot-queue-durable-offline-1224`.

## Scope and design

`test-support/offline-assessor-queue.ts` is **synthetic offline test support**,
not application infrastructure. Nothing imports it from app, lib, routes or
jobs. There is no route, provider, contact, billing, filing or send integration.
The existing service, reducer, annual monitor and $69 routes are unchanged.

The prototype follows AnnualMonitor's local exclusive-lock/fsync/retained-hold
pattern, with these additions:

- An explicit create-only genesis; ordinary read/apply never bootstrap history.
- One global queue lock serializes competing processes, including duplicate
  PIN/consent/payment identities across cases. No per-case lock split.
- Under that lock, read/replay the current journal using the **existing** reducer
  and enqueueReviewedCase. Enqueues require the existing independent review.
- Reject a caller's stale/invalid expected revision before running its event.
  No implicit revision refresh or conflict retry.
- Append only state-changing transitions with consecutive revisions. Rejected
  handoffs that record reversed/revoked evidence are transitions too.
- Read and append through one descriptor. Fully write and fsync the journal
  before returning a committed result. Lock creation/removal sync the directory.
- Any interrupted or uncertain write/history retains a lock indefinitely. Busy
  is a refusal, not success or a recommendation to retry. Read also refuses a
  held lock. There is deliberately no unlock/recovery/reset/expiry API.
- Clone the supplied command before awaiting contention. Returned results carry
  only accepted/reason/revision; read returns the reconstructed frozen ledger.
- A 4 MiB journal ceiling bounds the disposable offline fixture. No compaction.

## Evidence

`reports/queue-replay/green.json`: 129 tests passed across five focused suites,
including 22 new durable-queue tests plus unchanged assessor/service/annual
regressions. `types.json`: focused strict TypeScript check exited 0 (not a
whole-application typecheck or build).

The two contention tests launch separate Node processes. Both report the same
case/revision at the pre-lock boundary before either proceeds; one holds the
real exclusive lock while the other attempts it and refuses busy. After the
winner commits, stale revision and duplicate enqueue/repeated handoff are
refused through a newly constructed instance. These are local filesystem
process tests, not Promise-only mocks or a distributed storage qualification.

Actual SIGKILL tests stop at lock acquisition, before append, and after journal
fsync but before acknowledgement/release. All leave a restart hold; after-sync
has the full new record but still cannot automatically retry. Separate tests
inject a real partial write then throw, and a journal-specific fsync failure.
Missing, partial, nonconsecutive and duplicate-transition histories fail closed.
A blocked adverse handoff persists even though `accepted` is false.

Policy controls assert byte-identical refusal for the 2026 cutoff, mismatched
year, missing authorization, missing purchase, previously completed service,
recurring payment, $69 evidence and stale evidence. The valid fixture has
monitoring disabled; annual opt-in remains independent.

RED qualification is explicitly two kinds:

1. Tests were written before the adapter. The initial invocation failed module
   resolution with zero tests executed. This is setup RED, **not behavioral RED
   against the parent reducer**.
2. `mutation-red-final.json` contains real failing assertions when removing the
   revision equality fence, exclusive lock, or uncertain-write lock retention.
   The revision mutation incorrectly accepts a stale handoff; the lock mutation
   admits the second writer to the locked checkpoint; the uncertainty mutation
   removes the retained lock after write/fsync failure. All three source
   mutations were restored before GREEN. `mutation-red.json` preserves the
   earlier, weaker diagnostic pass before strengthening the stale-handoff and
   contention assertions. No mutation is part of the delivered implementation.

Reproduce (installed dependencies only; no installation or service calls):

```sh
node --max-old-space-size=512 node_modules/jest/bin/jest.js --runInBand --no-cache \
  __tests__/checkout/queue-replay.test.ts \
  __tests__/checkout/assessor-queue.test.ts \
  __tests__/checkout/assessor-service.test.ts \
  __tests__/checkout/annual-monitor.test.ts \
  __tests__/checkout/annual-queue-integration.test.ts
node --max-old-space-size=512 node_modules/typescript/bin/tsc --noEmit --strict \
  --skipLibCheck --esModuleInterop --target ES2022 --module commonjs \
  --moduleResolution node --types node,jest \
  test-support/offline-assessor-queue.ts test-support/queue-replay-worker.ts \
  __tests__/checkout/queue-replay.test.ts
```

## Limitations / explicit non-claims

- **Not a live file-backed production design.** Do not import or deploy this
  test-support module. A production adapter needs separately reviewed durable
  transactions, cross-host concurrency, authenticated evidence and operations.
- Assumes a private, exclusively controlled local directory and cooperating
  writers using this adapter. No hostile path replacement/symlink protection,
  distributed lease, tamper authentication, rollback detection or protection
  against manual deletion/restoring a valid old history prefix. Never create a
  replacement history to resolve a hold.
- SIGKILL and fsync fault tests do not establish actual power-loss or hardware
  durability. A retained lock requires manual inspection with writers stopped;
  this change supplies no recovery mechanism.
- Replay is local reducer replay, not exactly-once external filing. Accepted
  handoff still means operator custody only. There are no external effects.
- Historical trusted timestamps/evidence are replayed as recorded, not freshly
  authenticated. New handoff events still traverse existing freshness gates.
  Existing review limitations remain; no scope extension beyond 2026 assessor.
- Full application build, full test suite, hosted/SQL/provider/browser checks and
  independent CC review were not run. No database rehearsal artifact was edited.
- `graphify update .` ran AST-only, with no API cost. Generated graph files remain
  local/ignored according to the existing repository policy.
