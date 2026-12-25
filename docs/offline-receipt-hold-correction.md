# Offline receipt/hold correction — desk247

Base: `5e8f2c167a660e7585a52efa376e0c405c300f42`.
Owned branch: `desk247-receipt-hold`. Local checkpoint only; independent parent review pending.

## Behavior

A valid case-bound receipt may reconcile an already handed-off case despite
payment reversal or consent revocation. It changes only receipt phase/reference
and the ledger event clock; it preserves the original hold, custody identity,
and scope. Handoff, enqueue and outcome transitions cannot reopen the case.
Receipt freshness, verification, scope, uniqueness and issuance no earlier than
handoff remain mandatory. All receipt failures preserve the entire ledger.

The owner projection retains the existing `{status, message}` shape and adds
`receipt-verified-on-hold` with fixed text:

> A verified receipt is recorded for your case. Your case remains on hold and needs manual review.

Receipt-before-hold and hold-before-receipt yield the same case facts. Foreign
owners and missing cases remain indistinguishable. The existing **trusted caller
must authenticate the owner** contract remains: these are pure offline functions,
not authentication or a mounted customer route. No identifiers are projected.

The 2026 scope and admission cutoff are unchanged. Fresh reconciliation of a
2026 case in 2027 is tested; this does not enable 2027 cases, admissions, handoff,
annual renewal or any external filing.

## Replay compatibility

The ledger and journal header remain version 1. Newly appended transition rows
carry `reducerVersion: 2`; historical rows remain byte-identical and untagged.
Untagged rows retain the old blocked-receipt refusal. The old writer never stored
unchanged refusals, so an untagged denied late receipt found in transition history
remains an **offline queue hold**, retaining every byte and the lock. It is neither
accepted under new semantics nor silently dropped. No historical receipt or
refusal is automatically resubmitted; a new trusted, currently validated event
is required. Unknown semantic versions also hold. This is forward compatibility
for the new reader, not rollback compatibility: the old strict reader refuses
version-tagged rows. Do not downgrade a journal writer after new rows are appended.

This row marker is interpretation metadata, not authentication. Existing private,
exclusively controlled directory assumptions still apply. No migration, history
rewrite, unlock, compaction, external adapter or production storage was added.

## Evidence

All evidence is under `reports/desk247/`:

- `red.json` / `red.log`: original reducer, 60 tests, 10 behavioral failures;
  late receipts incorrectly blocked and held receipt projection hidden.
- `replay-red.json` / `.log`: reducer correction alone, 4 failures, including
  both legacy denied-receipt histories incorrectly accepted. This motivated the
  explicit per-row replay semantics fence.
- `green.json` / `.log`, then `final-green.json` / `.log`: all **140 tests in six
  suites passed**, zero skips. Final run follows trailing-blank-line cleanup.
- `pre-final-pins.json`: source/test SHA-256 pins taken before final GREEN;
  verified unchanged after execution. Initial RED did not have pre-run hashes;
  do not describe those historical runs as independently hash-pinned.
- `types.log`: focused strict TypeScript check exited 0 with `tsconfig.json`.
- `graph-update.log`: AST-only graph update exited 0; generated graph is ignored.
- `verification.json`: aggregate counts, static scan and resource observations.

The focused suites include real offline journal contention/SIGKILL and existing
annual/service regressions. New tests cover both holds, all three custody phases,
both event orders, 2027 reconciliation, wrong scope/owner/year/stage, stale/future
checks, duplicate receipts, invalid receipts, pre-handoff refusal, persistent
holds, no second handoff and replay preservation. These are synthetic local
reducer/file-store tests, not live settlement, mounted HTTP, browser or provider
qualification. New receipt reopen tests construct a new adapter instance;
existing journal concurrency/crash tests use separate processes.

Reproduce without installation:

```sh
sandbox-exec -f reports/desk247/offline.sb node --max-old-space-size=512 \
  node_modules/jest/bin/jest.js --runInBand --no-cache \
  --cacheDirectory reports/desk247/cache --runTestsByPath \
  __tests__/checkout/assessor-queue.test.ts \
  __tests__/checkout/receipt-hold-replay.test.ts \
  __tests__/checkout/queue-replay.test.ts \
  __tests__/checkout/assessor-service.test.ts \
  __tests__/checkout/annual-monitor.test.ts \
  __tests__/checkout/annual-queue-integration.test.ts
sandbox-exec -f reports/desk247/offline.sb node --max-old-space-size=512 \
  node_modules/typescript/bin/tsc -p reports/desk247/tsconfig.json
sandbox-exec -f reports/desk247/offline.sb graphify update .
```

The sandbox denies network and writes to the other worker's checkout and resolved
shared dependencies. Dependencies were linked only; no installs or cache writes
there. A write-file bookkeeping refusal occurred during test preparation; no file
was overwritten by it, and the tool's prescribed targeted patches were used.
The earlier unattended execution refusal remains separate from this admitted run.

No heavy build, full application suite, external review invocation, live/provider
changes, credentials, real customer data, routing, business-policy change or
production action. Latest measured owned clone was 46,440 KiB with 40,531,556 KiB
free. Independent parent review and any production qualification remain open.
