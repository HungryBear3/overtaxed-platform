/**
 * Pure offline advisory summary of risk around a held order with late payment evidence.
 * No I/O, environment, clock, logging, persistence or mutation. Input is plain JSON data.
 *
 * LIMITATIONS
 * - Everything here is REPORTED by a caller. Nothing is authenticated or verified,
 *   including "independently reported" settlements and every reversal state.
 * - Risk tiers are a PROPOSAL only. They activate nothing and grant no authority.
 * - No late event means unknown/out-of-model. It never means that no payment exists.
 * - Event and session counts never establish settlements. Several sessions only flag
 *   possible exposure; only distinct reported settlement IDs are counted as settlements.
 * - The legacy verdict is returned unchanged. CONSISTENT there means supplied facts
 *   agree; it says nothing about the operational risk reported alongside it.
 * - Both holds are always preserved, whatever the evidence says.
 * - A reversal-type event raises risk as an observation only. It never changes the
 *   reported reversal state or claims a current one.
 * - Settlement independence needs one unambiguous usable source for the settlements,
 *   provider and events sections. Otherwise it is not assessed and none are counted.
 * - Output holds fixed labels, schema field names, booleans and counts only.
 *
 * "conflicting" covers disagreement, malformed values and unmet fixed expectations,
 * matching the legacy meaning. Times are epoch milliseconds; the maximum age has no default.
 */
import { projectLateCheckoutRecovery } from "./offline-late-checkout-recovery";
import type { Evidence, RecoveryRows } from "./offline-late-checkout-recovery";

type Row = Record<string, unknown>;
type Shape = (value: unknown) => boolean;
type Shapes = Readonly<Record<string, Shape>>;
type Loose<K extends PropertyKey> = Partial<Record<K, unknown>>;

const isRecord = (value: unknown): value is Row =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const record = (value: unknown): Row => (isRecord(value) ? value : {});
const list = (value: unknown): unknown[] =>
  Array.isArray(value) ? Array.from(value) : [];
const absent = (value: unknown) =>
  value === undefined || value === null || value === "";
const text: Shape = (value) =>
  typeof value === "string" && value.length > 0 && value.trim() === value;
const cents: Shape = (value) => Number.isSafeInteger(value) && Number(value) >= 0;
const finite = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : null;

const SECTIONS = [
  "order",
  "reservation",
  "attempt",
  "provider",
  "events",
  "settlements",
  "reversal",
  "review",
] as const;
const SNAPSHOT_SECTIONS = [
  "order",
  "reservation",
  "attempt",
  "provider",
  "review",
] as const;
const SUPPLIER_ROLES = [
  "OPERATOR",
  "INDEPENDENT_REVIEWER",
  "SYSTEM_EXPORT",
] as const;
const REVERSAL_STATES = [
  "UNKNOWN",
  "NONE_REPORTED",
  "REFUND_PENDING",
  "REFUND_COMPLETE",
  "PARTIAL_REVERSAL",
  "DISPUTE_OPEN",
] as const;
const BUYER_INTENTS = [
  "UNKNOWN",
  "NO_RETRY_REPORTED",
  "ABOUT_TO_RETRY",
] as const;
const ROOT_FIELDS = [
  "snapshot",
  "now",
  "maxAgeMs",
  "provenance",
  "events",
  "settlements",
  "reversal",
  "buyerIntent",
];
const member = <T extends string>(options: readonly T[], value: unknown) =>
  options.find((option) => option === value);

// Event observations reuse the snapshot provider names, so "id" is the session ID.
const EVENT_SHAPES = {
  eventId: text,
  eventType: text,
  id: text,
  orderId: text,
  email: text,
  payment_status: text,
  status: text,
  amount_total: cents,
  currency: text,
  paymentIntent: text,
};
// Bounded families, matched exactly. Any other noncompleted type is only a conflict.
const REVERSAL_EVENT =
  /^(?:charge\.refunded|transfer\.reversed|(?:refund|charge\.refund|charge\.dispute)\.[a-z_]+)$/;
const reversalEvent: Shape = (value) =>
  typeof value === "string" && REVERSAL_EVENT.test(value);
const SETTLEMENT_SHAPES = {
  settlementId: text,
  orderId: text,
  email: text,
  status: (value: unknown) => value === "SETTLED",
  amountCents: (value: unknown) => cents(value) && value !== 0,
  currency: text,
  independentlyReported: (value: unknown) => value === true,
};
const PROVENANCE_SHAPES = {
  source: text,
  readAt: (value: unknown) => finite(value) !== null,
  supplierRole: (value: unknown) => member(SUPPLIER_ROLES, value) !== undefined,
};

type SnapshotFields = {
  order: keyof RecoveryRows["order"];
  reservation: keyof RecoveryRows["reservation"];
  attempt: keyof RecoveryRows["attempt"];
  provider:
    | keyof typeof EVENT_SHAPES
    | "tier"
    | "priceId"
    | "productId"
    | "quantity"
    | "lineCount"
    | "unitAmount"
    | "lineAmountTotal"
    | "lineCurrency";
  review:
    | "purchaseWindow"
    | "acknowledgment"
    | "applicableNotice"
    | "reversal"
    | "attemptContract";
};
type Field = {
  [S in keyof SnapshotFields]: `${S}.${SnapshotFields[S]}`;
}[keyof SnapshotFields];

export type HeldPaymentRiskInput = {
  snapshot: { [S in keyof SnapshotFields]?: Loose<SnapshotFields[S]> };
  /** Caller-supplied epoch milliseconds. */
  now: number;
  /** Explicit policy in milliseconds. An age equal to the limit is not stale. */
  maxAgeMs: number;
  /** One read per section; disagreeing entries for a section are a conflict. */
  provenance: ({ section: (typeof SECTIONS)[number] } & Loose<
    keyof typeof PROVENANCE_SHAPES
  >)[];
  events: Loose<keyof typeof EVENT_SHAPES>[];
  settlements: Loose<keyof typeof SETTLEMENT_SHAPES>[];
  reversal: (typeof REVERSAL_STATES)[number];
  buyerIntent: (typeof BUYER_INTENTS)[number];
};

// Field-level mirror of the legacy groups. The legacy classifier keeps one verdict per
// group; this registry keeps every gap. Divergence raises DIAGNOSTIC_DRIFT.
type Check = {
  fields: readonly Field[];
  assess: (values: unknown[]) => Evidence[];
};
const single = (field: Field, assess: (value: unknown) => Evidence): Check => ({
  fields: [field],
  assess: (values) => values.map((value) => assess(value)),
});
const exact = (field: Field, expected: string | number | null) =>
  single(field, (value) =>
    value === undefined || (expected !== null && absent(value))
      ? "MISSING"
      : value === expected
        ? "CONSISTENT"
        : "CONFLICTING",
  );
const shaped = (field: Field, shape: Shape) =>
  single(field, (value) =>
    absent(value) ? "MISSING" : shape(value) ? "CONSISTENT" : "CONFLICTING",
  );
const review = (field: Field) =>
  single(field, (value) =>
    absent(value) || value === "MISSING"
      ? "MISSING"
      : value === "CONSISTENT"
        ? "CONSISTENT"
        : "CONFLICTING",
  );
// On disagreement every present member is named: which one is wrong is not knowable.
const same = (...fields: Field[]): Check => ({
  fields,
  assess: (values) => {
    const present = values.filter((value) => !absent(value));
    const disagree = present.some((value) => value !== present[0]);
    return values.map((value) =>
      absent(value)
        ? "MISSING"
        : disagree || !text(value)
          ? "CONFLICTING"
          : "CONSISTENT",
    );
  },
});
const CHECKS: readonly { category: string; checks: readonly Check[] }[] = [
  {
    category: "HELD_SOURCE_STATE",
    checks: [
      exact("order.status", "PAID_RECOVERY_REQUIRED"),
      exact("order.recoveryReason", "DURABLE_CONTRACT_MISMATCH"),
      exact("reservation.status", "RECONCILIATION_REQUIRED"),
      exact("reservation.reconciliationCode", "STRIPE_CHECKOUT_OUTCOME_UNKNOWN"),
    ],
  },
  {
    category: "UNRESOLVED_ATTEMPT",
    checks: [
      exact("order.stripeSessionId", null),
      exact("attempt.status", "INTENDED"),
      exact("attempt.stripeSessionId", null),
      exact("attempt.stripeStatus", null),
      exact("attempt.observedAt", null),
      shaped("attempt.idempotencyKey", text),
      shaped(
        "attempt.contractSha256",
        (value) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value),
      ),
    ],
  },
  {
    category: "DURABLE_IDENTITY",
    checks: [
      same(
        "order.id",
        "reservation.orderId",
        "attempt.orderId",
        "provider.orderId",
      ),
      same("reservation.id", "attempt.reservationId"),
      same("order.checkoutKey", "attempt.checkoutKey"),
    ],
  },
  {
    category: "LATE_EVENT_CORRELATION",
    checks: [
      exact("provider.eventType", "checkout.session.completed"),
      same("order.recoveryStripeSessionId", "provider.id"),
      same("order.recoveryStripeEventId", "provider.eventId"),
      same("order.email", "provider.email"),
      exact("order.tier", "T2"),
      exact("provider.tier", "T2"),
    ],
  },
  {
    category: "SETTLEMENT",
    checks: [
      exact("provider.payment_status", "paid"),
      exact("provider.status", "complete"),
      shaped("provider.paymentIntent", text),
      exact("order.amountPaid", 69),
      exact("order.checkoutAmountCents", 6900),
      exact("order.settledAmountCents", 6900),
      exact("provider.amount_total", 6900),
      exact("order.checkoutCurrency", "usd"),
      exact("order.settledCurrency", "usd"),
      exact("provider.currency", "usd"),
    ],
  },
  {
    category: "PRICE_PRODUCT",
    checks: [
      same(
        "order.checkoutPriceId",
        "reservation.checkoutPriceId",
        "provider.priceId",
      ),
      same(
        "order.checkoutProductId",
        "reservation.checkoutProductId",
        "provider.productId",
      ),
      exact("provider.quantity", 1),
      exact("provider.lineCount", 1),
      exact("provider.unitAmount", 6900),
      exact("provider.lineAmountTotal", 6900),
      exact("provider.lineCurrency", "usd"),
    ],
  },
  {
    category: "PURCHASE_WINDOW_REVIEW",
    checks: [review("review.purchaseWindow")],
  },
  {
    category: "ACKNOWLEDGMENT_REVIEW",
    checks: [review("review.acknowledgment")],
  },
  {
    category: "APPLICABLE_NOTICE_REVIEW",
    checks: [review("review.applicableNotice")],
  },
  { category: "REVERSAL_REVIEW", checks: [review("review.reversal")] },
  {
    category: "ATTEMPT_CONTRACT_REVIEW",
    checks: [review("review.attemptContract")],
  },
];
const KNOWN_FIELDS: readonly string[] = CHECKS.flatMap(({ checks }) =>
  checks.flatMap((check) => [...check.fields]),
);

function diagnose(snapshot: Row) {
  return CHECKS.map(({ category, checks }) => {
    const missing: Field[] = [];
    const conflicting: Field[] = [];
    checks.forEach(({ fields, assess }) => {
      const evidence = assess(
        fields.map((field) =>
          field
            .split(".")
            .reduce<unknown>((value, key) => record(value)[key], snapshot),
        ),
      );
      fields.forEach((field, index) => {
        if (evidence[index] === "MISSING") missing.push(field);
        if (evidence[index] === "CONFLICTING") conflicting.push(field);
      });
    });
    return { category, missing, conflicting };
  });
}

// Proposed tiers, advisory only. Every raised tier is reported, not just the first.
const PROPOSED_TIERS = {
  T1: "MONEY_RISK",
  T2: "TIME_OR_LATE_EVENT_UNKNOWN",
  T3: "EVIDENCE_CONFLICT",
  T4: "EVIDENCE_MISSING",
  T5: "CONSISTENT_AWAITING_SEPARATE_REVIEW",
} as const;
const SIGNAL_TIER = {
  REVERSAL_REPORTED: "T1",
  REVERSAL_EVENT_OBSERVED: "T1",
  BUYER_ABOUT_TO_RETRY: "T1",
  MULTIPLE_INDEPENDENT_SETTLEMENTS_REPORTED: "T1",
  POSSIBLE_DUPLICATE_EXPOSURE: "T1",
  LATE_EVENT_UNKNOWN: "T2",
  EVIDENCE_STALE: "T2",
  EVIDENCE_READ_IN_FUTURE: "T2",
  TIME_POLICY_INVALID: "T2",
  READ_TIME_NOT_ASSESSED: "T2",
  FIELD_CONFLICT: "T3",
  PROVENANCE_CONFLICT: "T3",
  PROVENANCE_INVALID: "T3",
  CONTRADICTORY_EVENT_REPLAY: "T3",
  CONTRADICTORY_SETTLEMENT_REPORT: "T3",
  SNAPSHOT_EVENT_NOT_OBSERVED: "T3",
  SETTLEMENT_SOURCE_NOT_INDEPENDENT: "T3",
  MALFORMED_INPUT: "T3",
  DIAGNOSTIC_DRIFT: "T3",
  FIELD_MISSING: "T4",
  PROVENANCE_MISSING: "T4",
  INDEPENDENT_SETTLEMENT_MISSING: "T4",
  SETTLEMENT_INDEPENDENCE_NOT_ASSESSED: "T4",
  REVERSAL_UNKNOWN: "T4",
  BUYER_INTENT_UNKNOWN: "T4",
  UNRECOGNIZED_FIELDS_NOT_ASSESSED: "T4",
} as const;
type Signal = keyof typeof SIGNAL_TIER;

const differs = (rows: Row[], field: string) =>
  new Set(rows.map((row) => row[field]).filter((value) => !absent(value)))
    .size > 1;
const contradicts = (rows: Row[], shapes: Shapes) =>
  Object.keys(shapes).some((field) => differs(rows, field));
const complete = (row: Row, shapes: Shapes) =>
  Object.entries(shapes).every(([field, shape]) => shape(row[field]));
const extras = (row: Row, known: readonly string[]) =>
  Object.keys(row).filter((key) => !known.includes(key)).length;
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
const distinct = (values: unknown[]) =>
  new Set(values.filter((value) => text(value))).size;
const without = (rows: Row[], field: string) =>
  rows.filter((row) => !text(row[field])).length;

/** Rows lacking a usable ID are never grouped; callers count them separately. */
function groupBy(rows: Row[], field: string): Row[][] {
  const groups = new Map<unknown, Row[]>();
  rows
    .filter((row) => text(row[field]))
    .forEach((row) =>
      groups.set(row[field], [...(groups.get(row[field]) ?? []), row]),
    );
  return Array.from(groups.values());
}

function observationFindings(
  prefix: "events" | "settlements",
  rows: Row[],
  groups: Row[][],
  shapes: Shapes,
  expected: Row,
) {
  const entries = Object.entries(shapes);
  const label = ([field]: [string, Shape]) => `${prefix}.${field}`;
  return {
    missing: entries
      .filter(([field]) => rows.some((row) => absent(row[field])))
      .map(label),
    conflicting: entries
      .filter(
        ([field, shape]) =>
          groups.some((group) => differs(group, field)) ||
          rows.some(
            (row) =>
              !absent(row[field]) &&
              (!shape(row[field]) ||
                (!absent(expected[field]) && row[field] !== expected[field])),
          ),
      )
      .map(label),
  };
}

function assessProvenance(
  rows: Row[],
  now: number | null,
  maxAge: number | null,
) {
  const entries = Object.entries(PROVENANCE_SHAPES);
  return SECTIONS.map((section) => {
    const own = rows.filter((row) => row.section === section);
    const reads = own
      .map((row) => finite(row.readAt))
      .filter((value): value is number => value !== null);
    return {
      section,
      missing: entries
        .filter(
          ([field]) =>
            own.length === 0 || own.some((row) => absent(row[field])),
        )
        .map(([field]) => field),
      invalid: entries
        .filter(([field, shape]) =>
          own.some((row) => !absent(row[field]) && !shape(row[field])),
        )
        .map(([field]) => field),
      conflicting: entries
        .filter(([field]) => differs(own, field))
        .map(([field]) => field),
      stale:
        now !== null &&
        maxAge !== null &&
        reads.some((read) => now - read > maxAge),
      future: now !== null && reads.some((read) => read > now),
      ageAssessed:
        now !== null &&
        maxAge !== null &&
        reads.length > 0 &&
        reads.length === own.length,
    };
  });
}

export function summarizeHeldPaymentRisk(input: HeldPaymentRiskInput) {
  const root = record(input);
  const snapshot = record(root.snapshot);
  const order = record(snapshot.order);
  const provider = record(snapshot.provider);
  const events = list(root.events).map(record);
  const settlements = list(root.settlements).map(record);
  const provenanceRows = list(root.provenance).map(record);
  const now = finite(root.now);
  const maxAge = finite(root.maxAgeMs);
  const reversal = member(REVERSAL_STATES, root.reversal);
  const buyerIntent = member(BUYER_INTENTS, root.buyerIntent);

  const legacy = projectLateCheckoutRecovery(root.snapshot);
  const fieldFindings = diagnose(snapshot);
  const parity =
    legacy.checklist.length === fieldFindings.length &&
    fieldFindings.every((finding, index) => {
      const item = legacy.checklist[index];
      const evidence: Evidence = finding.conflicting.length
        ? "CONFLICTING"
        : finding.missing.length
          ? "MISSING"
          : "CONSISTENT";
      return item?.category === finding.category && item.evidence === evidence;
    });

  // The snapshot copy of an event joins contradiction checks, never delivery counts.
  const eventGroups = groupBy(events, "eventId");
  const withSnapshot = (group: Row[]) =>
    group.some((row) => row.eventId === provider.eventId)
      ? [...group, provider]
      : group;
  const comparedEvents = eventGroups.map(withSnapshot);
  const eventFields = Object.keys(EVENT_SHAPES);
  const replays = eventGroups.filter(
    (group) =>
      group.length > 1 && !contradicts(withSnapshot(group), EVENT_SHAPES),
  );
  const ordinary = replays.filter((group) =>
    group.every(
      (row) => complete(row, EVENT_SHAPES) && extras(row, eventFields) === 0,
    ),
  );
  const repeats = (groups: Row[][]) =>
    sum(groups.map((group) => group.length - 1));

  const settlementGroups = groupBy(settlements, "settlementId");
  const sourcesOf = (section: string) =>
    provenanceRows
      .filter((row) => row.section === section && text(row.source))
      .map((row) => row.source);
  const eventSources = [...sourcesOf("provider"), ...sourcesOf("events")];
  const sharedSource = sourcesOf("settlements").some((source) =>
    eventSources.includes(source),
  );
  // Every entry must carry the section's one source; bad entries are not skipped.
  const hasUsableSource = (section: string) => {
    const own = provenanceRows.filter((row) => row.section === section);
    return (
      own.length > 0 &&
      own.every((row) => text(row.source)) &&
      distinct(own.map((row) => row.source)) === 1
    );
  };
  const sourcesAssessed = ["settlements", "provider", "events"].every(
    (section) => hasUsableSource(section),
  );
  const independent = sourcesAssessed && !sharedSource;
  // A contradicted ID or a source not known to be independent is not a clean fact.
  // Counted rows are reported only; amount or currency mismatches stay conflicts.
  const reportedSettlements = !independent
    ? 0
    : settlementGroups.filter(
        (group) =>
          !contradicts(group, SETTLEMENT_SHAPES) &&
          group.some(
            (row) =>
              complete(row, SETTLEMENT_SHAPES) &&
              row.orderId === order.id &&
              row.email === order.email,
          ),
      ).length;

  const observations = {
    events: observationFindings(
      "events",
      events,
      comparedEvents,
      EVENT_SHAPES,
      {
        orderId: order.id,
        email: order.email,
        eventType: "checkout.session.completed",
        payment_status: "paid",
        status: "complete",
        amount_total: order.settledAmountCents,
        currency: order.settledCurrency,
      },
    ),
    settlements: observationFindings(
      "settlements",
      settlements,
      settlementGroups,
      SETTLEMENT_SHAPES,
      {
        orderId: order.id,
        email: order.email,
        amountCents: order.settledAmountCents,
        currency: order.settledCurrency,
      },
    ),
  };
  const provenance = assessProvenance(provenanceRows, now, maxAge);
  const lateEvent = events.some(
    (row) =>
      row.eventType === "checkout.session.completed" &&
      [row.eventId, row.id, row.orderId, row.email].every(text) &&
      row.orderId === order.id &&
      row.email === order.email,
  );

  const counts = {
    eventObservations: events.length,
    eventsWithoutEventId: without(events, "eventId"),
    distinctEventIds: eventGroups.length,
    ordinaryRedeliveries: repeats(ordinary),
    unresolvedReplays: repeats(replays) - repeats(ordinary),
    contradictoryEventIds: comparedEvents.filter((group) =>
      contradicts(group, EVENT_SHAPES),
    ).length,
    // Includes session IDs carried by the snapshot itself.
    distinctSessionIds: distinct([
      ...events.map((row) => row.id),
      provider.id,
      order.recoveryStripeSessionId,
      order.stripeSessionId,
    ]),
    eventsWithoutSessionId: without(events, "id"),
    settlementObservations: settlements.length,
    settlementsWithoutId: without(settlements, "settlementId"),
    contradictorySettlementIds: settlementGroups.filter((group) =>
      contradicts(group, SETTLEMENT_SHAPES),
    ).length,
    independentlyReportedDistinctSettlements: reportedSettlements,
    unrecognizedFields:
      extras(root, ROOT_FIELDS) +
      extras(snapshot, SNAPSHOT_SECTIONS) +
      sum(
        SNAPSHOT_SECTIONS.map(
          (section) =>
            Object.keys(record(snapshot[section])).filter(
              (key) => !KNOWN_FIELDS.includes(`${section}.${key}`),
            ).length,
        ),
      ) +
      sum(events.map((row) => extras(row, eventFields))) +
      sum(
        settlements.map((row) => extras(row, Object.keys(SETTLEMENT_SHAPES))),
      ) +
      sum(
        provenanceRows.map((row) =>
          extras(row, ["section", ...Object.keys(PROVENANCE_SHAPES)]),
        ),
      ),
    malformedInputs:
      [
        input,
        root.snapshot,
        ...SNAPSHOT_SECTIONS.map((section) => snapshot[section]),
      ].filter((value) => !absent(value) && !isRecord(value)).length +
      [root.events, root.settlements, root.provenance].filter(
        (value) => !absent(value) && !Array.isArray(value),
      ).length +
      [...list(root.events), ...list(root.settlements)].filter(
        (value) => !isRecord(value),
      ).length +
      provenanceRows.filter(
        (row) => member(SECTIONS, row.section) === undefined,
      ).length +
      (!absent(root.reversal) && reversal === undefined ? 1 : 0) +
      (!absent(root.buyerIntent) && buyerIntent === undefined ? 1 : 0),
  };

  const findings = [
    ...fieldFindings,
    observations.events,
    observations.settlements,
  ];
  const reversalState = reversal ?? "UNKNOWN";
  const buyerIntentState = buyerIntent ?? "UNKNOWN";
  const signals: Record<Signal, boolean> = {
    REVERSAL_REPORTED:
      reversalState !== "UNKNOWN" && reversalState !== "NONE_REPORTED",
    // Needs no event ID or correlation; the root reversal report is left as given.
    REVERSAL_EVENT_OBSERVED: [...events, provider].some((row) =>
      reversalEvent(row.eventType),
    ),
    BUYER_ABOUT_TO_RETRY: buyerIntentState === "ABOUT_TO_RETRY",
    MULTIPLE_INDEPENDENT_SETTLEMENTS_REPORTED: reportedSettlements > 1,
    // Unidentified rows count as possibly separate; they never count as settlements.
    POSSIBLE_DUPLICATE_EXPOSURE:
      counts.distinctSessionIds + counts.eventsWithoutSessionId > 1 ||
      settlementGroups.length + counts.settlementsWithoutId > 1 ||
      distinct([
        ...events.map((row) => row.paymentIntent),
        provider.paymentIntent,
      ]) > 1,
    LATE_EVENT_UNKNOWN: !lateEvent,
    EVIDENCE_STALE: provenance.some((item) => item.stale),
    EVIDENCE_READ_IN_FUTURE: provenance.some((item) => item.future),
    TIME_POLICY_INVALID: now === null || maxAge === null,
    READ_TIME_NOT_ASSESSED: provenance.some((item) => !item.ageAssessed),
    FIELD_CONFLICT: findings.some((item) => item.conflicting.length > 0),
    PROVENANCE_CONFLICT: provenance.some((item) => item.conflicting.length > 0),
    PROVENANCE_INVALID: provenance.some((item) => item.invalid.length > 0),
    CONTRADICTORY_EVENT_REPLAY: counts.contradictoryEventIds > 0,
    CONTRADICTORY_SETTLEMENT_REPORT: counts.contradictorySettlementIds > 0,
    SNAPSHOT_EVENT_NOT_OBSERVED:
      events.length > 0 &&
      text(provider.eventId) &&
      !events.some((row) => row.eventId === provider.eventId),
    SETTLEMENT_SOURCE_NOT_INDEPENDENT: sharedSource,
    SETTLEMENT_INDEPENDENCE_NOT_ASSESSED: !sourcesAssessed,
    MALFORMED_INPUT: counts.malformedInputs > 0,
    DIAGNOSTIC_DRIFT: !parity,
    FIELD_MISSING: findings.some((item) => item.missing.length > 0),
    PROVENANCE_MISSING: provenance.some((item) => item.missing.length > 0),
    INDEPENDENT_SETTLEMENT_MISSING: reportedSettlements === 0,
    REVERSAL_UNKNOWN: reversalState === "UNKNOWN",
    BUYER_INTENT_UNKNOWN: buyerIntentState === "UNKNOWN",
    UNRECOGNIZED_FIELDS_NOT_ASSESSED: counts.unrecognizedFields > 0,
  };
  const raised = (Object.keys(SIGNAL_TIER) as Signal[]).filter(
    (signal) => signals[signal],
  );
  const tiers = (["T1", "T2", "T3", "T4"] as const).filter((tier) =>
    raised.some((signal) => SIGNAL_TIER[signal] === tier),
  );
  const tier = tiers[0] ?? "T5";

  return {
    mode: "OFFLINE_ADVISORY_ONLY" as const,
    orderHold: "PRESERVE" as const,
    reservationHold: "PRESERVE" as const,
    releaseAllowed: false as const,
    actions: [] as never[],
    buyerStatus: "UNRESOLVED" as const,
    evidenceBasis: "REPORTED_NOT_AUTHENTICATED" as const,
    legacyEvidence: {
      evidence: legacy.evidence,
      checklist: legacy.checklist.map(({ category, evidence }) => ({
        category,
        evidence,
      })),
    },
    fieldFindings,
    observationFindings: observations,
    provenance,
    lateEvent: lateEvent
      ? ("REPORTED" as const)
      : ("UNKNOWN_OUT_OF_MODEL" as const),
    reversalReported: reversalState,
    buyerIntentReported: buyerIntentState,
    counts,
    signals,
    policy: {
      status: "PROPOSED_ADVISORY_ONLY" as const,
      tier,
      label: PROPOSED_TIERS[tier],
      tiers,
    },
  };
}
