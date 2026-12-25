# Offline $149 operator exceptions

`operatorExceptions` in `lib/commerce/assessor-queue.ts` is an internal, offline,
read-only view of recorded cases that need review. It has no runtime consumers in
this repository; only tests call it.

## Retry authority

Every row carries `retryAuthority: 'none'`: this view grants no authority to retry
admission, payment, handoff or filing. It is the machine-readable form of the
existing `nextInternalReview` text, and applies to every phase and hold.

`hold` reports only a hold recorded in the ledger. A refused enqueue creates no
ledger case, so a paid admission refusal truthfully has `hold: null`. That means
no ledger hold is recorded. It is not clearance to retry.

## Signal, not enforcement

The field does not prevent a retry or stop a consumer that ignores it. The reducer's
existing rules are unchanged and separate:

- A refused enqueue leaves no case behind, so a later enqueue with fresh, valid
  evidence can still be admitted. Its case row then replaces the refusal row and
  also reports `retryAuthority: 'none'`.
- An admitted case cannot be enqueued again, and has at most one accepted handoff.
- A recorded reversal or revocation hold is permanent. A valid receipt may still be
  recorded for a handed-off case, without clearing the hold.

`'none'` describes this view. It does not say that admission is permanently barred.

## Limitations

- Queue replay does not retain admission refusals. A refusal row appears only when a
  trusted, independently retained observation is supplied. Never reconstruct one.
- Observations are historical. They do not verify current payment or authorization,
  and a later reversal is not reflected without new trusted evidence. Conflicting or
  invalid observations throw instead of being dropped.
- The list is not a complete inventory of paid cases. Absence establishes neither
  nonfiling nor finality.
- The view establishes no refund or other remedy and authorizes no charge, retry,
  handoff, filing or contact.
- This is not a mounted route, a production qualification or evidence of release
  readiness.
