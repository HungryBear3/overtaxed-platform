"use client";
import { CheckWaiting } from "@/components/check/CheckWaiting";
import { responseSubjectPinMatches, SUBJECT_PIN_MISMATCH_TEXT, useCheckRequest } from "@/components/check/useCheckRequest";
import { KeepCheck } from '@/components/check/KeepCheck'
import { RecordsFirstSection } from "@/components/check/RecordsFirstSection";
import { provenComparableShortfall, recordsFirstView, type RecordsFirstView } from "@/lib/free-check-records-first";
import { freeCheckMeasurementRequestFields } from "@/lib/analytics/free-check-measurement-client";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  StatusChip,
  StickyAddressBar,
  LiveTicker,
} from "@/components/ot-design/SiteChrome";
import { analytics } from "@/lib/analytics/events";
import { isPreviewFreeCheckResponse } from "@/lib/analytics/free-check-funnel";
import { CC_01, CC_02, CC_05, CC_10, CC_11, CC_12, cc08, cc16 } from "@/lib/copy/canonical";
import {
  SAME_DAY_REQUIRED_WITHIN_DAYS,
  SERVING_AGE_CEILING_MS,
  countyCalendarDay,
  daysRemainingAtRenderTime,
} from "@/lib/deadlines/official-source-state";
import {
  FREE_COMPARISON_NO_CONCLUSION_TEXT,
  FREE_COMPARISON_UNAVAILABLE_TEXT,
  describeComparisonEvidence,
  freeComparisonBrief,
  isFreeCheckSharedMetric,
  type FreeComparisonBrief,
} from "@/lib/free-check-comparison-contract";
import {
  isCanonicalFreeCheckOutcome,
  type FreeCheckOutcome,
} from "@/lib/free-check-outcome-contract";
import { NEUTRAL_REPORT_LIMITS, NEUTRAL_REPORT_NAME, NEUTRAL_REPORT_PRICE, NEUTRAL_REPORT_QA, NEUTRAL_REPORT_REFUND, NEUTRAL_REPORT_SUMMARY, NEUTRAL_REPORT_TURNAROUND } from "@/lib/copy/neutral-report";

/*
 * The local `SAMPLE_RESULT` is gone.
 *
 * It held Cicero, an open window closing "Jul 31, 2026" with 17 days left, and
 * $1,420/yr — $4,260 over three years — and `normalizeCheckResult` spread it as
 * the *base object* of every result it produced. Any field the real response
 * did not carry was therefore filled in from the sample and rendered with no
 * mark distinguishing it, so a genuine Cook County lookup that came back thin
 * displayed a stranger's township, a fabricated deadline, a countdown, and a
 * dollar figure, and the surface had no way to tell that had happened.
 *
 * Absent data is now null and renders as absent.
 */

type WindowStatus = "open" | "closed" | "upcoming" | "unknown";

type WindowProvenance = { sourceUrl: string; retrievedAt: string };

type ResultOutcome = FreeCheckOutcome;

type Result = {
  /** Identifies one check response. Unchanged when its window expires. */
  checkId: number;
  address: string;
  township: string | null;
  windowStatus: WindowStatus;
  windowCloses: string | null;
  windowOpens: string | null;
  /** Null unless the window verified open. Never defaulted. */
  windowDaysRemaining: number | null;
  /** Official source and retrieval instant. Null suppresses every window date. */
  windowProvenance: WindowProvenance | null;
  /** Instant (ms) at which every window claim must go. Null when none is shown. */
  windowFreshUntil: number | null;
  windowCheckoutAllowed?: boolean;
  yourAssessed: number | null;
  compsAvg: number | null;
  assessmentLevel: number | null;
  overpayPerYear: number | null;
  overpay3Year: number | null;
  comps: number;
  /** The report's comparison, when the route released one. Never computed here. */
  comparisonBrief: FreeComparisonBrief | null;
  comparisonProvenance: string | null;
  comparablePins: string[];
  /** The route withheld the comparison, as distinct from an older payload. */
  comparisonUnavailable: boolean;
  insufficientComparisonMinimum?: number;
  /** The one proven comparable-shortfall boolean, from the shared helper. */
  comparisonShortfallProven?: boolean;
  /** How the route selected the comparables, when it said. Never inferred. */
  compsLabel: string | null;
  /** The route's single evaluated outcome. Null only for a malformed response. */
  outcome: ResultOutcome | null;
  /** Whether the wire disclosure equalled CC-02 exactly. CC-02 itself always renders from the module. */
  disclosureTrusted: boolean;
  /** Records-first card view from the shared helper. Null keeps the existing card. */
  recordsFirst: RecordsFirstView | null;
  preview?: boolean;
  submittedInput?: string;
  source?: string;
};

type RawCheckResult = Omit<Partial<Result>, "comps"> & {
  /** A count on the legacy preview shape, the comparable list on the route's. */
  comps?: unknown;
  sharedMetric?: unknown;
  comparisonEvidence?: unknown;
  noAssessedValue?: boolean | null;
  equityRatio?: number | null;
  subject?: {
    address?: string | null;
    city?: string | null;
    zipCode?: string | null;
    township?: string | null;
    assessedTotalValue?: number | null;
    marketValue?: number | null;
  };
  avgComparableAssessedValue?: number | null;
  assessmentGap?: number | null;
  potentialOverpaymentPerYear?: number | null;
  potentialOverpayment3Year?: number | null;
  compCount?: number | null;
  compSelection?: { basis?: string | null; distanceRanked?: boolean | null; label?: string | null } | null;
  appealWindowStatus?: {
    township?: string | null;
    status?: WindowStatus | null;
    openDate?: string | null;
    closeDate?: string | null;
    pendingReason?: string | null;
    showDates?: boolean;
    sourceUrl?: string | null;
    retrievedAt?: string | null;
    freshnessExpiresAt?: string | null;
    showCountdown?: boolean | null;
    allowCheckout?: boolean | null;
  } | null;
  source?: string | null;
  mode?: string | null;
  /** Checked against CC-02, never rendered. */
  disclosure?: unknown;
};

/** Null, not a fallback. A number we do not have must not become one we do. */
function asFiniteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function formatIsoDateLabel(iso?: string | null): string | null {
  if (!iso) return null;
  const d = new Date(`${iso}T12:00:00`);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

/** Round-trips the calendar day so Feb 31 is refused rather than rolled forward. */
function isCalendarDay(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const ms = Date.parse(`${value}T00:00:00Z`);
  return !Number.isNaN(ms) && new Date(ms).toISOString().slice(0, 10) === value;
}

/** A zoned instant on a real calendar day, in ms, or null. */
function parseZonedInstant(value: unknown): number | null {
  if (typeof value !== "string" || !ISO_INSTANT.test(value) || !isCalendarDay(value.slice(0, 10))) return null;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : ms;
}

const ASSESSOR_SOURCE_NAME = "Cook County Assessor";
const ASSESSOR_HOSTS = new Set(["cookcountyassessoril.gov", "www.cookcountyassessoril.gov"]);
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;
/** Tolerates a slightly slow visitor clock, not a fabricated retrieval time. */
const RETRIEVAL_CLOCK_SKEW_MS = 5 * 60_000;

/**
 * The payload's own window provenance, or null. Nothing here is defaulted.
 *
 * This checks that the payload names a source and an instant we can show. It
 * does not prove the county page was fetched; the canonical projector owns that.
 */
function windowProvenanceFrom(aw: RawCheckResult["appealWindowStatus"]): WindowProvenance | null {
  if (aw?.showDates !== true || aw.pendingReason !== null) return null;
  const { sourceUrl, retrievedAt } = aw;
  if (typeof sourceUrl !== "string" || typeof retrievedAt !== "string") return null;
  const retrievedMs = parseZonedInstant(retrievedAt);
  if (retrievedMs === null || retrievedMs > Date.now() + RETRIEVAL_CLOCK_SKEW_MS) return null;
  // One malformed date discredits the pair, as it does in the canonical state.
  if (![aw.openDate, aw.closeDate].every((date) => date == null || isCalendarDay(date))) return null;
  try {
    const url = new URL(sourceUrl);
    if (url.protocol !== "https:" || url.username || url.password || url.port || !ASSESSOR_HOSTS.has(url.hostname)) return null;
  } catch {
    return null;
  }
  return { sourceUrl, retrievedAt };
}

/**
 * The instant at which a sourced window view goes stale, or null if it already is.
 *
 * That is the canonical expiry or the next Chicago midnight, whichever is first,
 * and never later than one serving period from now, so a slow visitor clock
 * cannot stretch it. A missing or malformed expiry is treated as stale.
 */
function windowFreshUntilFrom(
  aw: NonNullable<RawCheckResult["appealWindowStatus"]>,
  retrievedAt: string,
): number | null {
  const now = Date.now();
  const expiresMs = parseZonedInstant(aw.freshnessExpiresAt);
  if (expiresMs === null || expiresMs <= now) return null;

  // The canonical same-day rule: open or near windows need a retrieval from today.
  const today = countyCalendarDay(now);
  const nowIso = new Date(now).toISOString();
  const near = [aw.openDate, aw.closeDate].some((date) => {
    const days = date ? daysRemainingAtRenderTime(date, nowIso) : null;
    return days !== null && days <= SAME_DAY_REQUIRED_WITHIN_DAYS;
  });
  if ((aw.status === "open" || near) && countyCalendarDay(Date.parse(retrievedAt)) !== today) return null;

  const until = Math.min(expiresMs, now + SERVING_AGE_CEILING_MS);
  if (countyCalendarDay(until) === today) return until;
  // Chicago's offset is a whole number of hours, so a midnight crossed within
  // the last 15 minutes is the most recent top of the hour, DST included.
  return Math.floor(until / 3_600_000) * 3_600_000;
}

/** County-local reading of the instant; the exact value stays in `dateTime`. */
function formatRetrievedAt(retrievedAt: string): string {
  return new Date(retrievedAt).toLocaleString("en-US", {
    timeZone: "America/Chicago",
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  });
}

let lastCheckId = 0;

function normalizeCheckResult(
  raw?: RawCheckResult | null,
  preview = true,
  submittedInput = "",
): Result {
  const r = raw ?? {};
  const subject = r.subject;
  const aw = r.appealWindowStatus;
  const township = aw?.township ?? subject?.township ?? r.township ?? null;
  // A date without a valid source, retrieval time and unexpired freshness is
  // not shown at all.
  const sourced = windowProvenanceFrom(aw);
  const windowFreshUntil = sourced && aw ? windowFreshUntilFrom(aw, sourced.retrievedAt) : null;
  const windowProvenance = windowFreshUntil === null ? null : sourced;
  // Chicago calendar days: 0 on the final filing day, null once it has passed.
  const closeDaysLeft =
    windowProvenance && aw?.closeDate
      ? daysRemainingAtRenderTime(aw.closeDate, new Date().toISOString())
      : null;
  const closeLabel = closeDaysLeft !== null ? formatIsoDateLabel(aw?.closeDate) : null;
  const openLabel = windowProvenance ? formatIsoDateLabel(aw?.openDate) : null;

  // Unrecognized statuses resolve to "unknown". This previously resolved to
  // "open" — the one value that unlocks the deadline CTA — so a status the
  // client did not recognize became the most permissive state it had.
  const status: WindowStatus =
    windowProvenance && (aw?.status === "open" || aw?.status === "closed" || aw?.status === "upcoming")
      ? aw.status
      : "unknown";

  const verifiedOpen = status === "open" && closeDaysLeft !== null;

  // CC-02 must arrive exactly. Missing, null or altered disclosure means the
  // payload did not come from a build that agrees with the copy contract, so
  // nothing else it asserts is trusted: no outcome, no figures, no offer.
  const disclosureTrusted = r.disclosure === CC_02;
  const outcome = disclosureTrusted && isCanonicalFreeCheckOutcome(r.outcome) ? r.outcome : null;
  const comparisonBrief =
    outcome?.showRecordComparison && isFreeCheckSharedMetric(r.sharedMetric)
      ? freeComparisonBrief(r.sharedMetric)
      : null;
  // One input for the card and the proven shortfall boolean, so the fallback
  // line and the device save can never disagree with the card.
  const recordsInput = {
    outcome,
    disclosure: r.disclosure,
    sharedMetric: r.sharedMetric,
    comparisonEvidence: r.comparisonEvidence,
    insufficientComparisonMinimum: r.insufficientComparisonMinimum,
    noAssessedValue: r.noAssessedValue,
    source: r.source,
    preview,
  };

  return {
    checkId: ++lastCheckId,
    address: subject
      ? [subject.address, subject.city, subject.zipCode].filter(Boolean).join(", ")
      : (r.address ?? "This property"),
    township,
    windowStatus: status,
    windowFreshUntil,
    windowCheckoutAllowed: verifiedOpen && aw?.pendingReason === null && aw?.showDates === true && aw?.allowCheckout === true,
    windowCloses: closeLabel && township ? `${township} window closes ${closeLabel}` : null,
    windowOpens: openLabel ? `Opens ${openLabel}` : null,
    // The date may be shown without the countdown; the countdown needs its own permission.
    windowDaysRemaining: verifiedOpen && aw?.showCountdown === true ? closeDaysLeft : null,
    windowProvenance,
    yourAssessed: disclosureTrusted ? asFiniteNumber(subject?.assessedTotalValue ?? r.yourAssessed) : null,
    compsAvg: disclosureTrusted ? asFiniteNumber(r.avgComparableAssessedValue ?? r.compsAvg) : null,
    assessmentLevel: disclosureTrusted ? asFiniteNumber(r.equityRatio ?? r.assessmentLevel) : null,
    overpayPerYear: null,
    overpay3Year: null,
    comps: asFiniteNumber(r.compCount ?? r.comps) ?? 0,
    comparisonBrief,
    comparisonProvenance: comparisonBrief ? describeComparisonEvidence(r.comparisonEvidence) : null,
    comparablePins:
      comparisonBrief && Array.isArray(r.comps)
        ? r.comps.flatMap((comp: { pin?: unknown } | null) => (typeof comp?.pin === "string" ? [comp.pin] : []))
        : [],
    comparisonUnavailable: !comparisonBrief && !r.noAssessedValue && r.sharedMetric !== undefined,
    comparisonShortfallProven: provenComparableShortfall(recordsInput),
    compsLabel: typeof r.compSelection?.label === "string" ? r.compSelection.label : null,
    // The homepage is a second consumer of the same response used by /check.
    // It must not trust a capability tuple that the shared matrix rejects.
    outcome,
    disclosureTrusted,
    recordsFirst: recordsFirstView(recordsInput),
    preview,
    submittedInput: submittedInput.trim(),
    source: typeof r.source === "string" ? r.source : undefined,
  };
}

/**
 * The same result with every window claim removed.
 *
 * This replaces the stored result rather than hiding it at render, so nothing
 * is left for a clock rollback to bring back. Only a new check restores a window.
 */
function withoutWindowAuthority(result: Result): Result {
  return {
    ...result,
    windowStatus: "unknown",
    windowCloses: null,
    windowOpens: null,
    windowDaysRemaining: null,
    windowProvenance: null,
    windowFreshUntil: null,
    windowCheckoutAllowed: false,
  };
}

const FREE_CHECK_RESULT_EVENT = "ot:free-check-result";

const fmtUSD = (n: number) =>
  n.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
  });

function formatPinDisplay(raw: string) {
  const digits = raw.replace(/\D/g, "").slice(0, 14);
  let f = "";
  if (digits.length > 0) f += digits.slice(0, 2);
  if (digits.length > 2) f += "-" + digits.slice(2, 4);
  if (digits.length > 4) f += "-" + digits.slice(4, 7);
  if (digits.length > 7) f += "-" + digits.slice(7, 10);
  if (digits.length > 10) f += "-" + digits.slice(10, 14);
  return f;
}

function HeroNarrative({ neutralReport = false }: { neutralReport?: boolean }) {
  return (
    <div className="ot-hero-narrative">
      <StatusChip />
      <h1 className="ot-h1">
        {neutralReport ? <>See the <em>official records</em> behind your Cook County assessment.</> : <>Is Cook County <em>over-assessing</em> your home?</>}
      </h1>
      {/* "nearby" is gone from all three of these. Nothing in the free check
          computes a distance: comparables are every parcel meeting the report's
          selection rule within the subject's CCAO neighbourhood. */}
      <p className="ot-hero-subhead">{neutralReport ? "Review your assessment facts beside properties selected by clear, published matching filters." : "See where your assessed value lands against comparable Cook County homes."}</p>
      <p className="ot-hero-valueprop">
        Plain math on Cook County&apos;s own public records — no signup, no
        credit card. We show what the public record does and does not support.
      </p>
      <ul className="ot-hero-deliverables">
        {/* The "estimated annual + 3-year overpayment in dollars" line that
            stood first is gone. The route computes neither figure on any path
            and sends both as null — it was a promise of a number this product
            deliberately no longer produces, made at the top of the page. */}
        <li>
          <span className="ot-tick">✓</span>
          <span>
            Your assessed value vs. <strong>{neutralReport ? "matching" : "comparable"} properties</strong> on Cook County&apos;s public record
          </span>
        </li>
        <li>
          <span className="ot-tick">✓</span>
          <span>
            Your assessment level, where the county publishes a market value, against its{" "}
            <strong>10% residential target</strong>
          </span>
        </li>
        <li>
          <span className="ot-tick">✓</span>
          <span>
            Your township&apos;s <strong>appeal window status</strong>
          </span>
        </li>
      </ul>
    </div>
  );
}

/**
 * The window strip under a check result.
 *
 * Every field is nullable now, which is the point: the old signature required a
 * township name, a close date, and a day count, so the only way to render an
 * unverified window was to invent all three. The `unknown` arm previously
 * printed `closeDate` — a value it had just been told did not exist — into the
 * slot where a date belongs, and the right-hand cell fell through to the same
 * string. A row with no verified date now says so and sends the reader to the
 * county, which is the only source that can answer it today.
 */
function TownshipDeadline({
  township,
  daysRemaining,
  closeDate,
  openDate,
  status = "unknown",
  sticky = false,
  provenance = null,
}: {
  township: string | null;
  daysRemaining: number | null;
  closeDate: string | null;
  openDate?: string | null;
  status?: WindowStatus;
  sticky?: boolean;
  provenance?: WindowProvenance | null;
}) {
  // A day count is only meaningful beside a verified close date. Without one,
  // urgency is a claim about a schedule we have not read.
  const dated = status === "open" && closeDate !== null;
  const verified = dated && daysRemaining !== null;

  let tier: "info" | "urgent" | "soon" | "future" | "unknown" = "unknown";
  if (status === "upcoming") tier = "future";
  else if (status === "unknown" || status === "closed") tier = "unknown";
  else if (verified && daysRemaining! < 7) tier = "urgent";
  else if (verified && daysRemaining! < 30) tier = "soon";
  else if (status === "open") tier = "info";

  const stickyClass = sticky && tier === "urgent" ? "is-sticky" : "";

  // CC-08 accompanies a date that is actually on screen, and only then.
  const showsDate = dated || (status === "upcoming" && Boolean(closeDate ?? openDate));

  return (
    <>
    <div
      className={`ot-deadline ot-deadline-${tier} ${stickyClass}`}
      role="status"
    >
      <div className="ot-deadline-l">
        <span className="ot-deadline-dot" />
        <strong>{township ? `${township} Township` : "Township not established"}</strong>
      </div>
      <div className="ot-deadline-c">
        {status === "closed" ? (
          <><strong>Closed</strong><span>Appeal window closed</span></>
        ) : status === "upcoming" ? (
          <><strong>Not open yet</strong><span>{openDate ?? (provenance ? "Opening date not published" : "Opening date not verified")}</span></>
        ) : verified ? (
          <>
            <strong>{daysRemaining! <= 0 ? "Closes today" : `${daysRemaining} day${daysRemaining === 1 ? "" : "s"}`}</strong>
            <span>{daysRemaining! <= 0 ? "appeal window closes" : "until close"}</span>
          </>
        ) : dated ? (
          <><strong>Open</strong><span>Appeal window open</span></>
        ) : (
          <><strong>No verified date</strong><span>Confirm with the county</span></>
        )}
      </div>
      <div className="ot-deadline-r">
        {showsDate ? (
          closeDate ?? openDate ?? ""
        ) : (
          <a
            href="https://www.cookcountyassessoril.gov/assessment-calendar-and-deadlines"
            target="_blank"
            rel="noopener noreferrer"
          >
            County calendar →
          </a>
        )}
      </div>
    </div>
    {provenance && status === "closed" && township && (
      <div className="ot-result-altline" role="note">
        {cc16({ stage: "Assessor", township, source: ASSESSOR_SOURCE_NAME, timestamp: formatRetrievedAt(provenance.retrievedAt) })}{" "}
        This check does not verify Board of Review dates.{" "}
        <a href={provenance.sourceUrl} target="_blank" rel="noopener noreferrer">View the official source</a>
      </div>
    )}
    {provenance && showsDate && (
      <div className="ot-result-altline" role="note" data-testid="township-deadline-provenance">
        <span data-testid="township-deadline-cc08">
          {cc08({ source: ASSESSOR_SOURCE_NAME, timestamp: formatRetrievedAt(provenance.retrievedAt) })}
        </span>{" "}
        <a href={provenance.sourceUrl} target="_blank" rel="noopener noreferrer">View the official source</a>
        {" \u00b7 Retrieved "}
        <time dateTime={provenance.retrievedAt}>{formatRetrievedAt(provenance.retrievedAt)}</time>
      </div>
    )}
    </>
  );
}

/**
 * One public-record parcel offered back when an address resolves to several.
 * These fields are the Assessor's own, published against that PIN; the card
 * says which parcels exist, never which one is the reader's.
 */
type HeroAddressCandidate = {
  pin: string;
  address: string;
  city: string;
  zipCode: string;
  unit: string | null;
};

function isHeroAddressCandidate(value: unknown): value is HeroAddressCandidate {
  if (!value || typeof value !== "object") return false;
  const c = value as Record<string, unknown>;
  return (
    typeof c.pin === "string" && c.pin.trim() !== "" &&
    typeof c.address === "string" &&
    typeof c.city === "string" &&
    typeof c.zipCode === "string" &&
    (c.unit === null || typeof c.unit === "string")
  );
}

function HeroCheckCard({
  result,
  error,
  onResult,
  onError,
  onAttempt,
  neutralReport = false,
}: {
  result: Result | null;
  error: string;
  onResult: (r: Result | null) => void;
  onError: (message: string) => void;
  onAttempt?: () => void;
  neutralReport?: boolean;
}) {
  const [pin, setPin] = useState("");
  const [mode, setMode] = useState<"address" | "pin">("address");
  const [address, setAddress] = useState("");
  const { loading, begin, cancel, isPending } = useCheckRequest();
  // The selection step, raised by the route rather than resolved by it when an
  // address stands for more than one parcel. Empty on every other path.
  const [candidates, setCandidates] = useState<HeroAddressCandidate[]>([]);
  const [candidateTotal, setCandidateTotal] = useState(0);

  const requestSeq = useRef(0);
  const invalidatePending = useCallback(() => {
    requestSeq.current += 1;
    cancel();
    setCandidates([]);
    setCandidateTotal(0);
    onError("");
    window.dispatchEvent(new CustomEvent("ot:free-check-intent", { detail: { surface: "hero" } }));
  }, [onError, cancel]);

  useEffect(() => {
    const invalidate = (event: Event) => {
      if ((event as CustomEvent).detail?.surface === "hero") return;
      requestSeq.current += 1;
      cancel();
      setCandidates([]);
      setCandidateTotal(0);
    };
    window.addEventListener("ot:free-check-intent", invalidate);
    window.addEventListener(FREE_CHECK_RESULT_EVENT, invalidate);
    return () => {
      requestSeq.current += 1;
      window.removeEventListener("ot:free-check-intent", invalidate);
      window.removeEventListener(FREE_CHECK_RESULT_EVENT, invalidate);
    };
  }, [cancel]);

  const handlePinChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    invalidatePending();
    setPin(formatPinDisplay(e.target.value));
  }, [invalidatePending]);

  const runCheck = useCallback(
    async (selectedPin?: string, selectedAddress?: string) => {
      const request = begin();
      if (!request) return;
      const seq = ++requestSeq.current;
      window.dispatchEvent(new CustomEvent("ot:free-check-intent", { detail: { surface: "hero", attempted: true } }));
      onAttempt?.();

      onError("");
      if (!selectedPin) {
        setCandidates([]);
        setCandidateTotal(0);
      }
      try {
        const submittedInput = mode === "pin" ? pin : address;
        // Only the active mode's input is sent. The route tries a valid PIN
        // before the address, so a PIN left over from PIN mode would silently
        // answer for a different property than the address on screen. The
        // parcel selection step is address-only, so selectedPin is too.
        const lookup =
          mode === "pin"
            ? { mode, pin }
            : { mode, address, ...(selectedPin ? { selectedPin, selectedAddress } : {}) };
        const res = await fetch("/api/free-check", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...freeCheckMeasurementRequestFields(), ...lookup }),
          signal: request.signal,
        });
        const data = await res.json().catch(() => null);
        if (seq !== requestSeq.current || !request.isCurrent()) return;

        if (res.ok === false) {
          onResult(null);
          // A building with several parcels is a question, not a failure. The
          // route refuses to answer it and hands back the public-record
          // fragments; picking one is the reader's call and only theirs.
          if (res.status === 409 && data?.code === "ADDRESS_AMBIGUOUS") {
            const offered = Array.isArray(data.candidates)
              ? data.candidates.filter(isHeroAddressCandidate)
              : [];
            if (offered.length > 0) {
              setCandidates(offered);
              setCandidateTotal(
                typeof data.candidateCount === "number" ? data.candidateCount : offered.length,
              );
              onError("");
              return;
            }
          }
          setCandidates([]);
          setCandidateTotal(0);
          // A 503 is our records provider, not their address. The fallback
          // sentence below told every failing lookup to go find a PIN, which
          // for a provider outage is a statement about the reader's property
          // that nothing established.
          onError(
            data?.error ??
              (res.status === 503
                ? "We couldn't reach the Cook County records service. Please try again shortly — this is on our side."
                : "We couldn't find a Cook County property for that input. Try your 14-digit PIN instead."),
          );
          return;
        }
        const isPreview = isPreviewFreeCheckResponse(data) || isPreviewFreeCheckResponse(data?.result);
        // A response for a different parcel than the PIN submitted or the
        // candidate selected is refused before it can render, count as a
        // completion, or replace anything. Address-only lookups expect no PIN.
        // The exact object that will be published. Identity is checked on it,
        // never on a sibling the helper might otherwise have unwrapped.
        const payload = data?.result ?? data;
        if (!isPreview && !responseSubjectPinMatches(payload, mode === "pin" ? pin : selectedPin ?? null)) {
          onResult(null);
          onError(SUBJECT_PIN_MISMATCH_TEXT);
          return;
        }
        setCandidates([]);
        setCandidateTotal(0);
        const normalized = normalizeCheckResult(payload, isPreview, submittedInput);
        onResult(normalized);
        // Qualification is read off the route's evaluated outcome, which
        // `normalizeCheckResult` has already refused to accept unless the shared
        // matrix recognizes it. It used to be inferred here from a positive
        // `overpayPerYear` — a figure the route now computes on no path and
        // sends as null, so the inference had quietly stopped firing at all.
        analytics.freeCheckCompleted({
          surface: "home_hero",
          outcome: normalized.outcome,
          windowStatus: normalized.windowStatus,
          preview: normalized.preview === true,
          measurement: data?.measurement,
        });
      } catch {
        if (seq !== requestSeq.current || !request.isCurrent()) return;

        onResult(null);
        onError("We couldn't complete the lookup. Please try again, or enter your 14-digit PIN.");
      } finally { request.finish(); }
    },
    [address, pin, mode, onResult, onError, onAttempt, begin],
  );

  const handleSubmit = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      if (isPending()) return;
      // One start per submission. Selecting a parcel from the ambiguity list
      // calls `runCheck` directly and is not counted again.
      analytics.freeCheckStarted({ surface: "home_hero", inputMode: mode });
      await runCheck();
    },
    [runCheck, mode, isPending],
  );

  if (result) {
    return (
      <HeroCheckResult
        result={result}
        neutralReport={neutralReport}
        onReset={() => {
          invalidatePending();
          setPin("");
          onError("");
          onResult(null);
        }}
      />
    );
  }

  return (
    <form className="ot-check-card" onSubmit={handleSubmit}>
      {loading && <CheckWaiting onCancel={invalidatePending} />}
      <div className="ot-check-head">
        <div className="ot-check-eyebrow">Free Check · No signup</div>
        <div className="ot-check-title">Start your free check</div>
      </div>

      {mode === "pin" ? (
        <label className="ot-field">
          <span className="ot-field-label">Cook County PIN</span>
          <input
            type="text"
            inputMode="numeric"
            placeholder="16-01-216-001-0000"
            value={pin}
            onChange={handlePinChange}
            maxLength={18}
            className="ot-input ot-input-mono"
            aria-describedby="pin-hint"
          />
          <span id="pin-hint" className="ot-field-hint">
            14 digits · dashes added as you type · find yours at{" "}
            <a
              href="https://www.cookcountyassessoril.gov/address-search"
              target="_blank"
              rel="noopener noreferrer"
            >
              cookcountyassessoril.gov
            </a>
          </span>
        </label>
      ) : (
        <label className="ot-field">
          <span className="ot-field-label">Street address</span>
          <input
            type="text"
            placeholder="123 S Sample Ave, La Grange IL"
            value={address}
            onChange={(e) => {
              invalidatePending();
              setAddress(e.target.value);
            }}
            className="ot-input"
          />
          {/* "automatically" is now conditional, and says so. Where a building
              has one parcel it still is; where it has several the card asks. */}
          <span className="ot-field-hint">
            We&apos;ll find your PIN from the county record, or ask you to pick if the
            address covers more than one parcel
          </span>
        </label>
      )}

      {candidates.length > 0 && (
        <div className="ot-check-candidates" role="group" aria-labelledby="hero-address-selection">
          <div id="hero-address-selection" className="ot-field-label">
            More than one Cook County property matches that address
          </div>
          <div className="ot-field-hint">
            {candidateTotal > candidates.length
              ? `Showing ${candidates.length} of ${candidateTotal} parcels as published by the Cook County Assessor. Pick yours, or switch to PIN entry.`
              : `These parcels are published by the Cook County Assessor at that address. Pick yours, or switch to PIN entry.`}
          </div>
          <ul className="ot-check-candidate-list">
            {candidates.map((candidate) => (
              <li key={candidate.pin}>
                <button
                  type="button"
                  disabled={loading}
                  className="ot-check-candidate"
                  onClick={() => runCheck(candidate.pin.replace(/\D/g, ""), candidate.address)}
                >
                  <span className="ot-check-candidate-addr">
                    {[candidate.address, candidate.unit ? `Unit ${candidate.unit}` : null]
                      .filter(Boolean)
                      .join(" · ") || "Address not on file"}
                  </span>
                  <span className="ot-check-candidate-meta">
                    {[candidate.city, candidate.zipCode].filter(Boolean).join(" ")}
                    {candidate.city || candidate.zipCode ? " · " : ""}PIN {candidate.pin}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {error && (
        <div className="ot-result-altline" role="alert">
          {error}
        </div>
      )}

      <div className="ot-trust-bar" aria-live="polite">
        <span>Real Cook County public-record lookup</span>
        <span className="ot-trust-sep" aria-hidden="true">
          ·
        </span>
        <span>No signup · no credit card</span>
      </div>

      <button
        type="submit"
        className="ot-cta ot-cta-block ot-cta-tall"
        disabled={loading}
      >
        {loading ? (
          <>
            <span className="ot-spin" /> Pulling your records…
          </>
        ) : (
          <>
            Check my assessment <span className="ot-cta-arrow">→</span>
          </>
        )}
      </button>

      <div className="ot-cta-sub">
        No signup. No credit card. No upsell if the record stays inconclusive.
      </div>

      <button
        type="button"
        className="ot-pin-link"
        onClick={() => {
          // A parcel list belongs to the address that raised it; it must not
          // survive into PIN mode or back into an address that may have changed.
          invalidatePending();
          setMode(mode === "pin" ? "address" : "pin");
        }}
      >
        {mode === "pin"
          ? "← Look up by address instead"
          : "I have my PIN instead →"}
      </button>
    </form>
  );
}

function HeroCheckResult({
  result,
  onReset,
  neutralReport = false,
}: {
  result: Result;
  onReset: () => void;
  neutralReport?: boolean;
}) {
  // Every figure is conditional on actually having it. `showFigures` is the
  // route's call, not this component's — the surface renders the decision, it
  // does not re-make it.
  const showFigures = result.outcome?.showFigures ?? false;
  // The assessed-value comparison rides its own gate, because the assessment
  // level it used to share one with needs a market value the county often does
  // not publish — and a blank market-value column withheld assessed values that
  // were on file, validated, and the entire point of the check.
  const showRecordComparison = result.outcome?.showRecordComparison ?? false;
  const hasGap = showRecordComparison && !result.comparisonBrief && result.yourAssessed !== null && result.compsAvg !== null;
  const gap = hasGap ? result.yourAssessed! - result.compsAvg! : null;
  const gapPct =
    gap !== null && result.compsAvg! > 0 ? ((gap / result.compsAvg!) * 100).toFixed(1) : null;
  const gapDisplay = gap === null ? null : `${gap >= 0 ? "+" : ""}${fmtUSD(gap)}`;

  // The only gate on the offer. It is the route's `allowCheckout`, which already
  // requires a supportive outcome, a window the canonical state verified open
  // for an official property record, and a signed eligibility policy. This used
  // to be `overpayPerYear > 0 && windowStatus === "open"`, both of which the
  // client derived for itself from values it had defaulted.
  const canOffer = !result.preview && result.outcome?.allowCheckout === true && result.windowCheckoutAllowed === true;

  return (
    <div className="ot-check-card ot-check-result">
      <div className="ot-result-head">
        <div className="ot-result-eyebrow">
          {result.preview ? "Sample data — not your submitted address" : "Your free check"} · {result.address}
        </div>
        <button type="button" onClick={onReset} className="ot-result-reset">
          Check another →
        </button>
      </div>
      {result.preview && (
        <div className="ot-result-altline" role="note">
          Preview sample — this is not a Cook County lookup{result.submittedInput ? ` for ${result.submittedInput}` : ""}.
          Live public-record results run only on the production domain.
        </div>
      )}
      {/* CC-02 sits above the outcome on every state, not beneath the figures
          where it read as a footnote to a number. */}
      <p className="ot-result-altline" role="note">{CC_02}</p>

      {result.recordsFirst ? (
        <RecordsFirstSection view={result.recordsFirst} variant="home" />
      ) : (
      <div className={`ot-result-savings${result.preview ? " ot-result-savings--sample" : ""}`}>
        {/* The headline is CC-03…CC-06, byte-exact, chosen by the route. */}
        <div className="ot-result-savings-label">
          {result.outcome?.headline ?? (result.disclosureTrusted ? "We could not complete this check." : CC_05)}
        </div>

      </div>
      )}
      {!result.recordsFirst && result.outcome?.reason === "no_comparables" && (
        <p role="note">Check the property class and building details on your assessment notice against the Assessor’s record.</p>
      )}
      {result.outcome?.reason === "property_class_unsupported" && (
        <p role="note">This check does not cover the property class on file. Confirm the class on your assessment notice before using the county’s appeal resources.</p>
      )}
      {!result.recordsFirst && result.comparisonBrief && result.outcome?.code === "insufficient_evidence" && (
        <div className="ot-result-altline" role="note" data-testid="free-comparison-no-conclusion">
          {FREE_COMPARISON_NO_CONCLUSION_TEXT}
        </div>
      )}
      {!result.recordsFirst && result.comparisonBrief && result.outcome?.reason === "no_comparable_level" && (
        <p role="note">Compare your assessed value per square foot with the median below, then check the building area against your notice. A difference alone does not establish overassessment or tax savings.</p>
      )}
      {result.preview && <div className="ot-result-sample-strip">SAMPLE DATA</div>}
      {!result.recordsFirst && result.comparisonUnavailable && (
        <div className="ot-result-altline" role="note" data-testid="free-comparison-unavailable">
          {result.comparisonShortfallProven === true && 'Fewer than 3 properties met the comparison rules. '}
          {FREE_COMPARISON_UNAVAILABLE_TEXT}
        </div>
      )}
      {showRecordComparison && !result.comparisonUnavailable && (
        <div className={`ot-result-table${result.preview ? " ot-result-table--sample" : ""}`}>
          {!result.comparisonBrief && result.yourAssessed !== null && (
            <div className="ot-result-row">
              <span className="ot-result-row-key">Your assessed value</span>
              <span className="ot-result-row-val">{fmtUSD(result.yourAssessed)}</span>
            </div>
          )}
          {/* The free comparison's figures, in the same words as /check. */}
          {!result.recordsFirst && result.comparisonBrief && (
            <div data-testid="free-comparison-brief">
              <div className="ot-result-row">
                <span className="ot-result-row-key">{result.comparisonBrief.subjectTotal}</span>
              </div>
              <div className="ot-result-row">
                <span className="ot-result-row-key">{result.comparisonBrief.subject}</span>
              </div>
              <div className="ot-result-row ot-result-row-emph">
                <span className="ot-result-row-key">{result.comparisonBrief.median}</span>
              </div>
              <div className="ot-result-row">
                <span className="ot-result-row-key">{result.comparisonBrief.difference}</span>
              </div>
              <div className="ot-result-altline" role="note">{result.comparisonBrief.adequacy}</div>
              <div className="ot-result-altline" role="note">{result.comparisonBrief.adequacyGloss}</div>
              {result.comparisonProvenance && (
                <div className="ot-result-altline" role="note">{result.comparisonProvenance}</div>
              )}
              {result.comparablePins.length > 0 && (
                <div className="ot-result-altline" role="note">
                  Comparable PINs: {result.comparablePins.join(", ")}
                </div>
              )}
            </div>
          )}
          {result.recordsFirst && result.comparablePins.length > 0 && (
            <div className="ot-result-altline" role="note">
              Comparable PINs: {result.comparablePins.join(", ")}
            </div>
          )}
          {!result.comparisonBrief && result.compsAvg !== null && (
            <div className="ot-result-row">
              <span className="ot-result-row-key">
                Avg of {result.comps} comparable{result.comps !== 1 ? "s" : ""} on record
              </span>
              <span className="ot-result-row-val">{fmtUSD(result.compsAvg)}</span>
            </div>
          )}
          {gapDisplay !== null && (
            <div className="ot-result-row ot-result-row-emph">
              <span className="ot-result-row-key">Assessment gap</span>
              <span className="ot-result-row-val">
                {gapDisplay}
                {gapPct !== null && <> <span className="ot-result-pct">({gapPct}%)</span></>}
              </span>
            </div>
          )}
          {showFigures && result.assessmentLevel !== null && (
            <div className="ot-result-row">
              <span className="ot-result-row-key">Assessment level</span>
              <span className="ot-result-row-val">{result.assessmentLevel.toFixed(1)}%</span>
            </div>
          )}
          {result.compsLabel && (
            <div className="ot-result-altline" role="note">{result.compsLabel}</div>
          )}
        </div>
      )}

      <TownshipDeadline
        township={result.township}
        daysRemaining={result.windowDaysRemaining}
        closeDate={result.windowCloses}
        openDate={result.windowOpens}
        status={result.windowStatus}
        provenance={result.windowProvenance}
      />

      {!result.preview && result.source === 'Cook County Open Data' && (result.comparisonBrief || result.comparisonUnavailable) && (
        <KeepCheck brief={result.comparisonBrief} shortfall={result.comparisonShortfallProven === true} provenance={result.comparisonProvenance} pins={result.comparablePins} />
      )}
      {/* Both signup positions share one key, so an offer that expires while
          someone is typing keeps their input. A new check gets a new key. */}
      {!result.preview && !canOffer && <FollowupSignup key={`followup-${result.checkId}`} result={result} />}
      {canOffer ? (
        <>
          {/* One option, because one is offered. The Done-For-You and
              Contingency CTAs are removed rather than disabled: a held product
              presented as a choice is still an offer. BL-F3 requires CC-10
              wherever $69 appears, so it renders directly beneath the price. */}
          <div className="ot-result-tier-actions" aria-label="Filing options">
            <a href="/checkout?plan=diy" className="ot-cta ot-cta-block ot-result-tier-cta">{neutralReport ? NEUTRAL_REPORT_NAME : "DIY Appeal Packet"} {NEUTRAL_REPORT_PRICE}</a>
          </div>
          <div className="ot-result-altline">{neutralReport ? NEUTRAL_REPORT_LIMITS : CC_10}</div>
          <div className="ot-result-altline">You can file on your own with the county at no cost. <a href="https://www.cookcountyassessoril.gov/assessment-calendar-and-deadlines" target="_blank" rel="noopener noreferrer">Confirm your own filing deadline with the county</a>.</div>
        </>
      ) : (
        <div className="ot-result-altline" role="status">
          {/* One closed branch, not two. The old pair split on "is there an
              opportunity" and then on "is the window open", so a reader whose
              check established nothing was still told a filing package was "not
              recommended" — a conclusion about their property drawn from the
              absence of one. This says what is true in every closed case. */}
          We are not offering a filing package from this check.{" "}
          <a href="https://www.cookcountyassessoril.gov/assessment-calendar-and-deadlines" target="_blank" rel="noopener noreferrer">
            Confirm your own filing deadline with the county
          </a>{" "}
          — your right to appeal is not affected by anything on this page, and you can file on your
          own with the county at no cost.
        </div>
      )}
      {!result.preview && canOffer && (
        <FollowupSignup key={`followup-${result.checkId}`} result={result} />
      )}
    </div>
  );
}

function FollowupSignup({ result }: { result: Result }) {
  const [email, setEmail] = useState("");

  const [emailConsent, setEmailConsent] = useState(false);

  const [status, setStatus] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [message, setMessage] = useState("");

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!emailConsent || !email.trim() || status !== "idle" && status !== "error") return;
    setStatus("saving");
    setMessage("");
    const response = await fetch("/api/followups/enroll", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email,
        emailConsent,
        smsConsent: false,
        township: result.township,

      }),
    }).catch(() => null);
    const data = await response?.json().catch(() => null);
    if (!response?.ok || data?.ok !== true || data?.status !== "received") {
      setStatus("error");
      setMessage("We could not confirm your preference. Check the county calendar for dates.");
      return;
    }
    setStatus("saved");
    setMessage("Request received. Any existing opt-out remains in place. No deadline reminder is scheduled.");
  }

  if (status === "saved") {
    return <div className="ot-result-altline" role="status">{message}</div>;
  }

  return (
    <form onSubmit={submit} className="ot-result-followup" aria-label="Free check follow-up reminders">
      <strong>Want updates{result.township ? ` for ${result.township}` : " about your check"}?</strong>
      <p>Automated emails are paused. Save your preference for future updates. No deadline reminder is scheduled. <a href="https://www.cookcountyassessoril.gov/assessment-calendar-and-deadlines" target="_blank" rel="noopener noreferrer">Check the county calendar now</a>.</p>
      <label className="ot-field">
        <span className="ot-field-label">Email</span>
        <input className="ot-input" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" />
      </label>
      <label className="ot-followup-consent">
        <input type="checkbox" checked={emailConsent} onChange={(e) => setEmailConsent(e.target.checked)} />
        <span>Email me a short follow-up sequence about this check when available. Consent is optional and not required to use the free check.</span>
      </label>
      {message && <div className="ot-result-altline" role="alert">{message}</div>}
      <button className="ot-cta ot-cta-block" type="submit" disabled={!email.trim() || !emailConsent || status === "saving"}>
        {status === "saving" ? "Saving…" : "Save my preference"}
      </button>
    </form>
  );
}

/* ── Assessment-level histogram (locked default per brief) ──────────────────── */
const HISTOGRAM_BUCKETS = [
  { x: 6.0, h: 4 }, { x: 6.5, h: 7 }, { x: 7.0, h: 12 }, { x: 7.5, h: 18 },
  { x: 8.0, h: 26 }, { x: 8.5, h: 34 }, { x: 9.0, h: 42 }, { x: 9.5, h: 47 },
  { x: 10.0, h: 50 }, { x: 10.5, h: 46 }, { x: 11.0, h: 40 }, { x: 11.5, h: 33 },
  { x: 12.0, h: 26 }, { x: 12.5, h: 21 }, { x: 13.0, h: 15 }, { x: 13.5, h: 10 },
  { x: 14.0, h: 6 },
];

function HeatmapHistogram() {
  const w = 480;
  const h = 240;
  const padL = 36, padR = 18, padT = 18, padB = 38;
  const innerW = w - padL - padR;
  const innerH = h - padT - padB;
  const maxH = Math.max(...HISTOGRAM_BUCKETS.map((b) => b.h));
  const barW = innerW / HISTOGRAM_BUCKETS.length - 2;
  const targetX = padL + (innerW * (10.0 - 6.0)) / (14.0 - 6.0);

  return (
    <svg
      className="ot-heatmap-svg"
      viewBox={`0 0 ${w} ${h}`}
      preserveAspectRatio="xMidYMid meet"
      aria-hidden="true"
    >
      <rect
        x={targetX}
        y={padT}
        width={padL + innerW - targetX}
        height={innerH}
        className="ot-hist-overzone"
      />
      {HISTOGRAM_BUCKETS.map((b, i) => {
        const bh = (b.h / maxH) * innerH;
        const x = padL + (innerW / HISTOGRAM_BUCKETS.length) * i + 1;
        const y = padT + innerH - bh;
        const over = b.x >= 10.0;
        return (
          <rect
            key={i}
            x={x}
            y={y}
            width={barW}
            height={bh}
            rx="1"
            className={over ? "ot-hist-bar ot-hist-bar-over" : "ot-hist-bar"}
          />
        );
      })}
      <line
        x1={targetX}
        y1={padT - 2}
        x2={targetX}
        y2={padT + innerH + 6}
        className="ot-hist-target-line"
      />
      <text
        x={targetX}
        y={padT - 6}
        textAnchor="middle"
        className="ot-hist-target-label"
      >
        10% target
      </text>
      <line
        x1={padL}
        y1={padT + innerH}
        x2={padL + innerW}
        y2={padT + innerH}
        className="ot-hist-axis"
      />
      {[6, 8, 10, 12, 14].map((tick) => {
        const x = padL + (innerW * (tick - 6)) / 8;
        return (
          <g key={tick}>
            <line
              x1={x}
              y1={padT + innerH}
              x2={x}
              y2={padT + innerH + 4}
              className="ot-hist-axis"
            />
            <text
              x={x}
              y={padT + innerH + 18}
              textAnchor="middle"
              className="ot-hist-axis-label"
            >
              {tick}%
            </text>
          </g>
        );
      })}
      <text
        x={padL + innerW / 2}
        y={h - 6}
        textAnchor="middle"
        className="ot-hist-axis-title"
      >
        Assessment level across Cook County properties
      </text>
    </svg>
  );
}

function HeatmapHero({ neutralReport = false }: { neutralReport?: boolean }) {
  return (
    <section className="ot-heatmap" aria-labelledby="ot-heatmap-h">
      <div className="ot-heatmap-inner">
        <div className="ot-heatmap-text">
          <div className="ot-heatmap-eyebrow">Cook County · 2024–2026 cycle</div>
          <h2 id="ot-heatmap-h" className="ot-h2 ot-heatmap-h">
            {neutralReport ? "See how Cook County's published assessment records line up." : "Cook County residential assessments are tested against a 10% level — and uniformity with comparable homes."}
          </h2>
          <p className="ot-heatmap-lede">
            {neutralReport ? "We organize the subject property's published facts and matching properties selected by stated filters. We show the source records and arithmetic without deciding what they mean for an appeal." : "For class 2 residential property, assessed value is generally targeted at 10% of market value. Appeals also depend on uniformity: whether comparable homes are assessed lower than yours."}
          </p>
        </div>
        <div className="ot-heatmap-vis ot-heatmap-vis-hist">
          <HeatmapHistogram />
        </div>
      </div>
      <div className="ot-heatmap-caption">
        Illustrative distribution based on public Cook County assessment records. Treat this as methodology context, not a claim about your property or a guaranteed appeal outcome.
      </div>
    </section>
  );
}

/* ── Sample Report mockup ───────────────────────────────────────────────── */
function SampleReportPreview() {
  const yourAV = 42500;
  const compsAV = 35100;
  const comps = [
    { label: "123 Sample Ave", val: 36400 },
    { label: "127 Sample Ave", val: 34800 },
    { label: "131 Sample Ave", val: 34100 },
  ];
  const assessmentLevel = 12.1;
  const targetRatio = 10.0;
  const max = Math.max(yourAV, compsAV) * 1.1;
  const trackMax = 14;
  const targetPct = (targetRatio / trackMax) * 100;
  const valuePct = (assessmentLevel / trackMax) * 100;

  return (
    <div className="ot-sample" aria-hidden="true">
      <div className="ot-sample-doc">
        <div className="ot-sample-stamp">
          <span className="ot-sample-stamp-line ot-sample-stamp-l1">Sample</span>
          <span className="ot-sample-stamp-line ot-sample-stamp-l2">Cicero Twp</span>
        </div>
        <div className="ot-sample-head">
          <div className="ot-sample-eyebrow">Your free check · sample</div>
          <div className="ot-sample-addr">1234 S Sample Ave, La Grange IL 60526</div>
          <div className="ot-sample-meta">Synthetic sample PIN · Cicero Township</div>
        </div>
        {/* The "$1,420/yr — ≈ $4,260 over the 3-year cycle" block that stood
            here is removed. It is the same pair of seed figures the route, the
            preview sample and the result component each stopped producing, and
            this was the last place on the homepage still rendering them as what
            a free check hands back. The route sends
            `potentialOverpaymentPerYear` and `potentialOverpayment3Year` as null
            on every path, so a sample showing them is a sample of nothing. The
            assessed-value bars below are what a real check does return.
            NOTE: the window line at the foot of this card still asserts an open
            Cicero window through a fixed 2026 date. That is a deadline claim and
            deadlines are outside this change; it is recorded in the handoff. */}
        <div className="ot-sample-bars">
          <div className="ot-sample-bar-row ot-sample-bar-row-you">
            <span className="ot-sample-bar-key">Your assessed value</span>
            <div className="ot-sample-bar-track">
              <div className="ot-sample-bar-fill ot-sample-bar-you" style={{ width: `${(yourAV / max) * 100}%` }} />
            </div>
            <span className="ot-sample-bar-val">$42,500</span>
          </div>
          {comps.map((c, i) => (
            <div className="ot-sample-bar-row" key={c.label}>
              <span className="ot-sample-bar-key">{c.label}</span>
              <div className="ot-sample-bar-track">
                <div className={`ot-sample-bar-fill ot-sample-bar-comp ot-sample-bar-comp-${i + 1}`} style={{ width: `${(c.val / max) * 100}%` }} />
              </div>
              <span className="ot-sample-bar-val">${c.val.toLocaleString()}</span>
            </div>
          ))}
        </div>
        <div className="ot-sample-assessment">
          <div className="ot-sample-assessment-head">
            <span className="ot-sample-assessment-label">Assessment level</span>
            <span className="ot-sample-assessment-badge">{assessmentLevel.toFixed(1)}%</span>
          </div>
          <div className="ot-sample-assessment-track">
            <div className="ot-sample-assessment-zone-ok" style={{ width: `${targetPct}%` }} />
            <div className="ot-sample-assessment-zone-over" style={{ left: `${targetPct}%`, width: `${100 - targetPct}%` }} />
            <div className="ot-sample-assessment-marker" style={{ left: `${valuePct}%` }} />
          </div>
          <div className="ot-sample-assessment-axis">
            <span className="ot-sample-assessment-target-line" style={{ left: `${targetPct}%` }} />
            <span className="ot-sample-assessment-target-label" style={{ left: `${targetPct}%` }}>
              Target 10.0%
            </span>
          </div>
          <div className="ot-sample-assessment-foot">
            <span className="ot-sample-flag">Sample comparison only — not a merits verdict</span>
          </div>
        </div>
        <div className="ot-sample-foot">
          <span className="ot-sample-foot-dot" /> Synthetic sample only — township status is shown only when verified from the county source.
        </div>
      </div>
    </div>
  );
}

function SampleReportSection({ neutralReport = false }: { neutralReport?: boolean }) {
  return (
    <section id="sample-report" className="ot-sample-section" aria-labelledby="ot-sample-h">
      <div className="ot-sample-section-inner">
        <div className="ot-sample-section-text">
          <div className="ot-sample-section-eyebrow">What you&apos;ll get</div>
          <h2 id="ot-sample-h" className="ot-h2">
            {neutralReport ? "Your official assessment records, matching properties, and where every number came from." : "A one-page report — your assessed value, your comps, and where every number came from."}
          </h2>
          <p className="ot-sample-section-lede">
            Your assessed value, up to three {neutralReport ? "matching" : "comparable"} properties from the Cook County
            record, and — where the county publishes a market value — your assessment
            level against its 10% residential target. Every number is sourced from public
            CCAO records you can verify yourself.
          </p>
          {/* Two claims left this list. The overpayment figure is not computed on
              any path and both fields are sent as null. "3 nearby comps" was a
              distance claim over a cohort-and-recency selection, and a promise of
              three where the route sends however many survive validation. */}
          <ul className="ot-sample-section-list">
            <li><strong>Up to 3 {neutralReport ? "matching" : "comparable"} properties</strong>, selected using published filters</li>
            <li><strong>Your assessed value beside their average</strong>, and the difference between them</li>
            <li><strong>Assessment level</strong> vs. Cook County&apos;s 10% residential target, where a market value is on file</li>
            <li><strong>Township appeal window</strong>, with the close date where the county has published one</li>
          </ul>
        </div>
        <div className="ot-sample-section-vis">
          <SampleReportPreview />
        </div>
      </div>
    </section>
  );
}

function SpecificityBar({ neutralReport = false }: { neutralReport?: boolean }) {
  return (
    <section className="ot-specbar">
      <div className="ot-specbar-inner">
        <div className="ot-spec">
          <div className="ot-spec-key">Data</div>
          <div className="ot-spec-val">
            Cook County Assessor public records
          </div>
        </div>
        <div className="ot-spec-divider" />
        <div className="ot-spec">
          <div className="ot-spec-key">Method</div>
          <div className="ot-spec-val">
            {neutralReport ? "Published matching filters, visible arithmetic, and source receipts" : "We compare residential assessment level and comp uniformity, not black-box averages"}
          </div>
        </div>
        <div className="ot-spec-divider" />
        <div className="ot-spec">
          <div className="ot-spec-key">Scope</div>
          <div className="ot-spec-val">
            All 38 Cook County townships · schedule links are public-record backed
          </div>
        </div>
      </div>
    </section>
  );
}

function MethodologyCard({ neutralReport = false }: { neutralReport?: boolean }) {
  const steps = neutralReport ? [
    { num: "01", h: "Retrieve official records", p: "We retrieve the subject property's current Cook County assessment facts and record when and where each source was read." },
    { num: "02", h: "Apply published matching filters", p: "We select properties using stated location, class, size, age, and recency filters. We call them matching properties, not appraisal or legal comparables." },
    { num: "03", h: "Show the arithmetic", p: "The report displays the retrieved values and calculations so you can trace them. Ambiguous or missing county fields stay labeled as such." },
    { num: "04", h: "Check completeness", p: "A time-capped human review checks source consistency and report completeness. It does not decide eligibility, predict savings or outcomes, or recommend whether to appeal." },
  ] : [
    { num: "01", h: "Pull your record", p: "Your PIN returns your assessed value, market value, square footage, year built, and property class — straight from CCAO records." },
    { num: "02", h: "Select comparable properties", p: "We search your CCAO neighborhood code for properties of similar size, age, and class, taking the most recent qualifying records first and widening to the township when that cohort is thin. Selection is by cohort and recency — we do not rank comparables by distance." },
    { num: "03", h: "Check level and uniformity", p: "For class 2 residential property, Cook County targets an assessed value near 10% of market value. Where the county publishes a market value for your property and for a comparable, we show both assessment levels; where it does not, we show the assessed values and say the level is unavailable." },
    // Step 04 used to read "Estimate the overpayment — Gap × your township's
    // effective tax rate × the 3-year triennial window. The arithmetic is shown
    // on your result page." No such arithmetic is performed and no such figure
    // is returned; the multiplication was removed and this description of it was
    // not. What the check actually ends with is a stated outcome and a window.
    { num: "04", h: "Report what the record shows", p: "You get the assessed-value comparison, the township's filing window where the county's calendar has been verified, and a plain statement of what this check did and did not establish. No savings projection — we do not forecast a tax bill that has not been issued." },
  ];
  return (
    <section id="method" className="ot-method">
      <div className="ot-method-inner">
        <div className="ot-method-eyebrow">How the free check works</div>
        <h2 className="ot-h2">Plain math on public records — not a black box.</h2>
        <p className="ot-method-lede">
          {neutralReport ? "We disclose the official records, matching method, arithmetic, and source trail. The report presents facts rather than an eligibility or merits conclusion." : "Cook County publishes every assessment, every comparable, and every appeal outcome. We use that data — the same data the Board of Review uses — to tell you whether your number is out of line."}
        </p>
        <ol className="ot-method-steps">
          {steps.map((s) => (
            <li key={s.num}>
              <div className="ot-method-num">{s.num}</div>
              <div className="ot-method-body">
                <h3>{s.h}</h3>
                <p>{s.p}</p>
              </div>
            </li>
          ))}
        </ol>
        <div className="ot-method-foot">
          <div className="ot-method-disclosure">
            {neutralReport ? NEUTRAL_REPORT_LIMITS : <>We don&apos;t publish countywide savings averages or success-rate
            claims until we have verified, named Cook County outcomes. Our first
            customer wins are being filed in the 2026 cycle — we&apos;ll show
            them here, by name and township, when the Board of Review rules.</>}
          </div>
        </div>
      </div>
    </section>
  );
}

/**
 * Verified outcomes placeholder — Pass 2.
 *
 * The Pass 1 testimonials were invented (Maria R. / David T. / Anita K.
 * with fabricated savings numbers). Per the launch-blockers brief, all
 * unverified claims and made-up names are removed. The methodology
 * disclaimer below the steps already states "we don't publish countywide
 * savings averages or success-rate claims until we have verified, named
 * Cook County outcomes" — this section now matches that promise.
 */
function Testimonials({ neutralReport = false }: { neutralReport?: boolean }) {
  return (
    <section className="ot-testimonials ot-ledger">
      <div className="ot-ledger-grain" aria-hidden="true" />
      <div className="ot-testimonials-inner">
        <div className="ot-testimonials-eyebrow">Outcomes</div>
        <div className="ot-testimonials-compact">
          <div>
            <h2 className="ot-h2">{neutralReport ? "Review the report's sources and method before you buy." : "Verified Cook County outcomes will publish after 2026 Board decisions."}</h2>
            <p className="ot-testimonials-note">
              {neutralReport ? "The paid product contains only a neutral records compilation: official assessment facts, matching properties selected by published filters, visible arithmetic, and source details." : <>We don&apos;t publish testimonials or savings averages we haven&apos;t
              verified. Until the first 2026 decisions come back, review the
              actual deliverable instead: a Cook County-ready appeal packet with
              comps, assessment-level analysis, filing instructions, and deadline tracking.</>}
            </p>
          </div>
          <div className="ot-testimonials-actions">
            <a href={neutralReport ? "/#method" : "/appeal-packet"} className="ot-cta ot-cta-sm">
              {neutralReport ? "See the report method" : "See what the packet includes"} <span className="ot-cta-arrow">→</span>
            </a>
            <a href="/#sample-report" className="ot-link-muted">
              View sample report
            </a>
          </div>
        </div>
      </div>
    </section>
  );
}

/**
 * One plan, because one is offered.
 *
 * The Done-For-You and Contingency cards are removed, not disabled. Beyond
 * pricing held products they carried the lexicon's most severe claims:
 * "We prepare and submit the appeal" and "we file for you" (BL-A1), "you just
 * sign the authorization" (BL-A3), "Tracked through BoR decision" (BL-A2 —
 * Board Rule 1 bars us from practising there at any price), and "only if
 * granted" (BL-A5).
 *
 * The surviving card is also corrected: "keep 100% of your savings" is BL-B4,
 * and the packet's comparables are prepared for the Assessor stage, which is
 * the stage OverTaxed IL operates at — labelling them "Formatted for Board of
 * Review" described the one stage we cannot serve.
 */
const PRICING_PLANS = [
  {
    id: "diy", name: "DIY Appeal Packet", price: "$69",
    priceNote: "one-time",
    summary: "Everything you need to file the appeal yourself in your township.",
    tag: null,
    href: "/checkout",
    cta: "Get the DIY Packet",
    features: [
      { label: "Pre-written appeal argument", ok: true, detail: "Tailored to assessment level + comp uniformity" },
      { label: "Up to 3 comparable properties", ok: true, detail: "Prepared for an Assessor-stage appeal" },
      { label: "Step-by-step filing instructions", ok: true, detail: "Specific to your township" },
      { label: "Deadline reminders", ok: true, detail: "For a future eligible window" },
      { label: "You file it yourself", ok: true, detail: "We prepare it; you review, sign, and file" },
    ],
  },
];

function PricingCompare({ neutralReport = false }: { neutralReport?: boolean }) {
  const plans = neutralReport ? [{
    id: "diy", name: NEUTRAL_REPORT_NAME, price: NEUTRAL_REPORT_PRICE, priceNote: "one-time",
    summary: NEUTRAL_REPORT_SUMMARY, tag: null, href: "/checkout", cta: "Get my records report",
    features: [
      { label: "Official assessment records", ok: true, detail: "Source facts and retrieval details" },
      { label: "Matching properties", ok: true, detail: "Selected by the report's published filters" },
      { label: "Visible calculations", ok: true, detail: "Neutral arithmetic, without an eligibility conclusion" },
      { label: "Human quality check", ok: true, detail: NEUTRAL_REPORT_QA },
      { label: "Expected turnaround", ok: true, detail: NEUTRAL_REPORT_TURNAROUND },
      { label: "Complete-report refund", ok: true, detail: NEUTRAL_REPORT_REFUND },
    ],
  }] : PRICING_PLANS;
  return (
    <section id="pricing" className="ot-pcompare">
      <div className="ot-pcompare-inner">
        <div className="ot-pcompare-head">
          <div className="ot-eyebrow">{neutralReport ? "One neutral records report" : "One way to file"}</div>
          {/* "Same outcome" claimed the county decides identically whichever
              tier you buy — an outcome claim about a decision that is not
              ours. With one plan there is nothing left to compare anyway. */}
          <h2 className="ot-h2">{neutralReport ? NEUTRAL_REPORT_NAME : "The DIY Appeal Packet."}</h2>
          <p className="ot-pcompare-sub">{neutralReport ? NEUTRAL_REPORT_LIMITS : CC_10}</p>
        </div>
        <div className="ot-pcompare-grid">
          {plans.map((plan) => (
            <div key={plan.id} className={`ot-pcompare-card ot-pcompare-card--${plan.id}`}>
              {plan.tag && <div className="ot-pcompare-tag">{plan.tag}</div>}
              <div className="ot-pcompare-name">{plan.name}</div>
              <div className="ot-pcompare-price">
                <span className="ot-pcompare-price-amount">{plan.price}</span>
                <span className="ot-pcompare-price-note">{plan.priceNote}</span>
              </div>
              <p className="ot-pcompare-summary">{plan.summary}</p>
              <ul className="ot-pcompare-feats">
                {plan.features.map((f, i) => (
                  <li key={i} className={f.ok ? "is-ok" : "is-no"}>
                    <span className="ot-pcompare-feat-mark" aria-hidden="true">{f.ok ? "✓" : "—"}</span>
                    <span className="ot-pcompare-feat-text">
                      <span className="ot-pcompare-feat-label">{f.label}</span>
                      <span className="ot-pcompare-feat-detail">{f.detail}</span>
                    </span>
                  </li>
                ))}
              </ul>
              <a href={plan.href} className={`ot-cta ot-cta-block${plan.id === "diy" ? "" : " ot-cta-ghost"}`}>
                {plan.cta}
                <span className="ot-cta-arrow">→</span>
              </a>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

const LEGACY_FAQ_ITEMS = [
  {
    id: "deadline",
    // The cycle-year schedule ("2026 triennial covers the South and West
    // Suburbs first ... 2027 and 2028") was a hard-coded window status with no
    // source and no retrieval timestamp, restated on the busiest page on the
    // site and never refreshed. The answer now points at the one surface that
    // carries provenance instead of holding a second, drifting copy.
    q: "When is the deadline to file an appeal?",
    a: "Each Cook County township has its own appeal window, and the county opens them on a rolling schedule. Enter your address and we show your township's status as published by the county, with the source and the time we retrieved it. Confirm your filing deadline with the county before you file.",
    expanded: true,
  },
  {
    id: "after-check",
    q: "What happens after I submit my free check?",
    // "estimated annual and 3-year overpayment" put a dollar figure on a
    // decision the county has not made (BL-B3). The report describes the
    // comparison it actually performed.
    a: "You'll see your full report on the next screen — assessed value against comparable properties, the assessment-level gap, and your township's appeal window status as published by the county. No signup, no credit card. If the evidence appears to support closer review and your window is open, you can order the $69 DIY Appeal Packet. If it does not, we'll tell you that too.",
    expanded: true,
  },
  {
    id: "data",
    q: "Where does your data come from? How fresh is it?",
    a: "Cook County Assessor public records. Every deadline we show carries the source it came from and the time we retrieved it, and we publish no outcome claims.",
    expanded: true,
  },
  {
    id: "win-rate",
    q: "What if my appeal isn't successful?",
    // The refund rule is a Terms of Service term and an owner policy decision
    // (OD-5, unsigned), so it is not restated or reworded here. CC-12 replaces
    // only the outcome framing.
    a: `Cook County doesn't penalize you for filing — you keep the assessed value on file. The $69 packet is a flat fee for preparing your appeal materials and is paid regardless of what the county decides. ${CC_12}`,
    expanded: true,
  },
  // The "DIY Packet vs Done-For-You" entry is removed. It compared the packet
  // against a held product, and opened with "Most homeowners pick..." (BL-B2).
  {
    id: "law-firm",
    q: "Are you a law firm?",
    // "the format the Board of Review accepts" described our packet as built
    // for the one stage we cannot serve. Every Board of Review mention has to
    // co-render CC-11, and this is the answer where that belongs.
    a: `${CC_12} ${CC_01} ${CC_11}`,
    expanded: true,
  },
];

/**
 * HOA / condo association capture. Routes to /api/township-alert with the
 * "HOA Waitlist" sentinel — the same gated endpoint other capture forms
 * use, so it inherits the P0 preview-noop behavior automatically.
 */
function HoaSection() {
  const [email, setEmail] = useState("");
  const [pins, setPins] = useState("");
  const [association, setAssociation] = useState("");
  const [status, setStatus] = useState<"idle" | "loading" | "success" | "error">("idle");
  const [errorMsg, setErrorMsg] = useState("");

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!email) return;
    setStatus("loading");
    setErrorMsg("");
    try {
      const res = await fetch("/api/township-alert", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email,
          township: "HOA Waitlist",
          address: [association, pins ? `${pins} PINs` : null].filter(Boolean).join(" · "),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Something went wrong");
      setStatus("success");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Something went wrong");
      setStatus("error");
    }
  }

  return (
    <section id="hoa" className="ot-faq" aria-labelledby="ot-hoa-h">
      <div className="ot-faq-inner">
        <div className="ot-faq-eyebrow">HOA & condo associations</div>
        <h2 id="ot-hoa-h" className="ot-h2">
          Managing many PINs? Join the association waitlist.
        </h2>
        <p className="ot-method-lede">
          Bulk support for condo boards and HOA managers is not available today. Leave
          your email if you want to be told if it becomes available. In the meantime,
          boards can share our free <a href="/hoa">resident resource</a> so each
          owner can check their own property.
        </p>

        {status === "success" ? (
          <div className="ot-rrb ot-rrb-inline" style={{ marginTop: 16 }}>
            <span className="ot-rrb-shield" aria-hidden="true">○</span>
            <span className="ot-rrb-text">
              <strong>You&apos;re on the waitlist.</strong> We&apos;ll email you if bulk association support becomes available.
            </span>
          </div>
        ) : (
          <form onSubmit={handleSubmit} style={{ marginTop: 16, display: "grid", gap: 12, maxWidth: 540 }}>
            <label className="ot-field">
              <span className="ot-field-label">Association name</span>
              <input
                type="text"
                value={association}
                onChange={(e) => setAssociation(e.target.value)}
                placeholder="e.g. Lakeside Condominium Association"
                className="ot-input"
                maxLength={120}
              />
            </label>
            <label className="ot-field">
              <span className="ot-field-label">Approximate number of PINs</span>
              <input
                type="text"
                value={pins}
                onChange={(e) => setPins(e.target.value.replace(/\D/g, "").slice(0, 5))}
                placeholder="e.g. 48"
                className="ot-input"
                inputMode="numeric"
              />
            </label>
            <label className="ot-field">
              <span className="ot-field-label">Contact email</span>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="board@example.com"
                className="ot-input"
                autoComplete="email"
              />
            </label>
            <button
              type="submit"
              className="ot-cta ot-cta-block"
              disabled={status === "loading" || !email}
            >
              {status === "loading" ? "Saving…" : "Join the association waitlist"}
            </button>
            <p className="ot-method-disclosure">
              OverTaxed IL is not a law firm and does not provide legal advice or
              legal representation. We do not guarantee a reduction — county decisions are final.
            </p>
            {status === "error" && (
              <p style={{ color: "#b91c1c", fontSize: 13 }}>{errorMsg}</p>
            )}
          </form>
        )}
      </div>
    </section>
  );
}

function FaqSection({ neutralReport = false }: { neutralReport?: boolean }) {
  const items = neutralReport ? [
    { id: "report", q: "What does the $69 report include?", a: `${NEUTRAL_REPORT_SUMMARY} ${NEUTRAL_REPORT_QA}`, expanded: true },
    { id: "matching", q: "Are matching properties legal or appraisal comparables?", a: `No. “Matching properties” means records selected by the filters disclosed in the report. ${NEUTRAL_REPORT_LIMITS}`, expanded: true },
    { id: "refund", q: "When do I receive a refund?", a: NEUTRAL_REPORT_REFUND, expanded: true },
    { id: "timing", q: "When will I receive the report?", a: NEUTRAL_REPORT_TURNAROUND, expanded: true },
    { id: "data", q: "Where does the data come from?", a: "Official Cook County public records. The report identifies the source and retrieval details and labels missing or ambiguous fields rather than inferring an answer.", expanded: true },
  ] : LEGACY_FAQ_ITEMS;
  const [open, setOpen] = useState<Record<string, boolean>>(
    () => Object.fromEntries(items.map((it) => [it.id, !!it.expanded])),
  );
  return (
    <section id="faq" className="ot-faq">
      <div className="ot-faq-inner">
        <div className="ot-faq-eyebrow">Common questions</div>
        <h2 className="ot-h2">Frequently asked questions.</h2>
        <ul className="ot-faq-list">
          {items.map((it) => (
            <li key={it.id} className={`ot-faq-item${open[it.id] ? " is-open" : ""}`}>
              <button
                type="button"
                className="ot-faq-q"
                aria-expanded={!!open[it.id]}
                onClick={() => setOpen((m) => ({ ...m, [it.id]: !m[it.id] }))}
              >
                <span>{it.q}</span>
                <span className="ot-faq-q-icon" aria-hidden="true">
                  {open[it.id] ? "−" : "+"}
                </span>
              </button>
              {open[it.id] && <div className="ot-faq-a"><p>{it.a}</p></div>}
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

/**
 * Compact above-the-fold preview of the assessment-check report a user
 * receives after running the free check. The product output is visible
 * without scrolling, and the "Sample" badge is always rendered — there is
 * no live data path into this card.
 */
function HeroPreviewCard() {
  const Row = ({
    label,
    value,
    emph,
  }: {
    label: string;
    value: string;
    emph?: boolean;
  }) => (
    <div
      style={{
        display: "flex",
        justifyContent: "space-between",
        gap: 12,
        fontSize: 13,
        padding: "6px 0",
        borderTop: "1px dashed var(--border)",
      }}
    >
      <span style={{ color: "var(--muted-foreground)" }}>{label}</span>
      <span
        style={{
          fontWeight: emph ? 700 : 500,
          color: emph ? "oklch(0.42 0.12 150)" : "var(--foreground)",
        }}
      >
        {value}
      </span>
    </div>
  );

  return (
    <aside
      className="ot-hero-preview"
      aria-label="Sample of the assessment-check report you receive"
      style={{
        marginTop: 22,
        padding: 18,
        background: "var(--background)",
        border: "1px solid var(--border)",
        borderRadius: 14,
        boxShadow: "0 12px 30px -18px rgba(0,0,0,0.16)",
        maxWidth: 380,
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          marginBottom: 10,
        }}
      >
        <span
          style={{
            fontSize: 11,
            fontWeight: 700,
            textTransform: "uppercase",
            letterSpacing: 0.7,
            color: "var(--muted-foreground)",
          }}
        >
          What your check returns
        </span>
        <span
          style={{
            fontSize: 10,
            fontWeight: 700,
            textTransform: "uppercase",
            letterSpacing: 0.8,
            background:
              "color-mix(in oklab, var(--primary) 14%, var(--background))",
            color: "oklch(0.42 0.12 150)",
            border:
              "1px solid color-mix(in oklab, var(--primary) 30%, var(--border))",
            padding: "2px 8px",
            borderRadius: 999,
          }}
        >
          Sample
        </span>
      </div>

      <div
        style={{
          fontSize: 13,
          color: "var(--muted-foreground)",
          marginBottom: 4,
        }}
      >
        1234 S Sample Ave · Cicero Township · synthetic sample
      </div>
      {/* The "$1,420/yr Estimated annual overpayment" headline is gone.
          This card is titled "What your check returns", and the check returns
          neither figure on any path — `potentialOverpaymentPerYear` and
          `potentialOverpayment3Year` are null in every response the route can
          write. A synthetic label does not make a false description of the
          product's output true; it makes it a false description with a badge on
          it. The rows below are the ones a real check does return. */}
      <div style={{ marginTop: 14, display: "grid", gap: 0 }}>
        <Row label="Your assessed value" value="$42,500" />
        <Row label="Avg of 3 matching properties on record" value="$35,100" />
        <Row label="Difference in assessed value" value="+$7,400 (21%)" emph />
        <Row label="Assessment level" value="12.1% vs. 10% residential target" />
      </div>

      <div
        style={{
          marginTop: 14,
          fontSize: 11,
          color: "var(--muted-foreground)",
          lineHeight: 1.45,
        }}
      >
        Illustrative figures. Your real check runs against Cook County
        public records — no signup, no card. We do not guarantee a
        reduction.
      </div>
    </aside>
  );
}

export default function HomePage({ neutralReport = false }: { neutralReport?: boolean }) {
  const [result, setResult] = useState<Result | null>(null);
  const [checkError, setCheckError] = useState("");
  const [attempted, setAttempted] = useState(false);
  const markAttempted = useCallback(() => setAttempted(true), []);
  const suppressSamples = attempted || result !== null || checkError !== "";

  // A page left open must not keep showing a window it can no longer vouch for.
  // The timer covers an awake tab; the events cover one whose timers were
  // suspended. Nothing is refetched.
  useEffect(() => {
    if (!result || result.windowFreshUntil === null) return;
    const freshUntil = result.windowFreshUntil;
    const expire = () =>
      setResult((current) => (current === result ? withoutWindowAuthority(result) : current));
    const recheck = () => {
      const left = freshUntil - Date.now();
      // More time left than was ever granted means the clock moved backwards.
      if (left <= 0 || left > SERVING_AGE_CEILING_MS + RETRIEVAL_CLOCK_SKEW_MS) expire();
    };
    const timer = setTimeout(expire, Math.max(0, freshUntil - Date.now()));
    window.addEventListener("focus", recheck);
    window.addEventListener("pageshow", recheck);
    document.addEventListener("visibilitychange", recheck);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("focus", recheck);
      window.removeEventListener("pageshow", recheck);
      document.removeEventListener("visibilitychange", recheck);
    };
  }, [result]);

  useEffect(() => {
    function handleIntent(event: Event) {
      const detail = (event as CustomEvent).detail;
      if (detail?.attempted) setAttempted(true);
      if (detail?.surface === "sticky") {
        setResult(null);
        setCheckError("");
      }
    }
    function handleStickyResult(event: Event) {
      setAttempted(true);
      const detail = (event as CustomEvent<{ result?: RawCheckResult; preview?: boolean; submittedInput?: string; error?: string }>).detail;
      if (detail?.error) {
        setResult(null);
        setCheckError(detail.error);
        return;
      }
      setCheckError("");
      setResult(normalizeCheckResult(detail?.result, Boolean(detail?.preview ?? true) || isPreviewFreeCheckResponse(detail?.result), detail?.submittedInput ?? ""));
    }
    window.addEventListener(FREE_CHECK_RESULT_EVENT, handleStickyResult);
    window.addEventListener("ot:free-check-intent", handleIntent);
    return () => {
      window.removeEventListener(FREE_CHECK_RESULT_EVENT, handleStickyResult);
      window.removeEventListener("ot:free-check-intent", handleIntent);
    };
  }, []);

  return (
    <>
      <LiveTicker />
      <StickyAddressBar />

      <section id="hero-check" className="ot-hero ot-hero-split">
        <div className="ot-hero-inner ot-hero-inner-split">
          <div className="ot-hero-l">
            <HeroNarrative neutralReport={neutralReport} />
          </div>
          <div className="ot-hero-r ot-hero-r-stack">
            <HeroCheckCard result={result} error={checkError} onResult={setResult} onError={setCheckError} onAttempt={markAttempted} neutralReport={neutralReport} />
            {!suppressSamples && <HeroPreviewCard />}
          </div>
        </div>
      </section>

      <HeatmapHero neutralReport={neutralReport} />
      {suppressSamples ? (
        <section id="sample-report" data-sample-suppressed="true" className="ot-sample-suppressed-note">
          The illustrative sample report is hidden while you check your own property, so its figures can&apos;t be mistaken for yours.
        </section>
      ) : <SampleReportSection neutralReport={neutralReport} />}
      <SpecificityBar neutralReport={neutralReport} />
      <MethodologyCard neutralReport={neutralReport} />
      <Testimonials neutralReport={neutralReport} />
      <PricingCompare neutralReport={neutralReport} />
      {!neutralReport && <HoaSection />}
      <FaqSection neutralReport={neutralReport} />
    </>
  );
}
