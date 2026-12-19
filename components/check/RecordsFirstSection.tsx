import { RECORDS_FIRST_LABELS, type RecordsFirstView } from "@/lib/free-check-records-first"
import type { CSSProperties } from "react"

/**
 * Inline emphasis, identical on /check and the homepage and stable without any
 * generated CSS: the numeric rows lead, the limits stay small, and the
 * labelled, unchanged CC-05 reads at a lower weight than the figures above it.
 */
const EMPHASIS: Record<"primary" | "supporting" | "limit" | "conclusion" | "heading", CSSProperties> = {
  primary: { fontSize: 20, lineHeight: 1.3, fontWeight: 700, color: "#111827", margin: "2px 0" },
  supporting: { fontSize: 15, lineHeight: 1.45, fontWeight: 500, color: "#1f2937", margin: "2px 0" },
  limit: { fontSize: 13, lineHeight: 1.45, fontWeight: 400, color: "#4b5563", margin: "2px 0" },
  conclusion: { fontSize: 15, lineHeight: 1.4, fontWeight: 600, color: "#374151", margin: "2px 0" },
  heading: { fontSize: 12, lineHeight: 1.3, fontWeight: 600, letterSpacing: 0.4, textTransform: "uppercase", color: "#4b5563", margin: "8px 0 4px" },
}

function rowEmphasis(view: RecordsFirstView, i: number): "primary" | "supporting" {
  return view.kind === "numeric" && i < 2 ? "primary" : "supporting"
}

function limitEmphasis(view: RecordsFirstView): "supporting" | "limit" {
  return view.kind === "shortfall" ? "supporting" : "limit"
}

const CLASSES = {
  check: {
    root: "rounded-xl bg-gray-50 border border-gray-200 p-4 mb-4 space-y-3",
    heading: "text-sm font-semibold text-gray-900 mb-1",
    line: "text-sm text-gray-700",
    conclusion: "text-base font-semibold text-gray-700",
    note: "text-xs text-gray-500",
  },
  home: {
    root: "ot-result-records-first",
    heading: "ot-result-row-key",
    line: "ot-result-altline",
    conclusion: "ot-result-records-first-conclusion",
    note: "ot-result-altline",
  },
} as const

/**
 * Shared by /check and the homepage: records, then their limits, then the
 * labelled, unchanged CC-05. Draws only what the shared helper produced.
 */
export function RecordsFirstSection({ view, variant }: { view: RecordsFirstView; variant: keyof typeof CLASSES }) {
  const c = CLASSES[variant]
  return (
    <section data-testid="records-first" data-records-first={view.kind} className={c.root}>
      {view.records.length > 0 && (
        <div data-testid="records-first-records">
          <h3 className={c.heading} style={EMPHASIS.heading}>{RECORDS_FIRST_LABELS.records}</h3>
          {view.records.map((line, i) => (
            <p key={i} className={c.line} data-emphasis={rowEmphasis(view, i)} style={EMPHASIS[rowEmphasis(view, i)]}>{line}</p>
          ))}
        </div>
      )}
      <div data-testid="records-first-limits">
        <h3 className={c.heading} style={EMPHASIS.heading}>{RECORDS_FIRST_LABELS.limits}</h3>
        {view.limits.map((line, i) => (
          <p key={i} className={c.line} data-emphasis={limitEmphasis(view)} style={EMPHASIS[limitEmphasis(view)]}>{line}</p>
        ))}
      </div>
      <div data-testid="records-first-conclusion">
        <h3 className={c.heading} style={EMPHASIS.heading}>{RECORDS_FIRST_LABELS.conclusion}</h3>
        <p className={c.conclusion} data-emphasis="conclusion" style={EMPHASIS.conclusion}>{view.conclusion}</p>
      </div>
      {view.provenance && <p className={c.note}>{view.provenance}</p>}
    </section>
  )
}
