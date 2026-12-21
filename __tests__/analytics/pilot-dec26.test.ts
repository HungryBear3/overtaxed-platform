/** @jest-environment jsdom */
import { governedPageLocation, pilotPageHref } from "@/lib/analytics/ga4"
const urls = [
  "https://www.overtaxed-il.com/?utm_source=tiktok&utm_medium=organic_video&utm_campaign=ot_202612_market_assessed_tax_bill&utm_content=OT-02_hookA",
  "https://www.overtaxed-il.com/?utm_source=instagram&utm_medium=organic_video&utm_campaign=ot_202612_market_assessed_tax_bill&utm_content=OT-02_hookA",
  "https://www.overtaxed-il.com/?utm_source=youtube&utm_medium=organic_video&utm_campaign=ot_202612_market_assessed_tax_bill&utm_content=OT-02_hookA",
  "https://www.overtaxed-il.com/?utm_source=facebook&utm_medium=organic_video&utm_campaign=ot_202612_market_assessed_tax_bill&utm_content=OT-02_hookA",
  "https://www.overtaxed-il.com/?utm_source=tiktok&utm_medium=organic_video&utm_campaign=ot_202612_market_assessed_tax_bill&utm_content=OT-02_hookB",
  "https://www.overtaxed-il.com/?utm_source=instagram&utm_medium=organic_video&utm_campaign=ot_202612_market_assessed_tax_bill&utm_content=OT-02_hookB",
  "https://www.overtaxed-il.com/?utm_source=youtube&utm_medium=organic_video&utm_campaign=ot_202612_market_assessed_tax_bill&utm_content=OT-02_hookB",
  "https://www.overtaxed-il.com/?utm_source=facebook&utm_medium=organic_video&utm_campaign=ot_202612_market_assessed_tax_bill&utm_content=OT-02_hookB",
  "https://www.overtaxed-il.com/?utm_source=tiktok&utm_medium=organic_video&utm_campaign=ot_202612_same_block_different_assessments&utm_content=OT-06_hookA",
  "https://www.overtaxed-il.com/?utm_source=instagram&utm_medium=organic_video&utm_campaign=ot_202612_same_block_different_assessments&utm_content=OT-06_hookA",
  "https://www.overtaxed-il.com/?utm_source=youtube&utm_medium=organic_video&utm_campaign=ot_202612_same_block_different_assessments&utm_content=OT-06_hookA",
  "https://www.overtaxed-il.com/?utm_source=facebook&utm_medium=organic_video&utm_campaign=ot_202612_same_block_different_assessments&utm_content=OT-06_hookA",
  "https://www.overtaxed-il.com/?utm_source=tiktok&utm_medium=organic_video&utm_campaign=ot_202612_same_block_different_assessments&utm_content=OT-06_hookB",
  "https://www.overtaxed-il.com/?utm_source=instagram&utm_medium=organic_video&utm_campaign=ot_202612_same_block_different_assessments&utm_content=OT-06_hookB",
  "https://www.overtaxed-il.com/?utm_source=youtube&utm_medium=organic_video&utm_campaign=ot_202612_same_block_different_assessments&utm_content=OT-06_hookB",
  "https://www.overtaxed-il.com/?utm_source=facebook&utm_medium=organic_video&utm_campaign=ot_202612_same_block_different_assessments&utm_content=OT-06_hookB",
  "https://www.overtaxed-il.com/?utm_source=tiktok&utm_medium=organic_video&utm_campaign=ot_202612_neighbor_lower_does_it_prove&utm_content=OT-16_hookA",
  "https://www.overtaxed-il.com/?utm_source=instagram&utm_medium=organic_video&utm_campaign=ot_202612_neighbor_lower_does_it_prove&utm_content=OT-16_hookA",
  "https://www.overtaxed-il.com/?utm_source=youtube&utm_medium=organic_video&utm_campaign=ot_202612_neighbor_lower_does_it_prove&utm_content=OT-16_hookA",
  "https://www.overtaxed-il.com/?utm_source=facebook&utm_medium=organic_video&utm_campaign=ot_202612_neighbor_lower_does_it_prove&utm_content=OT-16_hookA",
  "https://www.overtaxed-il.com/?utm_source=tiktok&utm_medium=organic_video&utm_campaign=ot_202612_neighbor_lower_does_it_prove&utm_content=OT-16_hookB",
  "https://www.overtaxed-il.com/?utm_source=instagram&utm_medium=organic_video&utm_campaign=ot_202612_neighbor_lower_does_it_prove&utm_content=OT-16_hookB",
  "https://www.overtaxed-il.com/?utm_source=youtube&utm_medium=organic_video&utm_campaign=ot_202612_neighbor_lower_does_it_prove&utm_content=OT-16_hookB",
  "https://www.overtaxed-il.com/?utm_source=facebook&utm_medium=organic_video&utm_campaign=ot_202612_neighbor_lower_does_it_prove&utm_content=OT-16_hookB",
  "https://www.overtaxed-il.com/?utm_source=tiktok&utm_medium=organic_video&utm_campaign=ot_202612_comparable_or_not_three_rounds&utm_content=OT-23_hookA",
  "https://www.overtaxed-il.com/?utm_source=instagram&utm_medium=organic_video&utm_campaign=ot_202612_comparable_or_not_three_rounds&utm_content=OT-23_hookA",
  "https://www.overtaxed-il.com/?utm_source=youtube&utm_medium=organic_video&utm_campaign=ot_202612_comparable_or_not_three_rounds&utm_content=OT-23_hookA",
  "https://www.overtaxed-il.com/?utm_source=facebook&utm_medium=organic_video&utm_campaign=ot_202612_comparable_or_not_three_rounds&utm_content=OT-23_hookA",
  "https://www.overtaxed-il.com/?utm_source=tiktok&utm_medium=organic_video&utm_campaign=ot_202612_comparable_or_not_three_rounds&utm_content=OT-23_hookB",
  "https://www.overtaxed-il.com/?utm_source=instagram&utm_medium=organic_video&utm_campaign=ot_202612_comparable_or_not_three_rounds&utm_content=OT-23_hookB",
  "https://www.overtaxed-il.com/?utm_source=youtube&utm_medium=organic_video&utm_campaign=ot_202612_comparable_or_not_three_rounds&utm_content=OT-23_hookB",
  "https://www.overtaxed-il.com/?utm_source=facebook&utm_medium=organic_video&utm_campaign=ot_202612_comparable_or_not_three_rounds&utm_content=OT-23_hookB"
]
const check = "https://www.overtaxed-il.com/check"
const page = (url: string) => governedPageLocation(pilotPageHref(url))
test.each(urls)("preserve %s", url => {
  expect(page(url + "&utm_term=private")).toBe(url)
  expect(page(check + "?address=private")).toBe(url.replace("/?", "/check?"))
  expect(page(check + "?utm_source=bing")).toBe(check + "?utm_source=bing")
  expect(page(check)).toBe(check)
})
test("drop ambiguous and mismatched tags and stale storage", () => {
  for (const u of [urls[0] + "&utm_source=facebook", urls[0].replace("OT-02","OT-06"), urls[0].replace("hookA","private")]) {
    expect(page(u)).not.toContain("utm_campaign")
    expect(page(check)).toBe(check)
  }
  sessionStorage.setItem("ot.pilot.dec26",JSON.stringify([0,new URL(urls[0]).search]))
  expect(page(check)).toBe(check)
})
