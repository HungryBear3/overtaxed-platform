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

// Same-session evidence arriving under a different event ID.
const OTHER_EVENT = "synthetic-event-b";
const MIXED_EVENTS: [string, Row, string[]][] = [
  [
    "async payment failed",
    {
      eventType: "checkout.session.async_payment_failed",
      payment_status: "unpaid",
      status: "open",
    },
    ["events.eventType", "events.payment_status", "events.status"],
  ],
  [
    "async payment failed with paid facts",
    { eventType: "checkout.session.async_payment_failed" },
    ["events.eventType"],
  ],
  [
    "expired",
    {
      eventType: "checkout.session.expired",
      payment_status: "unpaid",
      status: "expired",
    },
    ["events.eventType", "events.payment_status", "events.status"],
  ],
  [
    "async payment succeeded",
    { eventType: "checkout.session.async_payment_succeeded" },
    ["events.eventType"],
  ],
  [
    "unknown type",
    { eventType: "synthetic.unknown.type" },
    ["events.eventType"],
  ],
  [
    "completed but unpaid",
    { payment_status: "unpaid" },
    ["events.payment_status"],
  ],
  ["completed but open", { status: "open" }, ["events.status"]],
  [
    "case-variant type",
    { eventType: "Checkout.Session.Completed" },
    ["events.eventType"],
  ],
  [
    "case-variant payment status",
    { payment_status: "PAID" },
    ["events.payment_status"],
  ],
  ["case-variant status", { status: "Complete" }, ["events.status"]],
];

test.each(MIXED_EVENTS)(
  "same-session event under another ID is conflict: %s",
  (_label, over, conflicting) => {
    const other = event({ eventId: OTHER_EVENT, ...over });
    for (const events of [
      [event(), other],
      [other, event()],
    ]) {
      const result = run({ ...fixture(), events });
      expect(result.observationFindings.events).toEqual({
        missing: [],
        conflicting,
      });
      expect(result.signals.FIELD_CONFLICT).toBe(true);
      expect(result.policy.tiers).toEqual(["T3"]);
      expect(result.lateEvent).toBe("REPORTED");
      expect(result.counts).toMatchObject({
        distinctEventIds: 2,
        distinctSessionIds: 1,
        ordinaryRedeliveries: 0,
        contradictoryEventIds: 0,
      });
    }
  },
);

test("redeliveries are counted per event ID while the mixed facts conflict", () => {
  const failed = {
    eventId: OTHER_EVENT,
    eventType: "checkout.session.async_payment_failed",
    payment_status: "unpaid",
  };
  const result = run({
    ...fixture(),
    events: [event(), event(failed), event(), event(failed)],
  });
  expect(result.counts).toMatchObject({
    eventObservations: 4,
    distinctEventIds: 2,
    ordinaryRedeliveries: 2,
    unresolvedReplays: 0,
    contradictoryEventIds: 0,
  });
  expect(result.signals.CONTRADICTORY_EVENT_REPLAY).toBe(false);
  expect(result.observationFindings.events.conflicting).toEqual([
    "events.eventType",
    "events.payment_status",
  ]);
  expect(result.policy.tier).toBe("T3");
});

test("distinct event IDs with identical paid facts agree without duplicates", () => {
  const result = run({
    ...fixture(),
    events: [
      event(),
      event({ eventId: OTHER_EVENT }),
      event({ eventId: "synthetic-event-c" }),
    ],
  });
  expect(Object.values(result.signals).every((value) => !value)).toBe(true);
  expect(result.observationFindings.events).toEqual({
    missing: [],
    conflicting: [],
  });
  expect(result.counts).toMatchObject({
    distinctEventIds: 3,
    distinctSessionIds: 1,
    ordinaryRedeliveries: 0,
    contradictoryEventIds: 0,
    independentlyReportedDistinctSettlements: 1,
  });
  expect(result.policy.tier).toBe("T5");
});

test("an isolated noncompleted event stays unknown and out of model", () => {
  const result = run({
    ...fixture(),
    events: [
      event({
        eventId: OTHER_EVENT,
        eventType: "checkout.session.expired",
        payment_status: "unpaid",
        status: "expired",
      }),
    ],
  });
  expect(result.lateEvent).toBe("UNKNOWN_OUT_OF_MODEL");
  expect(result.signals.LATE_EVENT_UNKNOWN).toBe(true);
  expect(result.signals.SNAPSHOT_EVENT_NOT_OBSERVED).toBe(true);
  expect(result.policy.tier).toBe("T2");
});

test.each([
  "charge.refunded",
  "charge.refund.updated",
  "refund.created",
  "refund.updated",
  "charge.dispute.created",
  "charge.dispute.funds_withdrawn",
  "charge.dispute.closed",
  "transfer.reversed",
])("observed %s is money risk without rewriting the root report", (eventType) => {
  const reversed = event({ eventId: OTHER_EVENT, eventType });
  for (const events of [
    [event(), reversed],
    [reversed, event()],
    [event(), event({ eventId: null, eventType })],
    [event({ eventType })],
  ]) {
    for (const reversal of ["NONE_REPORTED", "UNKNOWN"]) {
      const result = run({ ...fixture(), events, reversal });
      expect(result.policy).toMatchObject({ tier: "T1", label: "MONEY_RISK" });
      expect(result.reversalReported).toBe(reversal);
      expect(result.signals.REVERSAL_UNKNOWN).toBe(reversal === "UNKNOWN");
      // T1 must come from the reversal observation, not from exposure.
      expect(result.signals.POSSIBLE_DUPLICATE_EXPOSURE).toBe(false);
      expect(result.signals.MULTIPLE_INDEPENDENT_SETTLEMENTS_REPORTED).toBe(
        false,
      );
    }
  }
  const repeated = run({
    ...fixture(),
    events: [event(), reversed, { ...reversed }],
  });
  expect(repeated.policy.tier).toBe("T1");
  expect(repeated.counts).toMatchObject({
    distinctEventIds: 2,
    ordinaryRedeliveries: 1,
    contradictoryEventIds: 0,
  });
  const isolated = run({ ...fixture(), events: [reversed] });
  expect(isolated.lateEvent).toBe("UNKNOWN_OUT_OF_MODEL");
  expect(isolated.policy.tier).toBe("T1");
});

test("a case-variant reversal type is not normalized but still conflicts", () => {
  const result = run({
    ...fixture(),
    events: [
      event(),
      event({ eventId: OTHER_EVENT, eventType: "Charge.Refunded" }),
    ],
  });
  expect(result.observationFindings.events.conflicting).toEqual([
    "events.eventType",
  ]);
  expect(result.policy.tier).not.toBe("T5");
});

// Independence needs one unambiguous usable source for each of these sections.
const SOURCE_SECTIONS = ["settlements", "provider", "events"];
type SourceChange = (rows: Row[], own: Row) => Row[];
const replaceSource =
  (source: unknown): SourceChange =>
  (rows, own) =>
    rows.map((row) => (row === own ? { ...row, source } : row));
const addSource =
  (source: unknown): SourceChange =>
  (rows, own) => [...rows, { ...own, source }];
const SOURCE_DEFECTS: [string, SourceChange][] = [
  ["no section entry", (rows, own) => rows.filter((row) => row !== own)],
  ["undefined source", replaceSource(undefined)],
  ["null source", replaceSource(null)],
  ["empty source", replaceSource("")],
  ["blank source", replaceSource("   ")],
  ["padded source", replaceSource(" padded ")],
  ["numeric source", replaceSource(7)],
  ["boolean source", replaceSource(false)],
  ["object source", replaceSource({})],
  ["array source", replaceSource([])],
  ["conflicting second source", addSource("synthetic-source-other")],
  [
    "case-variant second source",
    (rows, own) => [
      ...rows,
      { ...own, source: String(own.source).toUpperCase() },
    ],
  ],
  [
    "valid plus section-only entry",
    (rows, own) => [...rows, { section: own.section }],
  ],
  ["valid plus null source", addSource(null)],
  ["valid plus empty source", addSource("")],
  ["valid plus padded source", addSource(" padded ")],
  ["valid plus numeric source", addSource(7)],
  [
    "null source before valid",
    (rows, own) => [{ ...own, source: null }, ...rows],
  ],
];
const SOURCE_CASES = SOURCE_SECTIONS.flatMap((name) =>
  SOURCE_DEFECTS.map(([label, change]): [string, string, SourceChange] => [
    name,
    label,
    change,
  ]),
);
const twoSettlements = () => [
  settlement(),
  settlement({ settlementId: "synthetic-settlement-b" }),
];
function expectNotIndependent(provenance: Row[]) {
  const one = run({ ...fixture(), provenance });
  expect(one.counts.independentlyReportedDistinctSettlements).toBe(0);
  expect(one.signals.INDEPENDENT_SETTLEMENT_MISSING).toBe(true);
  expect(one.policy.tier).not.toBe("T5");
  const two = run({
    ...fixture(),
    provenance,
    settlements: twoSettlements(),
  });
  expect(two.counts).toMatchObject({
    settlementObservations: 2,
    independentlyReportedDistinctSettlements: 0,
  });
  expect(two.signals).toMatchObject({
    INDEPENDENT_SETTLEMENT_MISSING: true,
    MULTIPLE_INDEPENDENT_SETTLEMENTS_REPORTED: false,
    POSSIBLE_DUPLICATE_EXPOSURE: true,
  });
  expect(two.policy.tier).toBe("T1");
  return one;
}

test.each(SOURCE_CASES)(
  "%s provenance with %s cannot establish independence",
  (name, _label, change) => {
    const { provenance } = fixture();
    const own = provenance[SECTIONS.indexOf(name)];
    expectNotIndependent(change(provenance, own));
  },
);

test("independence needs event and provider entries to compare against", () => {
  for (const removed of [["provider", "events"], SOURCE_SECTIONS]) {
    expectNotIndependent(
      fixture().provenance.filter(
        (row) => !removed.includes(String(row.section)),
      ),
    );
  }
});

test.each([
  ["provider", "events"],
  ["events", "provider"],
])("a settlement source shared with %s is not independent", (name, other) => {
  const { provenance } = fixture();
  provenance[SECTIONS.indexOf("settlements")].source =
    provenance[SECTIONS.indexOf(name)].source;
  for (const rows of [
    provenance,
    provenance.filter((row) => row.section !== other),
  ]) {
    const result = expectNotIndependent(rows);
    expect(result.signals.SETTLEMENT_SOURCE_NOT_INDEPENDENT).toBe(true);
  }
});

test("identical duplicate sources and a shared event source stay usable", () => {
  const duplicated = fixture();
  duplicated.provenance.push(
    ...SOURCE_SECTIONS.map((name) => ({
      ...duplicated.provenance[SECTIONS.indexOf(name)],
    })),
  );
  const shared = fixture();
  shared.provenance[SECTIONS.indexOf("events")].source =
    shared.provenance[SECTIONS.indexOf("provider")].source;
  for (const input of [duplicated, shared]) {
    const result = run(input);
    expect(result.counts.independentlyReportedDistinctSettlements).toBe(1);
    expect(Object.values(result.signals).every((value) => !value)).toBe(true);
    expect(result.policy.tier).toBe("T5");
  }
});

test("source labels and buyer email are compared case-sensitively", () => {
  const input = fixture();
  input.provenance[SECTIONS.indexOf("settlements")].source = "Synthetic-Feed";
  input.provenance[SECTIONS.indexOf("provider")].source = "synthetic-feed";
  input.provenance[SECTIONS.indexOf("events")].source = "synthetic-FEED";
  const usable = run(input);
  expect(usable.counts.independentlyReportedDistinctSettlements).toBe(1);
  expect(usable.signals.SETTLEMENT_SOURCE_NOT_INDEPENDENT).toBe(false);
  expect(usable.policy.tier).toBe("T5");
  const email = "Fiction@example.invalid";
  input.settlements = [
    settlement(),
    settlement({ settlementId: "synthetic-settlement-b", email }),
  ];
  const mismatched = run(input);
  expect(mismatched.counts.independentlyReportedDistinctSettlements).toBe(1);
  expect(mismatched.observationFindings.settlements.conflicting).toEqual([
    "settlements.email",
  ]);
  expect(mismatched.signals.POSSIBLE_DUPLICATE_EXPOSURE).toBe(true);
});

const SETTLEMENT_MISMATCHES: [string, Row, string[]][] = [
  ["amount", { amountCents: 6800 }, ["settlements.amountCents"]],
  ["currency", { currency: "eur" }, ["settlements.currency"]],
  ["currency case", { currency: "USD" }, ["settlements.currency"]],
  [
    "amount and currency",
    { amountCents: 6800, currency: "eur" },
    ["settlements.amountCents", "settlements.currency"],
  ],
];

test.each(SETTLEMENT_MISMATCHES)(
  "a distinct settlement with mismatched %s is reported but conflicted",
  (_label, over, conflicting) => {
    const other = settlement({
      settlementId: "synthetic-settlement-b",
      ...over,
    });
    const two = run({ ...fixture(), settlements: [settlement(), other] });
    // Counted as independently reported, never as matching the contract.
    expect(two.counts).toMatchObject({
      independentlyReportedDistinctSettlements: 2,
      contradictorySettlementIds: 0,
    });
    expect(two.observationFindings.settlements).toEqual({
      missing: [],
      conflicting,
    });
    expect(two.signals).toMatchObject({
      FIELD_CONFLICT: true,
      POSSIBLE_DUPLICATE_EXPOSURE: true,
    });
    expect(two.policy.tiers).toEqual(["T1", "T3"]);
    const alone = run({ ...fixture(), settlements: [other] });
    expect(alone.observationFindings.settlements.conflicting).toEqual(
      conflicting,
    );
    expect(alone.policy.tiers).toEqual(["T3"]);
  },
);
