import PricingPageClient from "@/components/ot-design/PricingPageClient"
import { neutralReportCopyEnabled } from "@/lib/copy/neutral-report"
import "../ot-design.css"

export const dynamic = "force-dynamic"

export default function PricingPage() {
  return <PricingPageClient neutralReport={neutralReportCopyEnabled()} />
}
