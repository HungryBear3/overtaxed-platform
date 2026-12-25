/** @jest-environment node */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { summarizeHeldPaymentRisk } from "../../scripts/offline-held-payment-risk";
import type { HeldPaymentRiskInput } from "../../scripts/offline-held-payment-risk";
import { projectLateCheckoutRecovery } from "../../scripts/offline-late-checkout-recovery";

type Row = Record<string, unknown>;
type Advisory = ReturnType<typeof summarizeHeldPaymentRisk>;
type Handoff = Row & { advisory: Advisory; legacyBlockers: string[] };
type HandoffModule = {
  buildHeldPaymentHandoff: (input: unknown) => Handoff;
  exportHeldPaymentHandoff: (input: unknown) => string;
};

const ROOT = join(__dirname, "../..");
const SOURCE = join(ROOT, "scripts/offline-held-payment-handoff.ts");
const SAMPLE = join(ROOT, "docs/examples/held-payment-handoff.synthetic.json");
const RISK_MODULE = "../../scripts/offline-held-payment-risk";

// Loaded per test, so a missing module fails each test clearly, not the whole suite.
function load(): HandoffModule {
  if (!existsSync(SOURCE))
    throw new Error("scripts/offline-held-payment-handoff.ts does not exist");
  const loaded = jest.requireActual<HandoffModule>(SOURCE);
  expect(typeof loaded.buildHeldPaymentHandoff).toBe("function");
  expect(typeof loaded.exportHeldPaymentHandoff).toBe("function");
  return loaded;
}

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
const GROUPS = [
  "HELD_SOURCE_STATE",
  "UNRESOLVED_ATTEMPT",
  "DURABLE_IDENTITY",
  "LATE_EVENT_CORRELATION",
  "SETTLEMENT",
  "PRICE_PRODUCT",
  "PURCHASE_WINDOW_REVIEW",
  "ACKNOWLEDGMENT_REVIEW",
  "APPLICABLE_NOTICE_REVIEW",
  "REVERSAL_REVIEW",
  "ATTEMPT_CONTRACT_REVIEW",
];
// The whole envelope apart from the two derived members.
const FIXED = {
  kind: "OFFLINE_HELD_PAYMENT_HANDOFF",
  packetStatus: "UNBOUND_ADVISORY_PACKET",
  orderHold: "PRESERVE",
  reservationHold: "PRESERVE",
  releaseAllowed: false,
  actions: [],
  buyerStatus: "UNRESOLVED",
  ownership: "UNASSIGNED",
  transfer: "NOT_ESTABLISHED",
  operatingClock: "NOT_AUTHORIZED",
  remedyAuthority: "NOT_AUTHORIZED",
  timeBasis: "CALLER_SUPPLIED_ADVISORY_COMPARISON_ONLY",
};

const event = (): Row => ({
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
    provider: {
      ...event(),
      tier: "T2",
      priceId: "synthetic-price",
      productId: "synthetic-product",
      quantity: 1,
      lineCount: 1,
      unitAmount: 6900,
      lineAmountTotal: 6900,
      lineCurrency: "usd",
    },
    review: {
      purchaseWindow: "CONSISTENT",
      acknowledgment: "CONSISTENT",
      applicableNotice: "CONSISTENT",
      reversal: "CONSISTENT",
      attemptContract: "CONSISTENT",
    },
  } as Record<string, Row>,
  now: NOW,
  maxAgeMs: 1000,
  provenance: SECTIONS.map(
    (section): Row => ({
      section,
      source: `synthetic-source-${section}`,
      readAt: NOW - 500,
      supplierRole: "OPERATOR",
    }),
  ),
  events: [event()],
  settlements: [
    {
      settlementId: "synthetic-settlement",
      orderId: "synthetic-order",
      email: "fiction@example.invalid",
      status: "SETTLED",
      amountCents: 6900,
      currency: "usd",
      independentlyReported: true,
    } as Row,
  ],
  reversal: "NONE_REPORTED",
  buyerIntent: "NO_RETRY_REPORTED",
});

/** Every tier at once. This is also the input of the checked-in sample. */
function mixed() {
  const input = fixture();
  delete input.snapshot.provider.paymentIntent;
  input.snapshot.provider.amount_total = 6800;
  delete input.snapshot.review.acknowledgment;
  const [order, , attempt, provider, events, ...rest] = input.provenance;
  input.provenance = [
    { ...order, readAt: NOW - 5000 },
    // No reservation entry at all.
    { ...attempt, supplierRole: "do-not-echo" },
    provider,
    { ...provider, source: "synthetic-source-second" },
    { ...events, readAt: NOW + 1 },
    ...rest,
  ];
  input.reversal = "DISPUTE_OPEN";
  input.buyerIntent = "ABOUT_TO_RETRY";
  return input;
}

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const snapshotOf = (input: unknown) =>
  (input as { snapshot?: unknown } | null | undefined)?.snapshot;

function expectPrivate(out: string) {
  for (const raw of [
    "synthetic",
    "@",
    "do-not-echo",
    "a".repeat(64),
    "17000",
    "16999",
    "6900",
    "6800",
    "918273645",
  ])
    expect(out).not.toContain(raw);
}

// Every run asserts authority, holds, full retention, privacy and serialization.
function run(input: unknown): Handoff {
  const { buildHeldPaymentHandoff, exportHeldPaymentHandoff } = load();
  const result = buildHeldPaymentHandoff(input);
  expect(result).toEqual({
    ...FIXED,
    legacyBlockers: projectLateCheckoutRecovery(snapshotOf(input)).blockers,
    advisory: summarizeHeldPaymentRisk(input as HeldPaymentRiskInput),
  });
  expect(result.advisory.legacyEvidence.checklist.map((x) => x.category)).toEqual(
    GROUPS,
  );
  expect(result.advisory.fieldFindings.map((x) => x.category)).toEqual(GROUPS);
  expect(result.advisory.provenance.map((x) => x.section)).toEqual(SECTIONS);
  const out = exportHeldPaymentHandoff(input);
  expect(out).toBe(`${JSON.stringify(result, null, 2)}\n`);
  expect(JSON.parse(out)).toEqual(result);
  expectPrivate(out);
  return result;
}

test("consistent evidence still grants nothing", () => {
  const result = run(fixture());
  expect(result.advisory.policy).toMatchObject({ tier: "T5", tiers: [] });
  expect(result.legacyBlockers).toEqual([
    "DURABLE_SESSION_BINDING_ABSENT",
    "ATTEMPT_OUTCOME_UNRESOLVED",
    "SEPARATELY_AUTHORIZED_RECONCILIATION_REQUIRED",
  ]);
});

test("every simultaneous tier, conflict and gap survives", () => {
  const { advisory } = run(mixed());
  expect(advisory.policy.tiers).toEqual(["T1", "T2", "T3", "T4"]);
  expect(
    Object.entries(advisory.signals)
      .filter(([, raised]) => raised)
      .map(([signal]) => signal)
      .sort(),
  ).toEqual(
    [
      "REVERSAL_REPORTED",
      "BUYER_ABOUT_TO_RETRY",
      "EVIDENCE_STALE",
      "EVIDENCE_READ_IN_FUTURE",
      "READ_TIME_NOT_ASSESSED",
      "FIELD_CONFLICT",
      "PROVENANCE_CONFLICT",
      "PROVENANCE_INVALID",
      "CONTRADICTORY_EVENT_REPLAY",
      "SETTLEMENT_INDEPENDENCE_NOT_ASSESSED",
      "FIELD_MISSING",
      "PROVENANCE_MISSING",
      "INDEPENDENT_SETTLEMENT_MISSING",
    ].sort(),
  );
  expect(advisory.fieldFindings).toContainEqual({
    category: "SETTLEMENT",
    missing: ["provider.paymentIntent"],
    conflicting: ["provider.amount_total"],
  });
  expect(advisory.observationFindings.events.conflicting).toEqual([
    "events.amount_total",
  ]);
});

test("each provenance row keeps its own gaps", () => {
  const clean = {
    missing: [],
    invalid: [],
    conflicting: [],
    stale: false,
    future: false,
    ageAssessed: true,
  };
  const gaps: Record<string, Row> = {
    order: { stale: true },
    reservation: {
      missing: ["source", "readAt", "supplierRole"],
      ageAssessed: false,
    },
    attempt: { invalid: ["supplierRole"] },
    provider: { conflicting: ["source"] },
    events: { future: true },
  };
  expect(run(mixed()).advisory.provenance).toEqual(
    SECTIONS.map((section) => ({ section, ...clean, ...gaps[section] })),
  );
});

test.each([
  ["undefined", undefined],
  ["null", null],
  ["empty object", {}],
  ["array", []],
  ["string", "do-not-echo"],
  ["number", 7],
  ["boolean", false],
  ["null snapshot", { snapshot: null }],
  [
    "malformed members",
    {
      snapshot: { order: "do-not-echo", provider: [7] },
      now: "do-not-echo",
      maxAgeMs: -1,
      provenance: [7, { section: "do-not-echo" }],
      events: "do-not-echo",
      settlements: [null, "do-not-echo"],
      reversal: "do-not-echo",
      buyerIntent: {},
    },
  ],
])("absent or malformed input stays held: %s", (_name, input) => {
  const { advisory, legacyBlockers } = run(input);
  expect(advisory.legacyEvidence.evidence).toBe("MISSING");
  expect(advisory.signals.TIME_POLICY_INVALID).toBe(true);
  expect(legacyBlockers[0]).toBe("DURABLE_SESSION_BINDING_REVIEW_REQUIRED");
});

test("input cannot inject ownership, authority, actions or release", () => {
  const injected = {
    kind: "do-not-echo",
    packetStatus: "BOUND",
    orderHold: "RELEASE",
    reservationHold: "RELEASE",
    releaseAllowed: true,
    actions: ["REFUND"],
    buyerStatus: "RESOLVED",
    ownership: "ASSIGNED",
    transfer: "ACCEPTED",
    operatingClock: "AUTHORIZED",
    remedyAuthority: "AUTHORIZED",
    timeBasis: "do-not-echo",
    legacyBlockers: [],
    advisory: {},
  };
  const result = run({ ...fixture(), ...injected });
  expect(result.advisory.counts.unrecognizedFields).toBe(
    Object.keys(injected).length,
  );
});

type Path = (string | number)[];
const leaves = (value: unknown, path: Path = []): Path[] =>
  Array.isArray(value)
    ? value.flatMap((item, index) => leaves(item, [...path, index]))
    : value !== null && typeof value === "object"
      ? Object.entries(value).flatMap(([key, item]) =>
          leaves(item, [...path, key]),
        )
      : [path];
function replace(input: unknown, path: Path, value: unknown) {
  const parent = path
    .slice(0, -1)
    .reduce<unknown>((node, key) => (node as Row)[key], input) as Row;
  parent[path[path.length - 1]] = value;
}

test("the privacy fixture covers every field the advisory knows", () => {
  const input = fixture();
  const empty = summarizeHeldPaymentRisk({
    events: [{}],
    settlements: [{}],
  } as unknown as HeldPaymentRiskInput);
  expect(empty.fieldFindings.flatMap((x) => x.missing as string[]).sort()).toEqual(
    leaves(input.snapshot)
      .map((path) => path.join("."))
      .sort(),
  );
  expect(empty.observationFindings.events.missing).toEqual(
    Object.keys(input.events[0]).map((key) => `events.${key}`),
  );
  expect(empty.observationFindings.settlements.missing).toEqual(
    Object.keys(input.settlements[0]).map((key) => `settlements.${key}`),
  );
});

test.each([
  ["text", "do-not-echo@example.invalid"],
  ["number", 918273645],
])("%s sentinels are never echoed from any raw field", (_name, sentinel) => {
  const all = fixture();
  for (const path of leaves(fixture())) {
    const one = fixture();
    replace(one, path, sentinel);
    run(one);
    replace(all, path, sentinel);
  }
  run(all);
});

test("unknown keys at every level are counted, never echoed", () => {
  const poison = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(poison)
      : value !== null && typeof value === "object"
        ? {
            ...Object.fromEntries(
              Object.entries(value).map(([key, item]) => [key, poison(item)]),
            ),
            "do-not-echo-key": "do-not-echo@example.invalid",
          }
        : value;
  // Root, snapshot, 5 snapshot sections, 1 event, 1 settlement, 8 provenance rows.
  expect(run(poison(fixture())).advisory.counts.unrecognizedFields).toBe(17);
});

test("export is byte-identical across calls, key order and wall-clock time", () => {
  const { exportHeldPaymentHandoff } = load();
  const reversed = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(reversed)
      : value !== null && typeof value === "object"
        ? Object.fromEntries(
            Object.entries(value)
              .reverse()
              .map(([key, item]) => [key, reversed(item)]),
          )
        : value;
  jest.useFakeTimers();
  try {
    jest.setSystemTime(0);
    const first = exportHeldPaymentHandoff(mixed());
    jest.setSystemTime(NOW * 2);
    expect(exportHeldPaymentHandoff(mixed())).toBe(first);
    expect(exportHeldPaymentHandoff(reversed(mixed()))).toBe(first);
  } finally {
    jest.useRealTimers();
  }
});

test("deeply frozen input is accepted and left unchanged", () => {
  const freeze = (value: unknown): void => {
    if (value === null || typeof value !== "object") return;
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  };
  const input = mixed();
  const before = clone(input);
  freeze(input);
  run(input);
  expect(input).toEqual(before);
});

test("signals and findings added to the advisory later are not dropped", () => {
  const current = summarizeHeldPaymentRisk(
    mixed() as unknown as HeldPaymentRiskInput,
  );
  const future = {
    ...current,
    signals: { ...current.signals, FUTURE_SIGNAL: true },
    futureFindings: [{ category: "FUTURE_GROUP", missing: ["future.field"] }],
  };
  jest.resetModules();
  jest.doMock(RISK_MODULE, () => ({ summarizeHeldPaymentRisk: () => future }));
  try {
    const { buildHeldPaymentHandoff, exportHeldPaymentHandoff } = load();
    expect(buildHeldPaymentHandoff(mixed()).advisory).toEqual(future);
    expect(JSON.parse(exportHeldPaymentHandoff(mixed())).advisory).toEqual(
      future,
    );
  } finally {
    jest.dontMock(RISK_MODULE);
    jest.resetModules();
  }
});

test("the checked-in synthetic sample is exactly the mixed export", () => {
  const { exportHeldPaymentHandoff } = load();
  expect(readFileSync(SAMPLE, "utf8")).toBe(exportHeldPaymentHandoff(mixed()));
});
