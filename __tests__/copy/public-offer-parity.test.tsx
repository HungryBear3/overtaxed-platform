import { renderToStaticMarkup } from "react-dom/server"
import * as packet from "@/app/appeal-packet/page"
import * as pricing from "@/app/pricing/page"
import * as terms from "@/app/terms/page"
import * as refunds from "@/app/refunds/page"
import { generateMetadata as homeMeta } from "@/app/page"
import { generateMetadata as priceMeta } from "@/app/pricing/layout"
import { NEUTRAL_REPORT_NAME } from "@/lib/copy/neutral-report"
import { CC_10 } from "@/lib/copy/canonical"

jest.mock("next/navigation", () => ({ useRouter: () => ({ push: jest.fn() }), usePathname: () => "/appeal-packet" }))
jest.mock("@/lib/marketing/preview-gate-client", () => ({ isClientPreviewStubMode: () => false }))

const flag = "OT_NEUTRAL_REPORT_CHECKOUT_ENABLED"
const original = process.env[flag]
afterEach(() => {
  if (original === undefined) delete process.env[flag]
  else process.env[flag] = original
})

it.each(Object.entries({packet, pricing, terms, refunds}))("%s evaluates the offer per request", (_, route) => {
  expect(route.dynamic).toBe("force-dynamic")
})

it.each(["false", "1", "true"])("packet and pricing match the selected product: %s", value => {
  process.env[flag] = value
  const neutral = value === "true"
  const html = renderToStaticMarkup(packet.default()).replaceAll("&amp;", "&")
  expect(html).toContain("/check")
  expect(html).toContain("/pricing")
  expect(html).toContain("public-record comparable properties")
  expect(html).not.toMatch(/filing-ready|deadline and evidence checklist|Assessor filing guide/i)
  expect(html.includes(NEUTRAL_REPORT_NAME)).toBe(neutral)
  expect(html.includes(CC_10)).toBe(!neutral)
  if (neutral) expect(html).not.toMatch(/DIY Appeal Packet|preparation service/i)
  expect(renderToStaticMarkup(pricing.default()).replaceAll("&amp;", "&").includes(NEUTRAL_REPORT_NAME)).toBe(neutral)
})

it("describes the free comparison without promising an answer or unconditional sale", () => {
  delete process.env[flag]
  expect(homeMeta().description).not.toMatch(/tells you if/i)
  expect(priceMeta().description).not.toMatch(/only paid offer/i)
})

it.each(["false", "true"])("metadata follows the same server setting: %s", value => {
  process.env[flag] = value
  for (const meta of [homeMeta(), priceMeta(), packet.generateMetadata()]) {
    expect(meta.description).not.toMatch(/tells you if|filing instructions|only paid offer/i)
    expect(meta.description?.includes(NEUTRAL_REPORT_NAME)).toBe(value === "true")
    expect(meta.openGraph?.description).toBe(meta.description)
    expect(meta.twitter?.description).toBe(meta.description)
  }
})
