import type { Metadata } from "next";
import Link from "next/link";
import { SiteHeader, SiteFooter } from "@/components/ot-design/SiteChrome";
import { CC_10, CC_12 } from "@/lib/copy/canonical";
import { NEUTRAL_REPORT_LIMITS, NEUTRAL_REPORT_NAME, NEUTRAL_REPORT_PRICE, NEUTRAL_REPORT_QA, NEUTRAL_REPORT_SUMMARY, neutralReportCopyEnabled } from "@/lib/copy/neutral-report";
import "../ot-design.css";

/**
 * The packet is an Assessor-stage product.
 *
 * Every "Board of Review" on this page described it as a Board product — Board
 * filing instructions in the description, a "Board of Review filing guide" in
 * the contents list, the Board's process in the scope note. That is the one
 * stage Board Rule 1 closes to us, so the mentions are corrected to the
 * Assessor rather than answered with CC-11: a disclosure explaining why we
 * cannot do the thing the page says we do is not a fix for the page.
 */
const legacyMetadata = {
  title: "DIY Cook County Appeal Packet",
  description:
    "A $69 Assessor-stage preparation packet built from public Cook County records. We prepare it; you review it, sign it, and file it with the county yourself.",
};

// Keep this page on the same request-time setting as checkout.
export const dynamic = "force-dynamic";

export function generateMetadata(): Metadata {
  if (!neutralReportCopyEnabled()) {
    const card = legacyMetadata;
    return { ...legacyMetadata, openGraph: card, twitter: { ...card, card: "summary_large_image" } };
  }
  const title = NEUTRAL_REPORT_NAME;
  const description = `${NEUTRAL_REPORT_NAME} for ${NEUTRAL_REPORT_PRICE}. ${NEUTRAL_REPORT_LIMITS}`;
  return { title, description, openGraph: { title, description }, twitter: { title, description } };
}

const neutralIncluded = [
  { title: "Official assessment records", desc: "Cook County assessment records with source details." },
  { title: "Matching properties", desc: "We organize public-record comparable properties that match the report's published filters." },
  { title: "Quality check", desc: NEUTRAL_REPORT_QA },
  { title: "Matching results", desc: "The report can include few or no matches. It does not rank properties by appeal potential." },
];

const legacyIncluded = [
  {
    title: "Comparable-property summary",
    desc: "We organize public-record comparable properties so you can review the assessed values side by side.",
  },
  {
    title: "Public-record context",
    desc: "Assessed values come from public Cook County records, which may be incomplete or out of date.",
  },
  {
    title: "You file it yourself",
    desc: "You review, sign, and file with the Assessor's Office, following its instructions.",
  },
  {
    title: "Availability and deadlines",
    desc: "A packet is not available for every property. Confirm your filing deadline with the county.",
  },
];

export default function AppealPacketPage() {
  const neutralReport = neutralReportCopyEnabled();
  const included = neutralReport ? neutralIncluded : legacyIncluded;
  return (
    <div className="ot-root">
      <SiteHeader active="offer" />
      <main className="ot-section ot-section-cream ot-legacy-page">
        <div className="ot-legacy-inner">
        <div className="ot-section-head" style={{ textAlign: "left", maxWidth: 880 }}>
          <p className="ot-eyebrow">{neutralReport ? "Cook County assessment records" : "DIY appeal packet · Cook County only"}</p>
          <h1 className="ot-h2">
            {neutralReport ? `${NEUTRAL_REPORT_NAME} — ${NEUTRAL_REPORT_PRICE}` : "A $69 packet for homeowners who want to file their own Cook County appeal."}
          </h1>
          <p className="ot-sublead">
            {neutralReport ? NEUTRAL_REPORT_SUMMARY : "OverTaxed IL prepares Assessor-stage comparable-property materials from public Cook County records. No savings promises. Not legal advice."}
          </p>
          <div className="ot-hero-actions">
            <Link href="/check" className="ot-cta ot-cta-primary">
              Start with a free check <span className="ot-cta-arrow">→</span>
            </Link>
            <Link href="/pricing" className="ot-cta ot-cta-secondary">
              Compare pricing
            </Link>
          </div>
        </div>

        <section className="ot-feature-strip" aria-label="What to know">
          {included.map((item) => (
            <div key={item.title} className="ot-feature">
              <div className="ot-feature-kicker">What to know</div>
              <strong>{item.title}</strong>
              <span>{item.desc}</span>
            </div>
          ))}
        </section>

        <section className="ot-method-panel" style={{ marginTop: 28 }}>
          <div>
            <p className="ot-eyebrow">What this covers</p>
            <h2 className="ot-h3">Cook County only.</h2>
            <p>
              {neutralReport ? "This report covers Cook County only. Buying it does not start or file an appeal." : "This packet is for the Cook County Assessor stage only. We do not offer a packet for other Illinois counties."}
            </p>
          </div>
          <div className="ot-method-card">
            <strong>Flat fee</strong>
            {/* The refund sentence here promised a procedural refund "if an
                OverTaxed IL filing error causes the county to reject the
                filing" — a promise about a filing we do not make, conditioned
                on an error we cannot commit. It is also an owner policy term
                (OD-5, unsigned), so it is removed rather than reworded: the
                published refund rule lives in the Terms, and restating it here
                is how two copies drift apart. */}
            <p>{neutralReport ? `${NEUTRAL_REPORT_PRICE} one-time.` : CC_10}</p>
            <p style={{ marginTop: 10 }}>{neutralReport ? NEUTRAL_REPORT_LIMITS : CC_12}</p>
          </div>
        </section>
        </div>
      </main>
      <SiteFooter neutralReport={neutralReport} />
    </div>
  );
}