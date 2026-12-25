/**
 * Pure offline operator handoff packet for a held order with late payment evidence.
 * No CLI, I/O, environment, clock, logging, persistence or mutation.
 *
 * The packet is an UNBOUND advisory. It names no case, assigns nobody, transfers
 * nothing, starts no clock and authorizes no remedy or release. See
 * docs/offline-held-payment-handoff.md for the input contract and limitations.
 */
import { summarizeHeldPaymentRisk } from "./offline-held-payment-risk";
import type { HeldPaymentRiskInput } from "./offline-held-payment-risk";
import { projectLateCheckoutRecovery } from "./offline-late-checkout-recovery";

/** Input is plain JSON data; absent or malformed input still yields a held packet. */
export function buildHeldPaymentHandoff(input: unknown) {
  const snapshot = (input as { snapshot?: unknown } | null | undefined)
    ?.snapshot;
  return {
    // Fixed values, never derived from input.
    kind: "OFFLINE_HELD_PAYMENT_HANDOFF" as const,
    packetStatus: "UNBOUND_ADVISORY_PACKET" as const,
    orderHold: "PRESERVE" as const,
    reservationHold: "PRESERVE" as const,
    releaseAllowed: false as const,
    actions: [] as never[],
    buyerStatus: "UNRESOLVED" as const,
    ownership: "UNASSIGNED" as const,
    transfer: "NOT_ESTABLISHED" as const,
    operatingClock: "NOT_AUTHORIZED" as const,
    remedyAuthority: "NOT_AUTHORIZED" as const,
    timeBasis: "CALLER_SUPPLIED_ADVISORY_COMPARISON_ONLY" as const,
    legacyBlockers: projectLateCheckoutRecovery(snapshot).blockers,
    // Nested whole, so signals and findings added there later are never dropped.
    // The summarizer treats every member as unknown at runtime.
    advisory: summarizeHeldPaymentRisk(input as HeldPaymentRiskInput),
  };
}

/** Deterministic JSON text: fixed key order, two-space indent, trailing newline. */
export function exportHeldPaymentHandoff(input: unknown): string {
  return `${JSON.stringify(buildHeldPaymentHandoff(input), null, 2)}\n`;
}
