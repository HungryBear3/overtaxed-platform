import { FreeCheckFormWrapper } from "@/components/check/FreeCheckFormWrapper"
import { SiteHeader, SiteFooter } from "@/components/ot-design/SiteChrome"
import { neutralReportCopyEnabled } from "@/lib/copy/neutral-report"
import "../ot-design.css"

const CHECK_TITLE = "Free Cook County Property Check"
const CHECK_DESCRIPTION = "See how your Cook County assessed value compares with comparable properties on the public record. Free check — no signup. Built around Cook County Assessor public records."
const CHECK_URL = "https://www.overtaxed-il.com/check"

export const metadata = {
  title: CHECK_TITLE,
  description: CHECK_DESCRIPTION,
  alternates: { canonical: CHECK_URL },
  openGraph: { title: CHECK_TITLE, description: CHECK_DESCRIPTION, url: CHECK_URL, siteName: "OverTaxed IL", type: "website", images: [{ url: "/opengraph-image", alt: "OverTaxed IL" }] },
  twitter: { card: "summary", title: CHECK_TITLE, description: CHECK_DESCRIPTION, images: ["/opengraph-image"] },
}

// Read the flag per request, as checkout does. A static page would freeze the
// build-time value and could name a different product than checkout sells.
export const dynamic = "force-dynamic"

export default function CheckPage() {
  return (
    <div className="ot-root">
      <SiteHeader />

      <main className="max-w-2xl mx-auto px-4 sm:px-6 lg:px-8 py-10 bg-white">
        <div className="mb-8">
          <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-green-100 text-green-800 text-sm font-medium mb-4">
            Free · No signup required
          </div>
          <h1 className="text-3xl font-bold text-gray-900 mb-2">
            Free Cook County Property Check
          </h1>
          <p className="text-lg text-gray-600">
            Enter your PIN or address. We&apos;ll compare your assessed value with
            comparable properties on the public record, and show your township&apos;s
            appeal-window status where we have verified it. No account, no card.
          </p>
        </div>

        <FreeCheckFormWrapper neutralReport={neutralReportCopyEnabled()} />

        <div className="mt-12 pt-8 border-t border-gray-200">
          <p className="text-sm text-gray-500 text-center">
            Don&apos;t know your PIN?{" "}
            <a
              href="https://www.cookcountyassessoril.gov/address-search"
              target="_blank"
              rel="noopener noreferrer"
              className="text-blue-600 hover:underline"
            >
              Look it up by address at cookcountyassessoril.gov
            </a>
            .
          </p>
          <p className="text-xs text-gray-400 text-center mt-4">
            OverTaxed IL is not a law firm and does not provide legal or tax advice. We do
            not guarantee a reduction — county decisions are final.
          </p>
        </div>
      </main>

      <SiteFooter freeCheckLanding neutralReport={neutralReportCopyEnabled()} />
    </div>
  )
}
