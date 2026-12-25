# Offline held-payment handoff packet

`scripts/offline-held-payment-handoff.ts` turns caller-supplied evidence about a
held $69 order into a sanitized packet an operator can read. It is a pure module:
no CLI, file access, database, provider call, clock or logging.

- `buildHeldPaymentHandoff(input)` returns the packet object.
- `exportHeldPaymentHandoff(input)` returns it as JSON text with a fixed key
  order, two-space indent and trailing newline. Equal input gives equal bytes.

Example output, from invented evidence:
[held-payment-handoff.synthetic.json](examples/held-payment-handoff.synthetic.json).

## What the packet does not do

The packet is an unbound advisory. Producing, sending or receiving it does not
assign a case, transfer responsibility or permit any action. These values are
constants that input cannot change:

| Field | Value |
| --- | --- |
| `packetStatus` | `UNBOUND_ADVISORY_PACKET` |
| `orderHold`, `reservationHold` | `PRESERVE` |
| `releaseAllowed` | `false` |
| `actions` | `[]` |
| `buyerStatus` | `UNRESOLVED` |
| `ownership` | `UNASSIGNED` |
| `transfer` | `NOT_ESTABLISHED` |
| `operatingClock`, `remedyAuthority` | `NOT_AUTHORIZED` |
| `timeBasis` | `CALLER_SUPPLIED_ADVISORY_COMPARISON_ONLY` |

No role, response limit, remedy or support wording from any playbook proposal is
adopted here.

## Reading it

- `legacyBlockers`: fixed blocker labels from `projectLateCheckoutRecovery`.
- `advisory`: the complete output of `summarizeHeldPaymentRisk`, unfiltered.
  - `signals` and `policy.tiers` show every raised risk. `policy.tier` is only the
    first of them. Tiers are proposals.
  - `legacyEvidence.checklist` and `fieldFindings` always list all 11 groups. A
    group can have missing and conflicting fields together; its verdict then reads
    `CONFLICTING`, so check `fieldFindings` for the missing ones.
  - `observationFindings` covers event and settlement reports.
  - `provenance` always lists all 8 evidence sections with their gaps.

`stale` and `future` compare reported read times with the caller's `now` and
`maxAgeMs`. That limit is not an adopted policy, deadline or operating clock.

## Input contract

Input is plain JSON data in the shape of `HeldPaymentRiskInput`. Getters, proxies,
cycles and class instances are not supported. Absent or malformed JSON values
still produce a held packet with the problems flagged.

## Limitations

- All evidence is reported by its source, not authenticated. `CONSISTENT` means
  the supplied facts agree, not that payment was verified.
- Output holds fixed labels, schema field names, booleans and counts. Identifiers,
  emails, amounts, times, source names and unknown keys are not echoed. The
  reported reversal state and buyer intent appear only as recognized fixed labels;
  anything else becomes `UNKNOWN`.
- With no identifier inside, the packet cannot show which case it describes, and
  two cases with the same findings export identical text.
- The sample is compared byte for byte by its test. Reformatting it, including
  with Prettier, can break that test.
