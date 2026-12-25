/** @jest-environment node */
import { projectLateCheckoutRecovery } from "../../scripts/offline-late-checkout-recovery";

const fixture = () => ({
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
    id: "synthetic-session",
    eventId: "synthetic-event",
    orderId: "synthetic-order",
    email: "fiction@example.invalid",
    tier: "T2",
    payment_status: "paid",
    status: "complete",
    amount_total: 6900,
    currency: "usd",
    priceId: "synthetic-price",
    productId: "synthetic-product",
    quantity: 1,
    lineCount: 1,
    unitAmount: 6900,
    lineAmountTotal: 6900,
    lineCurrency: "usd",
    eventType: "checkout.session.completed",
    paymentIntent: "synthetic-payment",
  },
  review: {
    purchaseWindow: "CONSISTENT",
    acknowledgment: "CONSISTENT",
    applicableNotice: "CONSISTENT",
    reversal: "CONSISTENT",
    attemptContract: "CONSISTENT",
  },
});
function held(value: ReturnType<typeof projectLateCheckoutRecovery>) {
  expect(value).toMatchObject({
    mode: "OFFLINE_REVIEW_ONLY",
    hold: "PRESERVE",
    releaseAllowed: false,
    actions: [],
  });
}
test("consistent supplied evidence never repairs the absent binding or releases either hold", () => {
  const input = fixture(),
    before = JSON.stringify(input);
  const result = projectLateCheckoutRecovery(input);
  expect(result.evidence).toBe("CONSISTENT");
  expect(result.blockers).toContain("DURABLE_SESSION_BINDING_ABSENT");
  held(result);
  expect(JSON.stringify(input)).toBe(before);
});
test.each(["order", "reservation", "attempt", "provider", "review"])(
  "missing %s remains missing and held",
  (key) => {
    const input: Record<string, unknown> = fixture();
    delete input[key];
    const result = projectLateCheckoutRecovery(input);
    expect(result.evidence).toBe("MISSING");
    held(result);
  },
);
test.each([
  ["provider", "lineAmountTotal", 0],
  ["provider", "lineCurrency", "eur"],
  ["provider", "eventType", "checkout.session.expired"],
  ["provider", "id", "wrong"],
  ["provider", "eventId", "wrong"],
  ["provider", "orderId", "wrong"],
  ["provider", "email", "wrong@example.invalid"],
  ["provider", "amount_total", 6800],
  ["provider", "quantity", 2],
  ["provider", "lineCount", 2],
  ["provider", "currency", "eur"],
  ["provider", "priceId", "wrong"],
  ["provider", "productId", "wrong"],
  ["provider", "payment_status", "unpaid"],
  ["order", "stripeSessionId", "synthetic-session"],
  ["order", "status", "PAID"],
  ["order", "settledAmountCents", 0],
  ["reservation", "orderId", "wrong"],
  ["attempt", "reservationId", "wrong"],
  ["attempt", "checkoutKey", "wrong"],
  ["attempt", "stripeSessionId", "synthetic-session"],
  ["review", "reversal", "CONFLICTING"],
  ["review", "acknowledgment", "APPROVED"],
])("conflicting %s %s cannot authorize action", (section, key, value) => {
  const input = fixture() as unknown as Record<string, Record<string, unknown>>;
  input[section][key] = value;
  const result = projectLateCheckoutRecovery(input);
  expect(result.evidence).toBe("CONFLICTING");
  held(result);
});
test("conflict outranks missing without hiding individual checklist gaps", () => {
  const input = fixture();
  input.provider.amount_total = 0;
  delete (input as Partial<typeof input>).review;
  const result = projectLateCheckoutRecovery(input);
  expect(result.evidence).toBe("CONFLICTING");
  expect(result.checklist.some((x) => x.evidence === "MISSING")).toBe(true);
  held(result);
});
test("null, absent and malformed fields never count as matching evidence", () => {
  for (const value of [null, undefined, "", {}, [], false]) {
    const input = fixture() as unknown as Record<
      string,
      Record<string, unknown>
    >;
    input.provider.paymentIntent = value;
    expect(projectLateCheckoutRecovery(input).evidence).not.toBe("CONSISTENT");
  }
  held(projectLateCheckoutRecovery(null));
});
test("does not claim a binding is absent when supplied evidence shows a different case", () => {
  const input = fixture() as unknown as Record<string, Record<string, unknown>>;
  input.order.stripeSessionId = "synthetic-session";
  const result = projectLateCheckoutRecovery(input);
  expect(result.blockers).not.toContain("DURABLE_SESSION_BINDING_ABSENT");
  expect(result.blockers).toContain("DURABLE_SESSION_BINDING_REVIEW_REQUIRED");
  held(result);
});
test("frozen input is deterministic and every omitted required field remains a gap", () => {
  const input = fixture();
  for (const section of Object.values(input)) Object.freeze(section);
  Object.freeze(input);
  expect(projectLateCheckoutRecovery(input)).toEqual(
    projectLateCheckoutRecovery(input),
  );
  for (const [section, row] of Object.entries(fixture())) {
    for (const key of Object.keys(row)) {
      const copy = fixture() as unknown as Record<
        string,
        Record<string, unknown>
      >;
      delete copy[section][key];
      const result = projectLateCheckoutRecovery(copy);
      expect(result.evidence).toBe("MISSING");
      held(result);
    }
  }
});
test("allowlisted output never echoes identifiers, PII, errors, or unknown fields", () => {
  const input = fixture();
  const result = projectLateCheckoutRecovery({
    ...input,
    secret: "do-not-echo",
  });
  const out = JSON.stringify(result);
  for (const raw of ["synthetic-", "fiction@", "do-not-echo", "a".repeat(64)])
    expect(out).not.toContain(raw);
  held(result);
});
