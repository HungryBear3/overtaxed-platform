/** @jest-environment node */
import { summarizeHeldPaymentRisk } from "../../scripts/offline-held-payment-risk";
import type { HeldPaymentRiskInput } from "../../scripts/offline-held-payment-risk";

type Row = Record<string, unknown>;
const NOW = 1700000000000;
const SECTIONS = [
  "order",
  "reservation",
  "attempt",
  "provider",
  "events",
  "settlements",
  "reversal",
  "review",
];
const event = (over: Row = {}): Row => ({
  eventId: "synthetic-event",
  eventType: "checkout.session.completed",
  id: "synthetic-session",
  orderId: "synthetic-order",
  email: "fiction@example.invalid",
  payment_status: "paid",
  status: "complete",
  amount_total: 6900,
  currency: "usd",
  paymentIntent: "synthetic-payment",
  ...over,
});
const settlement = (over: Row = {}): Row => ({
  settlementId: "synthetic-settlement-a",
  orderId: "synthetic-order",
  email: "fiction@example.invalid",
  status: "SETTLED",
  amountCents: 6900,
  currency: "usd",
  independentlyReported: true,
  ...over,
});
const fixture = () => ({
  snapshot: {
    order: {
      id: "synthetic-order",
      status: "PAID_RECOVERY_REQUIRED",
      tier: "T2",
      email: "fiction@example.invalid",
      stripeSessionId: null,
      checkoutKey: "synthetic-key",
      checkoutPriceId: "synthetic-price",
      checkoutProductId: "synthetic-product",
      checkoutAmountCents: 6900,
      checkoutCurrency: "usd",
      settledAmountCents: 6900,
      settledCurrency: "usd",
      amountPaid: 69,
      recoveryStripeSessionId: "synthetic-session",
      recoveryStripeEventId: "synthetic-event",
      recoveryReason: "DURABLE_CONTRACT_MISMATCH",
    },
    reservation: {
      id: "synthetic-reservation",
      orderId: "synthetic-order",
      status: "RECONCILIATION_REQUIRED",
      reconciliationCode: "STRIPE_CHECKOUT_OUTCOME_UNKNOWN",
      checkoutPriceId: "synthetic-price",
      checkoutProductId: "synthetic-product",
    },
    attempt: {
      orderId: "synthetic-order",
      reservationId: "synthetic-reservation",
      checkoutKey: "synthetic-key",
      status: "INTENDED",
      stripeSessionId: null,
      stripeStatus: null,
      observedAt: null,
      idempotencyKey: "synthetic-idempotency",
      contractSha256: "a".repeat(64),
    },
    provider: event({
      tier: "T2",
      priceId: "synthetic-price",
      productId: "synthetic-product",
      quantity: 1,
      lineCount: 1,
      unitAmount: 6900,
      lineAmountTotal: 6900,
      lineCurrency: "usd",
    }),
    review: {
      purchaseWindow: "CONSISTENT",
      acknowledgment: "CONSISTENT",
      applicableNotice: "CONSISTENT",
      reversal: "CONSISTENT",
      attemptContract: "CONSISTENT",
    },
  } as Record<string, Row>,
  now: NOW as unknown,
  maxAgeMs: 1000 as unknown,
  provenance: SECTIONS.map(
    (section): Row => ({
      section,
      source: `synthetic-source-${section}`,
      readAt: NOW - 500,
      supplierRole: "OPERATOR",
    }),
  ),
  events: [event()],
  settlements: [settlement()],
  reversal: "NONE_REPORTED" as unknown,
  buyerIntent: "NO_RETRY_REPORTED" as unknown,
});

// Every run in this file also asserts the invariants and the privacy contract.
function run(input: unknown) {
  const result = summarizeHeldPaymentRisk(input as HeldPaymentRiskInput);
  expect(result).toMatchObject({
    mode: "OFFLINE_ADVISORY_ONLY",
    orderHold: "PRESERVE",
    reservationHold: "PRESERVE",
    releaseAllowed: false,
    actions: [],
    buyerStatus: "UNRESOLVED",
    evidenceBasis: "REPORTED_NOT_AUTHENTICATED",
    policy: { status: "PROPOSED_ADVISORY_ONLY" },
  });
  expect(result.signals.DIAGNOSTIC_DRIFT).toBe(false);
  const out = JSON.stringify(result);
  for (const raw of [
    "synthetic",
    "@",
    "do-not-echo",
    "a".repeat(64),
    "17000",
    "16999",
    "guidance",
    "NO_PAYMENT",
  ])
    expect(out).not.toContain(raw);
  return result;
}
const group = (result: ReturnType<typeof run>, category: string) =>
  result.fieldFindings.find((item) => item.category === category);
const section = (result: ReturnType<typeof run>, name: string) =>
  result.provenance.find((item) => item.section === name);

test("fully consistent evidence only awaits separate review", () => {
  const result = run(fixture());
  expect(result.legacyEvidence.evidence).toBe("CONSISTENT");
  expect(Object.values(result.signals).every((value) => !value)).toBe(true);
  expect(result.lateEvent).toBe("REPORTED");
  expect(result.counts.independentlyReportedDistinctSettlements).toBe(1);
  expect(result.policy).toMatchObject({
    tier: "T5",
    label: "CONSISTENT_AWAITING_SEPARATE_REVIEW",
    tiers: [],
  });
});

test("every snapshot field is diagnosed and stays in step with the legacy verdict", () => {
  for (const [name, row] of Object.entries(fixture().snapshot)) {
    for (const key of Object.keys(row)) {
      const omitted = fixture();
      delete omitted.snapshot[name][key];
      const result = run(omitted);
      expect(result.legacyEvidence.evidence).toBe("MISSING");
      expect(result.fieldFindings.flatMap((item) => item.missing)).toEqual([
        `${name}.${key}`,
      ]);
      for (const value of [null, "", " padded ", "wrong", 0, {}, [], false]) {
        const changed = fixture();
        changed.snapshot[name][key] = value;
        run(changed); // asserts DIAGNOSTIC_DRIFT is false
      }
    }
  }
});

test("missing and conflicting fields in one group are both reported", () => {
  const input = fixture();
  delete input.snapshot.provider.paymentIntent;
  input.snapshot.provider.amount_total = 6800;
  delete input.snapshot.attempt.orderId;
  input.snapshot.provider.orderId = "synthetic-other";
  const result = run(input);
  expect(group(result, "SETTLEMENT")).toMatchObject({
    missing: ["provider.paymentIntent"],
    conflicting: ["provider.amount_total"],
  });
  expect(group(result, "DURABLE_IDENTITY")).toMatchObject({
    missing: ["attempt.orderId"],
    conflicting: ["order.id", "reservation.orderId", "provider.orderId"],
  });
  expect(result.legacyEvidence.checklist).toContainEqual({
    category: "SETTLEMENT",
    evidence: "CONFLICTING",
  });
  expect(result.policy.tiers).toEqual(["T3", "T4"]);
});

test("email matching is case-sensitive everywhere", () => {
  const email = "Fiction@example.invalid";
  const input = fixture();
  input.snapshot.provider.email = email;
  input.events = [event({ email })];
  input.settlements = [settlement({ email })];
  const result = run(input);
  expect(group(result, "LATE_EVENT_CORRELATION")?.conflicting).toEqual([
    "order.email",
    "provider.email",
  ]);
  expect(result.observationFindings.events.conflicting).toEqual([
    "events.email",
  ]);
  expect(result.observationFindings.settlements.conflicting).toEqual([
    "settlements.email",
  ]);
  expect(result.lateEvent).toBe("UNKNOWN_OUT_OF_MODEL");
  expect(result.counts.independentlyReportedDistinctSettlements).toBe(0);
});

test("no late event is unknown and out of model", () => {
  const input = fixture();
  input.events = [];
  const result = run(input);
  expect(result.lateEvent).toBe("UNKNOWN_OUT_OF_MODEL");
  expect(result.signals.LATE_EVENT_UNKNOWN).toBe(true);
  expect(result.policy.tier).toBe("T2");
  const other = fixture();
  other.events = [event({ eventType: "checkout.session.expired" })];
  expect(run(other).lateEvent).toBe("UNKNOWN_OUT_OF_MODEL");
});

test("identical redelivery is one event, not two charges", () => {
  const input = fixture();
  input.events = [event(), event(), event()];
  const result = run(input);
  expect(result.counts).toMatchObject({
    eventObservations: 3,
    distinctEventIds: 1,
    ordinaryRedeliveries: 2,
    distinctSessionIds: 1,
    independentlyReportedDistinctSettlements: 1,
  });
  expect(result.signals.POSSIBLE_DUPLICATE_EXPOSURE).toBe(false);
  expect(result.policy.tier).toBe("T5");
});

test("contradictory replay is conflict and keeps its missing fields", () => {
  const input = fixture();
  input.events = [
    event(),
    event({ payment_status: "unpaid", paymentIntent: undefined }),
  ];
  const result = run(input);
  expect(result.counts).toMatchObject({
    contradictoryEventIds: 1,
    ordinaryRedeliveries: 0,
  });
  expect(result.signals.CONTRADICTORY_EVENT_REPLAY).toBe(true);
  expect(result.observationFindings.events).toEqual({
    missing: ["events.paymentIntent"],
    conflicting: ["events.payment_status"],
  });
});

test("a delivery contradicting the snapshot copy of the event is conflict", () => {
  const input = fixture();
  input.events = [event({ paymentIntent: "synthetic-payment-b" })];
  const result = run(input);
  expect(result.signals.CONTRADICTORY_EVENT_REPLAY).toBe(true);
  expect(result.signals.POSSIBLE_DUPLICATE_EXPOSURE).toBe(true);
});

test("unknown evidence survives deduplication", () => {
  const partial = fixture();
  partial.events = [event(), event({ currency: null })];
  expect(run(partial).counts).toMatchObject({
    ordinaryRedeliveries: 0,
    unresolvedReplays: 1,
    contradictoryEventIds: 0,
  });
  const extra = fixture();
  extra.events = [event(), event({ surprise: "do-not-echo" })];
  const extraResult = run(extra);
  expect(extraResult.counts).toMatchObject({
    ordinaryRedeliveries: 0,
    unresolvedReplays: 1,
    unrecognizedFields: 1,
  });
  expect(extraResult.signals.UNRECOGNIZED_FIELDS_NOT_ASSESSED).toBe(true);
  const anonymous = fixture();
  anonymous.events = [event({ eventId: "" }), event({ eventId: null })];
  const result = run(anonymous);
  expect(result.counts).toMatchObject({
    eventsWithoutEventId: 2,
    distinctEventIds: 0,
    ordinaryRedeliveries: 0,
  });
  expect(result.signals.SNAPSHOT_EVENT_NOT_OBSERVED).toBe(true);
});

test("multiple sessions flag exposure without asserting settlements", () => {
  const input = fixture();
  input.events = [
    event(),
    event({ eventId: "synthetic-event-b", id: "synthetic-session-b" }),
  ];
  const result = run(input);
  expect(result.counts).toMatchObject({
    distinctSessionIds: 2,
    independentlyReportedDistinctSettlements: 1,
  });
  expect(result.signals.POSSIBLE_DUPLICATE_EXPOSURE).toBe(true);
  expect(result.signals.MULTIPLE_INDEPENDENT_SETTLEMENTS_REPORTED).toBe(false);
  expect(result.policy.tier).toBe("T1");
});

test("only distinct settlement IDs are counted as distinct", () => {
  const repeated = fixture();
  repeated.settlements = [settlement(), settlement()];
  const once = run(repeated);
  expect(once.counts.independentlyReportedDistinctSettlements).toBe(1);
  expect(once.signals.POSSIBLE_DUPLICATE_EXPOSURE).toBe(false);
  const input = fixture();
  input.settlements = [
    settlement(),
    settlement({ settlementId: "synthetic-settlement-b" }),
  ];
  const twice = run(input);
  expect(twice.counts.independentlyReportedDistinctSettlements).toBe(2);
  expect(twice.signals.MULTIPLE_INDEPENDENT_SETTLEMENTS_REPORTED).toBe(true);
  expect(twice.legacyEvidence.evidence).toBe("CONSISTENT");
  expect(twice.policy.tier).toBe("T1");
});

test.each([
  ["settlementId", ""],
  ["settlementId", " padded "],
  ["orderId", "synthetic-other"],
  ["orderId", undefined],
  ["email", "FICTION@example.invalid"],
  ["status", "PENDING"],
  ["amountCents", Number.NaN],
  ["amountCents", 0],
  ["currency", null],
  ["independentlyReported", false],
])("settlement with unusable %s (%p) is flagged, not counted", (key, value) => {
  const input = fixture();
  input.settlements = [
    settlement(),
    settlement({ settlementId: "synthetic-settlement-b", [key]: value }),
  ];
  const result = run(input);
  const found = result.observationFindings.settlements;
  expect(result.counts.independentlyReportedDistinctSettlements).toBe(1);
  expect(result.signals.MULTIPLE_INDEPENDENT_SETTLEMENTS_REPORTED).toBe(false);
  expect(result.signals.POSSIBLE_DUPLICATE_EXPOSURE).toBe(true);
  expect([...found.missing, ...found.conflicting]).toEqual([
    `settlements.${key}`,
  ]);
});

test("contradicted, absent or non-independent settlement reports are not counted", () => {
  const contradicted = fixture();
  contradicted.settlements = [settlement(), settlement({ amountCents: 6800 })];
  const conflict = run(contradicted);
  expect(conflict.counts).toMatchObject({
    contradictorySettlementIds: 1,
    independentlyReportedDistinctSettlements: 0,
  });
  expect(conflict.signals.CONTRADICTORY_SETTLEMENT_REPORT).toBe(true);
  const none = fixture();
  none.settlements = [];
  expect(run(none).policy.tiers).toEqual(["T4"]);
  const shared = fixture();
  shared.provenance[5].source = shared.provenance[4].source;
  const result = run(shared);
  expect(result.signals.SETTLEMENT_SOURCE_NOT_INDEPENDENT).toBe(true);
  expect(result.counts.independentlyReportedDistinctSettlements).toBe(0);
});

test.each([
  "REFUND_PENDING",
  "REFUND_COMPLETE",
  "PARTIAL_REVERSAL",
  "DISPUTE_OPEN",
])("reported reversal %s is money risk and never releases", (state) => {
  const result = run({ ...fixture(), reversal: state });
  expect(result.reversalReported).toBe(state);
  expect(result.signals.REVERSAL_REPORTED).toBe(true);
  expect(result.policy.tiers).toEqual(["T1"]);
});

test("unknown or unrecognized reversal and buyer intent fail closed", () => {
  for (const value of ["UNKNOWN", undefined, null, "do-not-echo", 7]) {
    const result = run({ ...fixture(), reversal: value, buyerIntent: value });
    expect(result.reversalReported).toBe("UNKNOWN");
    expect(result.buyerIntentReported).toBe("UNKNOWN");
    expect(result.signals.REVERSAL_UNKNOWN).toBe(true);
    expect(result.signals.BUYER_INTENT_UNKNOWN).toBe(true);
    expect(result.signals.MALFORMED_INPUT).toBe(
      value === "do-not-echo" || value === 7,
    );
  }
});

test("buyer retry raises risk even when evidence is consistent", () => {
  const result = run({ ...fixture(), buyerIntent: "ABOUT_TO_RETRY" });
  expect(result.legacyEvidence.evidence).toBe("CONSISTENT");
  expect(result.signals.BUYER_ABOUT_TO_RETRY).toBe(true);
  expect(result.policy.tier).toBe("T1");
});

test.each(SECTIONS)("%s read time and provenance are required", (name) => {
  const at = SECTIONS.indexOf(name);
  const withRead = (readAt: unknown) => {
    const input = fixture();
    input.provenance[at].readAt = readAt;
    return run(input);
  };
  expect(section(withRead(NOW - 1000), name)?.stale).toBe(false);
  expect(section(withRead(NOW - 1001), name)?.stale).toBe(true);
  expect(section(withRead(NOW + 1), name)?.future).toBe(true);
  expect(withRead(NOW + 1).signals.EVIDENCE_READ_IN_FUTURE).toBe(true);
  for (const value of [Number.NaN, Infinity, -1, "2020-01-01", {}]) {
    expect(section(withRead(value), name)).toMatchObject({
      invalid: ["readAt"],
      ageAssessed: false,
    });
  }
  const input = fixture();
  input.provenance.splice(at, 1);
  const result = run(input);
  expect(section(result, name)?.missing).toEqual([
    "source",
    "readAt",
    "supplierRole",
  ]);
  expect(result.policy.tiers).toEqual(
    name === "settlements" ? ["T2", "T4"] : ["T2", "T4"],
  );
});

test("stale, conflicting and invalid provenance are preserved together", () => {
  const input = fixture();
  input.snapshot.provider.amount_total = 0;
  input.provenance[0].readAt = NOW - 5000;
  input.provenance.push({
    section: "order",
    source: "synthetic-other-source",
    readAt: NOW - 500,
    supplierRole: "do-not-echo",
  });
  const result = run(input);
  expect(section(result, "order")).toMatchObject({
    stale: true,
    invalid: ["supplierRole"],
    conflicting: ["source", "readAt", "supplierRole"],
  });
  expect(result.signals).toMatchObject({
    EVIDENCE_STALE: true,
    PROVENANCE_CONFLICT: true,
    PROVENANCE_INVALID: true,
    FIELD_CONFLICT: true,
  });
  expect(result.policy.tiers).toEqual(["T2", "T3"]);
});

test.each(["now", "maxAgeMs"])("invalid %s has no default", (key) => {
  for (const value of [undefined, null, Number.NaN, Infinity, -1, "1000"]) {
    const result = run({ ...fixture(), [key]: value });
    expect(result.signals.TIME_POLICY_INVALID).toBe(true);
    expect(result.provenance.every((item) => !item.ageAssessed)).toBe(true);
    expect(result.policy.tier).toBe("T2");
  }
});

test("empty and malformed inputs fail closed", () => {
  for (const value of [undefined, null, {}, [], "do-not-echo", 7]) {
    const result = run(value);
    expect(result.legacyEvidence.evidence).toBe("MISSING");
    expect(result.lateEvent).toBe("UNKNOWN_OUT_OF_MODEL");
    expect(result.policy.tier).toBe("T2");
    expect(result.signals.PROVENANCE_MISSING).toBe(true);
  }
  const result = run({
    ...fixture(),
    events: [null, "do-not-echo"],
    settlements: {},
    provenance: [{ section: "do-not-echo" }],
  });
  expect(result.counts).toMatchObject({
    eventObservations: 2,
    eventsWithoutEventId: 2,
    malformedInputs: 4,
  });
  expect(result.signals.MALFORMED_INPUT).toBe(true);
});

test("unknown keys are counted and never echoed", () => {
  const poison = { "do-not-echo": "do-not-echo" };
  const input = fixture();
  Object.assign(input.snapshot.order, poison);
  Object.assign(input.snapshot, poison);
  Object.assign(input.events[0], poison);
  Object.assign(input.settlements[0], poison);
  Object.assign(input.provenance[0], poison);
  const result = run({ ...input, ...poison });
  expect(result.counts.unrecognizedFields).toBe(6);
  expect(result.policy.tiers).toEqual(["T4"]);
});

test("frozen input is deterministic, unmodified and read without a clock", () => {
  const freeze = (value: unknown): void => {
    if (value === null || typeof value !== "object") return;
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  };
  const input = fixture();
  const before = JSON.stringify(input);
  freeze(input);
  const clock = jest.spyOn(Date, "now");
  const first = summarizeHeldPaymentRisk(
    input as unknown as HeldPaymentRiskInput,
  );
  const calls = clock.mock.calls.length;
  clock.mockRestore();
  expect(calls).toBe(0);
  expect(run(input)).toEqual(first);
  expect(JSON.stringify(input)).toBe(before);
});
