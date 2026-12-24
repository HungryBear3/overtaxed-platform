"use client"
import Link from "next/link"
import { CC_10 } from "@/lib/copy/canonical"
import { useEffect, useRef, useState } from "react"
import { useRouter } from "next/navigation"
import { getAnonymousGaIdentifiersForRequest } from "@/lib/analytics/ga4"
import { analytics } from "@/lib/analytics/events"
import { checkoutBlockedReasonForResponse, type CheckoutBlockedReason } from "@/lib/analytics/checkout-funnel"
import { getApprovedAttributionCodesForRequest } from "@/lib/attribution/client-codes"
import { getCheckoutAttributionForRequest } from "@/lib/attribution/touch-store"
import { isClientPreviewStubMode } from "@/lib/marketing/preview-gate-client"
import { NEUTRAL_REPORT_LIMITS, NEUTRAL_REPORT_NAME, NEUTRAL_REPORT_PRICE, NEUTRAL_REPORT_QA, NEUTRAL_REPORT_REFUND, NEUTRAL_REPORT_SUMMARY, NEUTRAL_REPORT_TURNAROUND } from "@/lib/copy/neutral-report"

/**
 * Only the packet is offered, so `diy` is the only plan and `T2` the only tier.
 *
 * The `dfy` → `T3` mapping is gone rather than left unused: while it existed,
 * any state or query value that reached `planId` could select a held tier and
 * post it to the checkout API. The API refuses T3 independently, but a client
 * that can still name a held tier is a boundary waiting to be re-opened by a
 * later edit.
 */
const PLAN_TO_TIER: Record<string, "T2"> = { diy: "T2" }
type PlanId = "diy"
type WindowState = "upcoming" | "open" | "closed" | "future_cycle" | "unknown"
type Candidate = { pin: string; address: string; city: string; township: string | null }
type GateState = {
  code: string
  error?: string
  recordsYear?: number
  acknowledgmentToken?: string
  window?: { township: string; status: WindowState; openDate?: string | null; closeDate?: string | null }
  candidates?: Candidate[]
}
/**
 * One checkout intent is one user-initiated submission. `in_flight` while the
 * server is asked for a session, `handed_off` once the Stripe URL is being
 * opened, `idle` otherwise — after a failure, a gate, or a back/forward restore.
 */
type IntentState = "idle" | "in_flight" | "handed_off"

const PLANS: Array<{ id: PlanId; name: string; price: string; priceNote: string; bullets: string[]; tag?: string }> = [
  {
    id: "diy",
    name: "DIY Appeal Packet",
    price: "$69",
    priceNote: "one-time · your analysis is yours to keep",
    bullets: [
      "Assessment and comparable-property analysis",
      "Appeal argument tailored to assessment level and comp uniformity",
      "Filing instructions when an official window is available",
      "Deadline reminders for a future eligible window",
    ],
    // "Recommended" is dropped along with the tiers it was recommended over.
  },
  // The Done-For-You and Contingency cards are removed. Beyond pricing held
  // products, their bullets carried the lexicon's most severe claims: "we
  // handle the forms" (BL-A6), "only if we win" (BL-A5), "Best fit if estimated
  // savings exceed $2,500/year" (BL-B3), and "If we don't reduce your bill, you
  // pay $0" — an outcome promise on a decision the county makes, not us.
]

const gateCardStyle: React.CSSProperties = {
  border: "1px solid #d4a72c",
  background: "#fff8e6",
  borderRadius: 10,
  padding: 16,
  color: "#17243b",
}

/**
 * Record an intent's outcome without letting measurement touch the checkout:
 * whatever the analytics module does, the gate still renders and the hand-off
 * still happens.
 */
function recordOutcome(emit: () => void): void {
  try {
    emit()
  } catch {
    // Analytics failure is not the buyer's problem.
  }
}

/** The neutral report has no closed-window or unconfirmed-window variant to acknowledge. */
const NEUTRAL_WINDOW_REFUSAL = "We cannot accept this order. This report is sold only while the official Cook County Assessor filing window for the property's township is verified open. You have not been charged."

function checkoutKey(): string {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(16).padStart(8, "0")}-0000-4000-8000-${Math.random().toString(16).slice(2, 14).padEnd(12, "0")}`
}

export default function CheckoutPage({ initialPlan = "diy", neutralReport = false }: { initialPlan?: PlanId; neutralReport?: boolean }) {
  const router = useRouter()
  const previewMode = isClientPreviewStubMode()
  const [planId, setPlanId] = useState<PlanId>(initialPlan)
  const [email, setEmail] = useState("")
  const [address, setAddress] = useState("")
  const [first, setFirst] = useState("")
  const [last, setLast] = useState("")
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [key] = useState(checkoutKey)
  const [gate, setGate] = useState<GateState | null>(null)
  const [analysisAcknowledged, setAnalysisAcknowledged] = useState(false)
  const [selectedPin, setSelectedPin] = useState("")
  const [showNoticeForm, setShowNoticeForm] = useState(false)
  const [noticeDate, setNoticeDate] = useState("")
  const [noticeAddress, setNoticeAddress] = useState("")
  // Refs, not state: a second submit event can arrive before React re-renders
  // the disabled button, and only a ref is already current for it. Both survive
  // StrictMode's simulated remount, which re-runs effects on the same instance.
  const intent = useRef<IntentState>("idle")
  const intentGeneration = useRef(0)
  const mounted = useRef(false)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      intentGeneration.current += 1
    }
  }, [])

  useEffect(() => {
    // A back/forward-cache restore returns the page exactly as it was left:
    // mid hand-off, button disabled. Someone who comes back from Stripe and
    // submits again is starting a new intent.
    function onPageShow(event: PageTransitionEvent) {
      if (!event.persisted) return
      // Invalidate outstanding work before allowing a new intent. Its eventual
      // response must not unlock, overwrite, or navigate for the restored page.
      intentGeneration.current += 1
      intent.current = "idle"
      setLoading(false)
    }
    window.addEventListener("pageshow", onPageShow)
    return () => window.removeEventListener("pageshow", onPageShow)
  }, [])

  const plan = neutralReport ? {
    id: "diy" as const,
    name: NEUTRAL_REPORT_NAME,
    price: NEUTRAL_REPORT_PRICE,
    priceNote: "one-time",
    bullets: [NEUTRAL_REPORT_SUMMARY, NEUTRAL_REPORT_QA, NEUTRAL_REPORT_TURNAROUND, NEUTRAL_REPORT_REFUND],
  } : PLANS.find((item) => item.id === planId)!

  function resetGate() {
    setGate(null)
    setAnalysisAcknowledged(false)
    setSelectedPin("")
    setShowNoticeForm(false)
    setNoticeDate("")
    setNoticeAddress("")
    setError(null)
  }

  async function onSubmit(event: React.FormEvent) {
    event.preventDefault()
    if (previewMode) {
      setError("Preview checkout disabled — Stripe is not called in this environment.")
      return
    }
    // The server also issues T2 acknowledgments after its open-window checks.
    if (isAcknowledgmentGate && (isNeutralRefusal || !analysisAcknowledged || !gate.acknowledgmentToken)) return
    const tier = PLAN_TO_TIER[planId]
    if (!tier) return
    // One request, and at most one begin_checkout, per intent.
    if (intent.current !== "idle") return
    const generation = ++intentGeneration.current
    const ownsIntent = () => mounted.current && intentGeneration.current === generation
    intent.current = "in_flight"
    setLoading(true)
    setError(null)
    // The intent ends in exactly one of begin_checkout and checkout_blocked.
    // Until a response arrives, a failure is the network's.
    let blockedReason: CheckoutBlockedReason = "network_error"
    let outcomeRecorded = false
    try {
      const gaIdentifiers = getAnonymousGaIdentifiersForRequest()
      // Code references from the server-approved registry only — never a raw
      // UTM value, a referrer, or a free-text label. Empty registry means this
      // is `{}`, and the server re-validates whatever it does carry.
      const attributionCodes = getApprovedAttributionCodesForRequest()
      // The bounded first and last non-direct touches (lib/attribution/touch-
      // contract). The server revalidates them before any reach Stripe.
      const attributionTouches = getCheckoutAttributionForRequest()
      const res = await fetch("/api/checkout/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tier,
          ...(neutralReport ? { recordsOnly: true } : {}),
          email,
          name: `${first} ${last}`.trim(),
          address,
          checkoutKey: key,
          ...(selectedPin ? { propertyPin: selectedPin } : {}),
          ...(analysisAcknowledged && gate?.acknowledgmentToken
            ? { analysisAcknowledged: true, acknowledgmentToken: gate.acknowledgmentToken }
            : {}),
          ...(showNoticeForm && noticeDate && noticeAddress
            ? { reassessmentNoticeDate: noticeDate, reassessmentNoticeAddress: noticeAddress }
            : {}),
          ...attributionCodes,
          ...attributionTouches,
          ...gaIdentifiers,
        }),
      })
      blockedReason = res.ok ? "unknown" : checkoutBlockedReasonForResponse(undefined, res.status)
      const data = (await res.json()) as GateState & { url?: string }
      if (!ownsIntent()) return
      if (!res.ok) {
        blockedReason = checkoutBlockedReasonForResponse(data?.code, res.status)
        if (["T2_ACKNOWLEDGMENT_REQUIRED", "T3_WINDOW_BLOCKED", "NOTICE_REVIEW_REQUIRED", "ADDRESS_AMBIGUOUS"].includes(data.code)) {
          outcomeRecorded = true
          recordOutcome(() => analytics.checkoutBlocked(tier, blockedReason))
          setAnalysisAcknowledged(false)
          setGate(data)
          setLoading(false)
          return
        }
        throw new Error(data.error || "Checkout failed")
      }
      if (!data.url) throw new Error("Checkout failed")
      const checkoutValue = Number.parseFloat(plan.price.replace(/[^0-9.]/g, ""))
      outcomeRecorded = true
      recordOutcome(() => analytics.checkoutStarted(tier, Number.isFinite(checkoutValue) ? checkoutValue : undefined))
      router.push(data.url)
      // Set only once navigation has been handed over: if `push` throws, the
      // intent is released below instead of locking a page that never left.
      intent.current = "handed_off"
    } catch (caught: unknown) {
      if (!ownsIntent()) return
      // A hand-off that fails after begin_checkout is not a second outcome.
      if (!outcomeRecorded) recordOutcome(() => analytics.checkoutBlocked(tier, blockedReason))
      setError(caught instanceof Error ? caught.message : "Something went wrong")
      setLoading(false)
    } finally {
      // A failure or a gate releases the intent; a hand-off keeps it until a
      // back/forward restore, so a stray submit during navigation is ignored.
      if (ownsIntent() && intent.current === "in_flight") intent.current = "idle"
    }
  }

  const isAcknowledgmentGate = gate?.code === "T2_ACKNOWLEDGMENT_REQUIRED"
  const datedRecords = neutralReport && isAcknowledgmentGate && gate.recordsYear === 2026 &&
    (gate.window?.status === "closed" || gate.window?.status === "upcoming" || gate.window?.status === "open")
  const isOpenAcknowledgment = isAcknowledgmentGate && (gate.window?.status === "open" || datedRecords)
  const isNeutralRefusal = neutralReport && isAcknowledgmentGate && !isOpenAcknowledgment
  const isT3Blocked = gate?.code === "T3_WINDOW_BLOCKED" || gate?.code === "NOTICE_REVIEW_REQUIRED"
  const isAmbiguous = gate?.code === "ADDRESS_AMBIGUOUS"

  return (
    <section className="ot-checkout">
      <div className="ot-checkout-inner">
        <nav className="ot-tp-crumbs" aria-label="Breadcrumb" style={{ marginBottom: 16 }}>
          <Link href="/">Home</Link><span>›</span><span>Checkout</span>
        </nav>

        <div className="ot-checkout-grid">
          <div className="ot-checkout-l">
            <div className="ot-eyebrow">Order summary</div>
            <h1 className="ot-h1" style={{ fontSize: 32, lineHeight: 1.2 }}>Choose the help that fits your situation.</h1>
            <p className="ot-checkout-sub">
              {neutralReport ? NEUTRAL_REPORT_LIMITS : "Eligibility depends on your confirmed Cook County property and current official filing window. We check both before accepting payment."}
            </p>

            <div className="ot-checkout-plans">
              {(neutralReport ? [plan] : PLANS).map((item) => (
                <label key={item.id} className={`ot-checkout-plan${planId === item.id ? " is-selected" : ""}`}>
                  <input
                    type="radio"
                    name="plan"
                    value={item.id}
                    checked={planId === item.id}
                    onChange={() => { setPlanId(item.id); resetGate() }}
                  />
                  <div className="ot-checkout-plan-body">
                    <div className="ot-checkout-plan-head">
                      <div className="ot-checkout-plan-name">{item.name}</div>
                      {item.tag && <span className="ot-checkout-plan-tag">{item.tag}</span>}
                    </div>
                    <div className="ot-checkout-plan-price">
                      <span className="ot-checkout-plan-price-amount">{item.price}</span>
                      <span className="ot-checkout-plan-price-note">{item.priceNote}</span>
                    </div>
                    <ul className="ot-checkout-plan-bullets">{item.bullets.map((bullet) => <li key={bullet}>{bullet}</li>)}</ul>
                  </div>
                </label>
              ))}
            </div>
          </div>

          <div className="ot-checkout-r">
            <div className="ot-checkout-r-card">
              <div className="ot-eyebrow">Your details</div>
              <h2 className="ot-h2" style={{ fontSize: 22, lineHeight: 1.25 }}>Let’s confirm your property first.</h2>

              <form className="ot-checkout-form" onSubmit={onSubmit}>
                <div className="ot-checkout-form-row">
                  <label className="ot-field ot-field-half">
                    <span className="ot-field-label">First name</span>
                    <input type="text" required maxLength={120} value={first} onChange={(e) => setFirst(e.target.value)} className="ot-input" autoComplete="given-name" />
                  </label>
                  <label className="ot-field ot-field-half">
                    <span className="ot-field-label">Last name</span>
                    <input type="text" required maxLength={120} value={last} onChange={(e) => setLast(e.target.value)} className="ot-input" autoComplete="family-name" />
                  </label>
                </div>
                <label className="ot-field">
                  <span className="ot-field-label">Email</span>
                  <input type="email" required maxLength={254} value={email} onChange={(e) => setEmail(e.target.value)} className="ot-input" autoComplete="email" placeholder="you@example.com" />
                </label>
                <label className="ot-field">
                  <span className="ot-field-label">Property address</span>
                  <input
                    type="text"
                    required
                    maxLength={200}
                    value={address}
                    onChange={(e) => { setAddress(e.target.value); if (gate) resetGate() }}
                    className="ot-input"
                    autoComplete="street-address"
                    placeholder="123 Main St, Chicago IL 60601"
                  />
                </label>

                {isNeutralRefusal && (
                  <div style={gateCardStyle} role="status">
                    <strong>{gate?.window?.status === "closed" ? "Your township's Assessor filing window is closed right now." : "We can't confirm that your township's Assessor filing window is open."}</strong>
                    <p style={{ margin: "8px 0" }}>{NEUTRAL_WINDOW_REFUSAL}</p>
                    <p style={{ margin: "8px 0" }}>To check a different property, change the address above.</p>
                    <Link href="/check">Check a property for free</Link>
                  </div>
                )}

                {isOpenAcknowledgment && (
                  <div style={gateCardStyle} role="status">
                    <strong>{neutralReport ? NEUTRAL_REPORT_NAME : "DIY Appeal Packet"}</strong>
                    {datedRecords && <p>2026 assessment records only. The Assessor filing window for {gate.window?.township} {gate.window?.status === "closed" ? "is closed" : gate.window?.status === "upcoming" ? "has not opened" : "is open"}. This purchase does not include filing or reserve a deadline.</p>}
                    <p style={{ margin: "8px 0" }}>{neutralReport ? NEUTRAL_REPORT_LIMITS : CC_10}</p>
                    <label style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
                      <input type="checkbox" checked={analysisAcknowledged} onChange={(e) => setAnalysisAcknowledged(e.target.checked)} />
                      <span>{neutralReport ? "I understand I am ordering a records report only. OverTaxed IL will not file an appeal for me." : "I understand I review, sign and file the packet myself."}</span>
                    </label>
                  </div>
                )}

                {isAcknowledgmentGate && !isOpenAcknowledgment && !neutralReport && (
                  <div style={gateCardStyle} role="status">
                    <strong>{gate.window?.status === "closed" ? "Your township's appeal window is closed right now." : "Your township's official window isn't confirmed yet."}</strong>
                    <p style={{ margin: "8px 0" }}>
                      {gate.window?.status === "closed"
                        ? "We'll review your current assessment and the case for an appeal. No appeal will be filed now."
                        : "Cook County hasn't published a confirmed open/close date for your township. We can start your assessment analysis now, but we can't promise your appeal window will be open when it's published."}
                    </p>
                    <label style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
                      <input type="checkbox" checked={analysisAcknowledged} onChange={(e) => setAnalysisAcknowledged(e.target.checked)} />
                      <span>
                        {gate.window?.status === "closed"
                          ? "I understand the appeal window is currently closed and I'm ordering analysis only — no appeal will be filed now."
                          : "I understand I'm ordering an assessment analysis now, and a fileable appeal is not guaranteed until Cook County confirms my township's window."}
                      </span>
                    </label>
                  </div>
                )}

                {isAmbiguous && (
                  <div style={gateCardStyle} role="status">
                    <strong>We found more than one possible match for your address.</strong>
                    <p>To make sure we check the right property and township, pick one below. We won't charge anything until we've confirmed your property.</p>
                    {gate.candidates?.map((candidate) => (
                      <label key={candidate.pin} style={{ display: "block", margin: "8px 0" }}>
                        <input type="radio" name="property-match" value={candidate.pin} checked={selectedPin === candidate.pin} onChange={() => setSelectedPin(candidate.pin)} />{" "}
                        {candidate.address}, {candidate.city}{candidate.township ? ` — ${candidate.township} Township` : ""}
                      </label>
                    ))}
                  </div>
                )}

                {isT3Blocked && (
                  <div style={gateCardStyle} role="status">
                    <strong>{gate.code === "NOTICE_REVIEW_REQUIRED" ? "We need to verify your reassessment notice first." : "We can't offer a full filing for this property right now."}</strong>
                    <p>
                      {gate.code === "NOTICE_REVIEW_REQUIRED"
                        ? "Payment remains unavailable while we confirm eligibility. We won't charge you unless a filing path is verified."
                        : "Based on what we can confirm for your township and property, we're not able to take on a filing at this time. We don't want you to pay for something we can't complete."}
                    </p>
                    <p><strong>What you can do instead:</strong> Check your township's official window and assessment for free, and come back if your situation changes.</p>
                    <Link href="/#free-check">Check my township for free</Link>
                    {gate.code === "T3_WINDOW_BLOCKED" && !showNoticeForm && (
                      <button type="button" className="ot-btn-link" onClick={() => { setShowNoticeForm(true); setNoticeAddress(address) }} style={{ display: "block", marginTop: 12 }}>
                        I received an individual reassessment notice
                      </button>
                    )}
                    {showNoticeForm && (
                      <div style={{ marginTop: 14 }}>
                        <p><strong>Got a reassessment notice? That can open an appeal window.</strong></p>
                        <label className="ot-field">
                          <span className="ot-field-label">Notice date (from the letter)</span>
                          <input className="ot-input" type="date" required value={noticeDate} onChange={(e) => setNoticeDate(e.target.value)} />
                        </label>
                        <label className="ot-field">
                          <span className="ot-field-label">Property address on the notice</span>
                          <input className="ot-input" type="text" required maxLength={200} value={noticeAddress} onChange={(e) => setNoticeAddress(e.target.value)} />
                        </label>
                        <p style={{ fontSize: 13 }}>Please don't share your PIN, assessed value, or the notice itself here.</p>
                      </div>
                    )}
                  </div>
                )}

                <div className="ot-checkout-total"><div className="ot-checkout-total-key">{plan.name}</div><div className="ot-checkout-total-val">{plan.price}</div></div>

                {isNeutralRefusal || (isT3Blocked && !showNoticeForm) ? (
                  <button type="button" className="ot-cta ot-cta-block ot-cta-tall" disabled>Payment unavailable</button>
                ) : isT3Blocked && gate?.code === "NOTICE_REVIEW_REQUIRED" ? (
                  <button type="button" className="ot-cta ot-cta-block ot-cta-tall" disabled>Payment unavailable</button>
                ) : (
                  <button
                    type="submit"
                    className="ot-cta ot-cta-block ot-cta-tall"
                    disabled={loading || previewMode || (isAcknowledgmentGate && (!analysisAcknowledged || !gate.acknowledgmentToken)) || (isAmbiguous && !selectedPin) || (showNoticeForm && (!noticeDate || !noticeAddress))}
                  >
                    {loading ? (neutralReport ? "Checking report availability…" : "Checking eligibility…") : isAmbiguous ? "Use this property" : isAcknowledgmentGate || showNoticeForm ? "Confirm and continue" : "Continue to payment →"}
                  </button>
                )}

                {error && <p style={{ color: "#dc2626", fontSize: 13, marginTop: 8 }}>{error}</p>}
              </form>
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}
