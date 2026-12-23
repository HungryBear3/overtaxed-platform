"use client";
import { useEffect, useState } from "react";
import { buildCurrentTownshipViews, count2026Views, official2026Provenance } from "@/lib/deadlines-2026";
import type { OfficialDeadlineSnapshot } from "@/lib/deadlines/official-source-state";

// Deterministic SSR/hydration state: never serve import-time deadline claims.
const unavailable = buildCurrentTownshipViews(new Date(0), {
  schemaVersion: 1, synthetic: true, sources: { assessor: null, bor: null }, townships: {},
});
const sourceReasons = new Set(["source_unavailable", "synthetic_source", "source_stale", "source_from_future", "parse_failed"]);
export function summarizeCalendar(VIEWS: ReturnType<typeof buildCurrentTownshipViews>) {
  const COUNTS = count2026Views(VIEWS);
  return { VIEWS, COUNTS, YEAR: VIEWS.find(v => v.official)?.lastFileDate?.slice(0, 4) ?? "", PROVENANCE: official2026Provenance(VIEWS),
    NOTHING_VERIFIED: COUNTS.official === 0,
    ALL_PENDING_AT_SOURCE: COUNTS.pending > 0 && VIEWS.every(v => v.official || (v.pendingReason !== undefined && sourceReasons.has(v.pendingReason))),
  };
}
export const unavailableCalendar = summarizeCalendar(unavailable);

/** Informational-only reevaluation. Never fetches, renews provenance or signs eligibility. */
export function useInformationalCalendar(snapshot?: OfficialDeadlineSnapshot, evaluatedAt?: string) {
  // With a server evaluation instant, SSR and first hydration evaluate the same
  // snapshot at the same instant (deterministic markup); the effect below then
  // reevaluates against the real clock. Without one, start unavailable as before.
  const [evaluated, setEvaluated] = useState<{ snapshot?: OfficialDeadlineSnapshot; calendar: typeof unavailableCalendar } | null>(() => {
    const at = evaluatedAt === undefined ? NaN : Date.parse(evaluatedAt);
    return snapshot && Number.isFinite(at)
      ? { snapshot, calendar: summarizeCalendar(buildCurrentTownshipViews(new Date(at), snapshot)) }
      : null;
  });
  useEffect(() => {
    const update = () => setEvaluated({ snapshot, calendar: document.visibilityState === "hidden"
      ? unavailableCalendar : summarizeCalendar(buildCurrentTownshipViews(new Date(), snapshot)) });
    update();
    // Frozen/background timers may pause; focus and visibility always reevaluate.
    const timer = window.setInterval(update, 1000);
    window.addEventListener("focus", update);
    document.addEventListener("visibilitychange", update);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", update);
      document.removeEventListener("visibilitychange", update);
    };
  }, [snapshot]);
  // Never reuse an earlier snapshot while a replacement's effect is pending.
  return evaluated && evaluated.snapshot === snapshot ? evaluated.calendar : unavailableCalendar;
}
