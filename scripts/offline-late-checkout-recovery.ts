/**
 * Pure offline advisory projection for the lost-response / late-paid-event case.
 * No CLI, file reader, DB, SDK, environment, clock, logging, or mutation adapter.
 * Input is a caller-supplied JSON snapshot; never fetch evidence here.
 * CONSISTENT means supplied facts agree, NOT authenticated, paid authority,
 * complete provider verification, eligibility, or permission to repair/release.
 * Source: webhook/route.ts:276-307,342-374,432-434; schema.prisma OTOrder,
 * OTNeutralReportReservation, OTNeutralCheckoutAttempt; neutral-report-repository
 * intend/observe/markOutcomeUnknown; recover-paid-ot-order.ts:11-14,32-38.
 */
import type {
  OTOrder,
  OTNeutralReportReservation,
  OTNeutralCheckoutAttempt,
} from "@prisma/client";

// Compile-time linkage to the existing durable model; no Prisma runtime import.
export type RecoveryRows = {
  order: Pick<
    OTOrder,
    | "id"
    | "status"
    | "tier"
    | "email"
    | "stripeSessionId"
    | "checkoutKey"
    | "checkoutPriceId"
    | "checkoutProductId"
    | "checkoutAmountCents"
    | "checkoutCurrency"
    | "settledAmountCents"
    | "settledCurrency"
    | "amountPaid"
    | "recoveryStripeSessionId"
    | "recoveryStripeEventId"
    | "recoveryReason"
  >;
  reservation: Pick<
    OTNeutralReportReservation,
    | "id"
    | "orderId"
    | "status"
    | "reconciliationCode"
    | "checkoutPriceId"
    | "checkoutProductId"
  >;
  attempt: Pick<
    OTNeutralCheckoutAttempt,
    | "orderId"
    | "reservationId"
    | "checkoutKey"
    | "status"
    | "stripeSessionId"
    | "stripeStatus"
    | "observedAt"
    | "idempotencyKey"
    | "contractSha256"
  >;
};
export type Evidence = "MISSING" | "CONFLICTING" | "CONSISTENT";
type Row = Record<string, unknown>;
const record = (value: unknown): Row =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Row)
    : {};
const absent = (value: unknown) =>
  value === undefined || value === null || value === "";
function scalar(value: unknown): Evidence {
  if (absent(value)) return "MISSING";
  return typeof value === "string" && value.trim() === value && value.length > 0
    ? "CONSISTENT"
    : "CONFLICTING";
}
function exact(value: unknown, expected: unknown): Evidence {
  if (value === undefined || (expected !== null && absent(value)))
    return "MISSING";
  return value === expected ? "CONSISTENT" : "CONFLICTING";
}
function same(...values: unknown[]): Evidence {
  return combine([
    ...values.map(scalar),
    ...values
      .filter((v) => !absent(v))
      .map((v) =>
        exact(
          v,
          values.find((x) => !absent(x)),
        ),
      ),
  ]);
}
function combine(values: Evidence[]): Evidence {
  return values.includes("CONFLICTING")
    ? "CONFLICTING"
    : values.includes("MISSING")
      ? "MISSING"
      : "CONSISTENT";
}
function review(value: unknown): Evidence {
  return absent(value) || value === "MISSING"
    ? "MISSING"
    : value === "CONSISTENT"
      ? "CONSISTENT"
      : "CONFLICTING";
}
export function projectLateCheckoutRecovery(input: unknown) {
  const root = record(input),
    o = record(root.order),
    r = record(root.reservation),
    a = record(root.attempt),
    p = record(root.provider),
    v = record(root.review);
  const checklist: { category: string; evidence: Evidence }[] = [];
  const add = (category: string, ...checks: Evidence[]) =>
    checklist.push({ category, evidence: combine(checks) });
  add(
    "HELD_SOURCE_STATE",
    exact(o.status, "PAID_RECOVERY_REQUIRED"),
    exact(o.recoveryReason, "DURABLE_CONTRACT_MISMATCH"),
    exact(r.status, "RECONCILIATION_REQUIRED"),
    exact(r.reconciliationCode, "STRIPE_CHECKOUT_OUTCOME_UNKNOWN"),
  );
  // Null is the expected historical gap, not proof of a provider binding.
  add(
    "UNRESOLVED_ATTEMPT",
    exact(o.stripeSessionId, null),
    exact(a.status, "INTENDED"),
    exact(a.stripeSessionId, null),
    exact(a.stripeStatus, null),
    exact(a.observedAt, null),
    scalar(a.idempotencyKey),
    absent(a.contractSha256)
      ? "MISSING"
      : typeof a.contractSha256 === "string" &&
          /^[a-f0-9]{64}$/.test(a.contractSha256)
        ? "CONSISTENT"
        : "CONFLICTING",
  );
  add(
    "DURABLE_IDENTITY",
    same(o.id, r.orderId, a.orderId, p.orderId),
    same(r.id, a.reservationId),
    same(o.checkoutKey, a.checkoutKey),
  );
  add(
    "LATE_EVENT_CORRELATION",
    exact(p.eventType, "checkout.session.completed"),
    same(o.recoveryStripeSessionId, p.id),
    same(o.recoveryStripeEventId, p.eventId),
    same(o.email, p.email),
    exact(o.tier, "T2"),
    exact(p.tier, "T2"),
  );
  add(
    "SETTLEMENT",
    exact(p.payment_status, "paid"),
    exact(p.status, "complete"),
    scalar(p.paymentIntent),
    exact(o.amountPaid, 69),
    exact(o.checkoutAmountCents, 6900),
    exact(o.settledAmountCents, 6900),
    exact(p.amount_total, 6900),
    exact(o.checkoutCurrency, "usd"),
    exact(o.settledCurrency, "usd"),
    exact(p.currency, "usd"),
  );
  add(
    "PRICE_PRODUCT",
    same(o.checkoutPriceId, r.checkoutPriceId, p.priceId),
    same(o.checkoutProductId, r.checkoutProductId, p.productId),
    exact(p.quantity, 1),
    exact(p.lineCount, 1),
    exact(p.unitAmount, 6900),
    exact(p.lineAmountTotal, 6900),
    exact(p.lineCurrency, "usd"),
  );
  // These are operator-supplied review observations, not inferred from metadata.
  // applicableNotice CONSISTENT includes independently reviewed non-applicability.
  add("PURCHASE_WINDOW_REVIEW", review(v.purchaseWindow));
  add("ACKNOWLEDGMENT_REVIEW", review(v.acknowledgment));
  add("APPLICABLE_NOTICE_REVIEW", review(v.applicableNotice));
  add("REVERSAL_REVIEW", review(v.reversal));
  add("ATTEMPT_CONTRACT_REVIEW", review(v.attemptContract));
  return {
    mode: "OFFLINE_REVIEW_ONLY" as const,
    evidence: combine(checklist.map((item) => item.evidence)),
    hold: "PRESERVE" as const,
    releaseAllowed: false as const,
    actions: [] as never[],
    blockers: [
      o.stripeSessionId === null
        ? "DURABLE_SESSION_BINDING_ABSENT"
        : "DURABLE_SESSION_BINDING_REVIEW_REQUIRED",
      "ATTEMPT_OUTCOME_UNRESOLVED",
      "SEPARATELY_AUTHORIZED_RECONCILIATION_REQUIRED",
    ],
    checklist,
    guidance: [
      "Keep order and reservation held; do not ask the buyer to pay again.",
      "Review independently verified settlement, exact contract, purchase window, acknowledgment, applicable notice and reversal evidence under separate authorization.",
      "Supplied consistency is not verification or approval; webhook acknowledgment is not fulfillment authorization.",
      "Do not run recovery staging against an already recovery-required order; preserve its refusal.",
      "No rebinding, release, charging, refund, email, fulfillment or other action is provided.",
    ],
  };
}
