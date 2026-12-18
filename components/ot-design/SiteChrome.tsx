"use client";
import { CheckWaiting } from "@/components/check/CheckWaiting";
import { useCheckRequest } from "@/components/check/useCheckRequest";
import { freeCheckMeasurementRequestFields } from "@/lib/analytics/free-check-measurement-client";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { buildTickerItems, TICKER_STANDING_ITEM, TOWNSHIPS } from "@/lib/townships";
import { CC_02, CC_12, CC_18 } from "@/lib/copy/canonical";
import { NEUTRAL_REPORT_LIMITS, NEUTRAL_REPORT_NAME } from "@/lib/copy/neutral-report";
import { analytics } from "@/lib/analytics/events";
import { isPreviewFreeCheckResponse } from "@/lib/analytics/free-check-funnel";

// Public-contact constants used by SiteChrome (footer text, contact CTAs).
// Personal-name attribution is intentionally NOT in this shared chrome
// export — shared chrome renders on every public page (including /hoa,
// footer, schema). Personal-name attribution lives on /about only.
export const OT_PUBLIC_CONTACT = {
  phoneDisplay: "(847) 461-3189",
  phoneHref: "tel:+18474613189",
  calendlyUrl: "/contact",
  email: "support@overtaxed-il.com",
} as const;

const FOOTER_TOWNSHIP_GROUPS = [
  {
    label: "South & West",
    count: TOWNSHIPS.filter((t) => t.district === "south-west-suburbs").length,
    // Cross-links, not a shortlist of open windows. This used to filter on a
    // seed status, so the footer of every page silently asserted which four
    // townships were accepting appeals.
    examples: TOWNSHIPS.filter((t) => t.district === "south-west-suburbs")
      .slice(0, 4)
      .map((t) => ({ slug: t.slug, name: t.name })),
  },
  {
    label: "North Suburbs",
    count: TOWNSHIPS.filter((t) => t.district === "north-suburbs").length,
    examples: TOWNSHIPS.filter((t) => t.district === "north-suburbs")
      .slice(0, 3)
      .map((t) => ({ slug: t.slug, name: t.name })),
  },
  {
    label: "City of Chicago",
    count: TOWNSHIPS.filter((t) => t.district === "chicago").length,
    examples: TOWNSHIPS.filter((t) => t.district === "chicago")
      .slice(0, 3)
      .map((t) => ({ slug: t.slug, name: t.name })),
  },
];

export function SiteHeader({
  active = "home",
}: {
  active?: "home" | "method" | "offer" | "deadlines" | "faq";
}) {
  function scrollToPricing(e: React.MouseEvent<HTMLAnchorElement>) {
    if (typeof window === "undefined" || window.location.pathname !== "/") return;
    const target = document.getElementById("pricing");
    if (!target) return;
    e.preventDefault();
    target.scrollIntoView({ behavior: "smooth", block: "start" });
    window.history.replaceState(null, "", "#pricing");
  }

  return (
    <header className="ot-header">
      <div className="ot-header-inner">
        <Link href="/" className="ot-logo">
          <span className="ot-logo-mark">●</span>
          <span className="ot-logo-name">OverTaxed</span>
          <span className="ot-logo-tld">IL</span>
        </Link>
        <nav className="ot-nav">
          <Link href="/#method" className={active === "method" ? "is-active" : ""}>
            How it works
          </Link>
          <a href="/#pricing" className={active === "offer" ? "is-active" : ""} onClick={scrollToPricing}>
            Pricing
          </a>
          <Link href="/deadlines" className={active === "deadlines" ? "is-active" : ""}>
            Deadlines
          </Link>
          <Link href="/#faq" className={active === "faq" ? "is-active" : ""}>
            FAQ
          </Link>
        </nav>
        <div className="ot-header-cta">
          <a href={OT_PUBLIC_CONTACT.calendlyUrl} className="ot-header-link" target="_blank" rel="noreferrer">
            Schedule call
          </a>
          <Link href="/auth/signin" className="ot-header-link">
            Sign in
          </Link>
          <Link href="/check" className="ot-cta ot-cta-sm">
            Free check
          </Link>
        </div>
      </div>
    </header>
  );
}

// `freeCheckLanding` is the `/check` variant, by owner ruling: CC-12 only (a
// CC-18 exception, since CC-01 describes the paid packet a free-only landing
// must not), and no township count. `informationalPage` is the
// `/township/[slug]`, `/deadlines` and `/townships` variant, by owner
// authorization (2026-10-05): they are informational pages, so the default
// CC-01 sentence (a prepared appeal packet) is dropped, and so is the neutral
// report's name and limits (a product those pages do not offer). They keep
// CC-12 verbatim, the neutral tagline and meta line, and the township counts.
// `neutralReport` stays flag-driven on the surfaces that sell the report. Every
// other surface keeps its existing render. No surface carries cycle-year labels.
export function SiteFooter({
  neutralReport = false,
  freeCheckLanding = false,
  informationalPage = false,
}: {
  neutralReport?: boolean;
  freeCheckLanding?: boolean;
  informationalPage?: boolean;
}) {
  const neutralChrome = neutralReport || informationalPage;
  return (
    <footer className="ot-footer ot-footer-grid">
      <div className="ot-footer-inner">
        <div className="ot-footer-cols">
          <div className="ot-footer-col ot-footer-col-brand">
            <div className="ot-footer-brand">
              <span className="ot-logo-mark">●</span> OverTaxed IL
            </div>
            <div className="ot-footer-tagline">
              {neutralChrome ? "Cook County assessment records, organized for homeowners." : "Cook County property tax appeals, built for homeowners."}
            </div>
            <div className="ot-footer-contact">
              <a href={`mailto:${OT_PUBLIC_CONTACT.email}`}>{OT_PUBLIC_CONTACT.email}</a>
              <a href={OT_PUBLIC_CONTACT.phoneHref}>{OT_PUBLIC_CONTACT.phoneDisplay}</a>
              <a href={OT_PUBLIC_CONTACT.calendlyUrl}>Schedule a call</a>
            </div>
          </div>

          <div className="ot-footer-col">
            <div className="ot-footer-col-head">Quick links</div>
            <ul className="ot-footer-links">
              <li><Link href="/check">Free check</Link></li>
              <li><Link href="/#pricing">Pricing</Link></li>
              <li><Link href="/deadlines">All township deadlines</Link></li>
              <li><Link href="/how-it-works">How it works</Link></li>
              <li><Link href="/#faq">FAQ</Link></li>
              <li><Link href="/contact">Contact</Link></li>
            </ul>
          </div>

          <div className="ot-footer-col ot-footer-col-townships">
            <div className="ot-footer-col-head">Townships</div>
            <div className="ot-footer-township-groups">
              {FOOTER_TOWNSHIP_GROUPS.map((group) => (
                <div key={group.label} className="ot-footer-township-group">
                  <Link href="/townships" className="ot-footer-township-group-head">
                    {group.label}
                    {/* No cycle year on any surface: "2028 cycle" filed Jefferson
                        under a year the official sources do not support. */}
                    {freeCheckLanding ? null : <span>{group.count}</span>}
                  </Link>
                  <div className="ot-footer-township-examples">
                    {group.examples.map((t) => (
                      <Link key={t.slug} href={`/township/${t.slug}`}>{t.name}</Link>
                    ))}
                  </div>
                </div>
              ))}
              <Link href="/townships" className="ot-footer-link-all">
                Browse township deadlines →
              </Link>
            </div>
          </div>

          <div className="ot-footer-col ot-footer-col-legal">
            <div className="ot-footer-col-head">About</div>
            {/* CC-18 (CC-01 + CC-12) is the standing footer and must appear on
                every consumer surface without exception (BL-F2). The footer is
                the one place genuinely on all of them, so it is rendered here
                rather than retyped per page — and it is rendered as the joined
                pair, because a page that carries the disclaimer without the
                what-we-actually-sell sentence states the limit of a service it
                never described.
                "may vary from final Board of Review outcomes" is dropped: it
                named the one stage OverTaxed IL cannot serve, in shared chrome,
                which would have required CC-11 on all 52 paths to say something
                the Assessor-stage packet never depended on.
                Owner-ruled exceptions, not a change to the frozen rule: `/check`
                (see `freeCheckLanding`), and the informational township,
                deadline and townships-index pages (see `informationalPage`).
                Both render CC-12 alone, verbatim and in its own element, so
                BL-F2's CC-12 requirement is met on those routes too. */}
            <p className="ot-footer-disclaimer">{informationalPage ? CC_12 : neutralReport ? `${NEUTRAL_REPORT_NAME}. ${NEUTRAL_REPORT_LIMITS}` : freeCheckLanding ? CC_12 : CC_18}</p>
          </div>
        </div>

        <div className="ot-footer-bottom">
          <div className="ot-footer-copy">© 2026 OverTaxed IL · Chicago, IL</div>
          <div className="ot-footer-meta">
            <Link href="/privacy">Privacy</Link> · <Link href="/terms">Terms</Link> · <Link href="/refunds">Refunds</Link> · {neutralChrome ? "Official-record compilation, not advice" : "Public-record estimates, not legal advice"}
          </div>
        </div>
      </div>
    </footer>
  );
}

/**
 * Locked-on Live Ticker. Cross-fades items every 6s; pauses on hover.
 *
 * The ticker renders on every public page, including statically prerendered
 * ones, so it deliberately shows nothing but the standing item until the
 * component has mounted in a browser. Deriving items during SSR would bake
 * whatever the window state was at build time into HTML a CDN then serves for
 * as long as it likes — a "window open" claim frozen at deploy time is the
 * stale-date defect this rebuild exists to remove, just relocated into the
 * cache. After mount the items are derived against the visitor's own clock, and
 * [[buildTickerItems]] emits a township only if the canonical state verified
 * one for it.
 */
export function LiveTicker() {
  const [items, setItems] = useState<string[]>([TICKER_STANDING_ITEM]);
  const [idx, setIdx] = useState(0);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    setItems(buildTickerItems());
  }, []);

  useEffect(() => {
    if (paused || items.length <= 1) return;
    const t = setInterval(() => setIdx((i) => (i + 1) % items.length), 6000);
    return () => clearInterval(t);
  }, [paused, items.length]);

  if (items.length === 0) return null;

  return (
    <div
      className="ot-ticker"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      aria-live="polite"
      aria-label="Live appeal activity"
    >
      <div className="ot-ticker-inner">
        <span className="ot-ticker-dot" aria-hidden="true" />
        <span className="ot-ticker-eyebrow">Cook County appeal calendar</span>
        <span className="ot-ticker-track">
          {items.map((it, i) => (
            <span
              key={i}
              className={"ot-ticker-item" + (i === idx ? " is-active" : "")}
              aria-hidden={i !== idx}
            >
              {it}
            </span>
          ))}
        </span>
      </div>
    </div>
  );
}

/*
 * `RiskReversalBadge` is removed, not reworded.
 *
 * All three variants promised a refund on a decision OverTaxed IL does not
 * make: "If your township denies the filing on procedural grounds, we refund
 * your packet — no questions, no upsell." CC-13 is the canonical refund
 * statement and it says the opposite in terms — "No county outcome — granted,
 * denied, or partial — creates a refund right" — and Terms of Service §7
 * conditions refund review on *our* procedural error in the materials we
 * prepared, not on what the township decides. The badge was a third copy of a
 * refund rule that had already drifted wider than both.
 *
 * This is the same defect `__tests__/v2/marketing-unification.test.ts` records
 * having removed from the homepage FAQ, for the same stated reason: two copies
 * of one policy in two places is how the two drift apart. Nothing replaces it
 * here — the policy is stated once, in the Terms.
 *
 * The `.ot-rrb*` rules in `app/ot-design.css` stay: `HoaSection` still uses
 * `.ot-rrb-inline` for its "You're on the list" confirmation, which makes no
 * refund claim.
 */

export function StatusChip() {
  return (
    <Link href="/deadlines" className="ot-chip ot-chip-link">
      <span className="ot-pill ot-pill-open" aria-hidden="true">
        <span className="ot-pill-dot" />
        <strong>Schedule</strong>
      </span>
      <span className="ot-chip-text">
        <span className="ot-chip-label">
          Township schedules, as published by the county
        </span>
      </span>
      <span className="ot-chip-arrow" aria-hidden="true">
        →
      </span>
    </Link>
  );
}

/**
 * StickyAddressBar — locked ON. Slides in after the user scrolls past the
 * hero check card.
 */
export function StickyAddressBar() {
  const [visible, setVisible] = useState(false);
  const [addr, setAddr] = useState("");
  const { loading, begin, cancel, isPending } = useCheckRequest();
  const [inlineError, setInlineError] = useState("");
  const requestSeq = useRef(0);

  useEffect(() => {
    const invalidate = (event: Event) => {
      if ((event as CustomEvent).detail?.surface === "sticky") return;
      requestSeq.current += 1;
      cancel();
      setInlineError("");
    };
    window.addEventListener("ot:free-check-intent", invalidate);
    return () => {
      requestSeq.current += 1;
      window.removeEventListener("ot:free-check-intent", invalidate);
    };
  }, [cancel]);

  useEffect(() => {
    const target = document.getElementById("hero-check");
    if (!target || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(
      (entries) => {
        const e = entries[0];
        setVisible(!e.isIntersecting && e.boundingClientRect.top < 0);
      },
      { threshold: 0, rootMargin: "-80px 0px 0px 0px" },
    );
    io.observe(target);
    return () => io.disconnect();
  }, []);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (isPending() || !addr.trim()) return;
    const request = begin();
    if (!request) return;
    const seq = ++requestSeq.current;
    window.dispatchEvent(new CustomEvent("ot:free-check-intent", { detail: { surface: "sticky", attempted: true } }));
    setInlineError("");

    // The sticky bar is a third entry point into the same route, so it counts
    // its own start. The homepage listener that renders the dispatched result
    // deliberately counts nothing — instrumenting there instead would also
    // count every check the hero card runs.
    analytics.freeCheckStarted({ surface: "sticky_bar", inputMode: "address" });
    try {
      const submittedInput = addr.trim();
      const res = await fetch("/api/free-check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...freeCheckMeasurementRequestFields(), address: addr, mode: "address" }),
        signal: request.signal,
      });
      const data = await res.json().catch(() => null);
      if (seq !== requestSeq.current || !request.isCurrent()) return;
      if (res.ok === false) {
        const message = data?.error ?? "We couldn't find a Cook County property for that address. Try your 14-digit PIN instead.";
        setInlineError(message);
        window.dispatchEvent(new CustomEvent("ot:free-check-result", {
          detail: { error: message, submittedInput },
        }));
      } else {
        const payload = data?.result ?? data;
        analytics.freeCheckCompleted({
          surface: "sticky_bar",
          outcome: payload?.disclosure === CC_02 ? payload?.outcome : null,
          windowStatus: payload?.appealWindowStatus?.status,
          preview: isPreviewFreeCheckResponse(data) || isPreviewFreeCheckResponse(payload),
          measurement: data?.measurement,
        });
        window.dispatchEvent(new CustomEvent("ot:free-check-result", {
          detail: {
            result: payload,
            preview: isPreviewFreeCheckResponse(data) || isPreviewFreeCheckResponse(data?.result),
            submittedInput,
          },
        }));
      }
    } catch {
      if (seq !== requestSeq.current || !request.isCurrent()) return;
      const message = "We couldn't complete the lookup. Please try again, or enter your 14-digit PIN.";
      setInlineError(message);
      window.dispatchEvent(new CustomEvent("ot:free-check-result", {
        detail: { error: message, submittedInput: addr.trim() },
      }));
    } finally { request.finish(); }
    if (seq !== requestSeq.current) return;
    // Scroll to hero-check after surfacing the same preview result as the main form.
    const el = document.getElementById("hero-check");
    if (el) {
      const y = el.getBoundingClientRect().top + window.scrollY - 64;
      window.scrollTo({ top: y, behavior: "smooth" });
    }

  }

  return (
    <div
      className={`ot-sticky-bar${visible ? " ot-sticky-bar--visible" : ""}`}
      role="region"
      aria-label="Quick assessment check"
      aria-hidden={!visible}
    >
      <div className="ot-sticky-bar-inner">
        <Link
          href="/#hero-check"
          className="ot-sticky-bar-brand"
          aria-label="OverTaxed IL — back to top"
        >
          <span className="ot-logo-mark">●</span>
          <span className="ot-sticky-bar-brand-name">OverTaxed IL</span>
        </Link>

        <form className="ot-sticky-bar-form" onSubmit={handleSubmit}>
          {loading && <CheckWaiting onCancel={() => {
            requestSeq.current += 1; cancel(); setInlineError("");
            window.dispatchEvent(new CustomEvent("ot:free-check-intent", { detail: { surface: "sticky" } }));
          }} />}
          <input
            type="text"
            className="ot-sticky-bar-input"
            placeholder="123 S Sample Ave, La Grange IL"
            value={addr}
            onChange={(e) => {
              requestSeq.current += 1;
              cancel();
              setInlineError("");
              setAddr(e.target.value);
              window.dispatchEvent(new CustomEvent("ot:free-check-intent", { detail: { surface: "sticky" } }));
            }}
            aria-label="Property address"
            autoComplete="street-address"
          />
          <button
            type="submit"
            className="ot-cta ot-cta-sm ot-sticky-bar-cta"
            disabled={loading}
          >
            {loading ? "Checking…" : "Check my assessment"}
          </button>
        </form>

        <Link
          href="/deadlines"
          className="ot-sticky-bar-pill"
          title="See all township deadlines"
        >
          <span className="ot-sticky-bar-pill-dot" aria-hidden="true" />
          <strong>Schedule</strong>
          &nbsp;updates
        </Link>
      </div>
      {inlineError && (
        <div className="ot-sticky-bar-error" role="alert">
          {inlineError}
        </div>
      )}
    </div>
  );
}
