/** @jest-environment node */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { constants, inflateSync } from 'node:zlib'
import { PDFArray, PDFDocument, StandardFonts } from 'pdf-lib'
import type { PDFRawStream } from 'pdf-lib'
import { renderDeterministicTextPdf } from '@/lib/fulfillment/neutral-report-pdf'

// Fictional text in the producer's grammar. This qualifies the renderer only.
const AT = '2026-09-15T15:00:00.000Z'
const PIN = '00000000000000', ADDRESS = '100 SAMPLE ST, Exampleville'
const FIGURE = '$30,000 / 1,200 sq ft = $25.00 per sq ft'
const presentation = {
  title: 'OverTaxed IL - Assessment Records & Matching Property Report',
  heading: 'OVERTAXED IL  |  FICTIONAL SAMPLE',
  disclaimer: 'Official-record compilation only. No eligibility, valuation, savings, or filing conclusion. Not valid for filing.',
}
const matchLine = (i: number, total: number, address = `${100 + 2 * i} SAMPLE ST`) =>
  `Match ${i} of ${total}: PIN ${String(i).padStart(14, '0')} | ${address} | 1200 sq ft | Year built 1950 | $${30000 + 12 * i} / 1200 = $${(25 + i / 100).toFixed(2)} per sq ft`

function sample(matches: number, address?: (i: number) => string | undefined): string {
  const lines = [
    'Start with your home, then see which nearby records match it. We use the same rules for every property.',
    'It does not decide appeal eligibility, value property, estimate savings, recommend filing, or predict an outcome.',
    '', `Prepared: ${AT}`, '',
    'HOW TO READ THIS REPORT',
    'Check your home in section 1, the rules in section 2 and your matches in section 3.',
    'See section 4 for filing dates and sections 5-6 for sources and preparation details.',
    'Assessed value per square foot is the assessed total divided by building area. It is not a tax bill or tax rate, not a market value or sale price, and not a savings estimate.',
    'Rates are rounded half up from the original values: 2 decimals in the PDF, 4 in the CSV.',
    "A higher or lower figure than another property's does not by itself show that an assessment is right or wrong.",
    '', '1. SUBJECT PROPERTY - OFFICIAL RECORDS',
    `PIN: ${PIN}`, `Address: ${ADDRESS}`, 'Township: Sample', 'Tax year / assessment stage: 2026 / mailed',
    'Neighborhood / class / type: 12 / 203 / 1 Story', 'Building area / year built: 1,200 sq ft / 1950',
    `Assessed total / arithmetic: ${FIGURE}`,
    'Published card count: 1', 'Published tieback key PIN: not published',
    'Published tieback proration rate: not published', 'Published card proration rate: 0',
    'A published card proration of 0 can mean either zero or a missing value. The county data does not distinguish the two.',
    '', '2. MATCHING FILTER', 'How the matches were chosen:',
    'Same neighborhood, exact class and residence type, building area within 15%, and year built within 10 years.',
    'Every candidate record satisfying the filter is included. Assessed value is attached only after selection and never ranks or removes a match.',
    `Candidate records evaluated: ${matches + 1}; matching properties listed: ${matches}.`,
    '', '3. MATCHING PROPERTIES AND VISIBLE ARITHMETIC',
  ]
  for (let i = 1; i <= matches; i++) lines.push(matchLine(i, matches, address?.(i)))
  if (matches === 0) lines.push(
    'No matching properties were found.',
    'No other property among the 1 candidate records evaluated met every part of the filter in section 2.',
    'This is the complete filter result, not a missing section. It does not show that the assessment is right or wrong.',
  )
  lines.push('', 'No median, relative gap, merits threshold, or conclusion is applied.', '',
    '4. OFFICIAL FILING WINDOW', 'Status: open; last filing date: 2026-09-24',
    'Records only. No appeal is filed with this purchase.',
    'Source: Fictional calendar - https://example.test/calendar', `Retrieved: ${AT}`, '', '5. SOURCE RECEIPTS')
  for (const id of ['samp-0001', 'samp-0002', 'samp-0003', 'samp-0004'])
    lines.push(`Fictional dataset (${id})`, `  https://example.test/resource/${id}.json?query=${'sample%20'.repeat(22)}`, `  retrieved ${AT}`, `  content sha256 ${'0'.repeat(64)}`)
  lines.push('', '6. PROVENANCE MANIFEST',
    'This section summarizes how the report was prepared. The fingerprints are SHA-256 values that can be used to check that the underlying records have not changed.',
    'Report producer: ot-neutral-records-report/1.0.0', 'Report template: ot-neutral-records-report-pdf-csv/1.1.1',
    `Prepared: ${AT}`, `Subject PIN: ${PIN}`, 'Matching rule: fictional-rule', `Candidate records evaluated: ${matches + 1}`,
    `Matching properties listed: ${matches}`, 'Official source receipts: 4 (listed in section 5)',
    `Candidate pool fingerprint: ${'1'.repeat(64)}`, `Property data fingerprint: ${'2'.repeat(64)}`, `Filing window fingerprint: ${'3'.repeat(64)}`)
  return lines.join('\n')
}
const mixed = () => sample(45, i => i % 9 === 0 ? `${100 + 2 * i} ${'LONG SAMPLE NAME '.repeat(9)}ST` : i === 20 ? 'X'.repeat(200) : undefined)

type Item = { page: number; text: string; font: string; size: number; x: number; y: number; right: number }
const squash = (value: string) => value.replace(/\s+/g, '')
const render = (text: string) => renderDeterministicTextPdf(text, AT, presentation)

/** Reads each drawn string with its font and position from the PDF content streams. */
async function read(bytes: Buffer) {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false })
  const metrics = await PDFDocument.create()
  const regular = await metrics.embedFont(StandardFonts.Helvetica)
  const bold = await metrics.embedFont(StandardFonts.HelveticaBold)
  const serif = await metrics.embedFont(StandardFonts.TimesRomanBold)
  const items: Item[] = []
  doc.getPages().forEach((p, page) => {
    const contents = p.node.Contents()
    const streams = contents instanceof PDFArray ? contents.asArray().map(ref => doc.context.lookup(ref)) : [contents]
    const raw = streams.map(s => inflateSync(Buffer.from((s as PDFRawStream).contents), { finishFlush: constants.Z_SYNC_FLUSH }).toString('latin1')).join('\n')
    for (const block of raw.match(/BT\s[\s\S]*?\sET/g) ?? []) {
      const tf = /\/(\S+) ([\d.]+) Tf/.exec(block)!, tm = /([-\d.]+) ([-\d.]+) Tm/.exec(block)!
      const text = Buffer.from(/<([0-9A-Fa-f]*)> Tj/.exec(block)![1], 'hex').toString('latin1')
      const font = tf[1], size = Number(tf[2]), x = Number(tm[1])
      const face = font.startsWith('Times') ? serif : font.startsWith('Helvetica-Bold') ? bold : regular
      items.push({ page, text, font, size, x, y: Number(tm[2]), right: x + face.widthOfTextAtSize(text.trimEnd(), size) })
    }
  })
  const content = items.filter(i => i.y >= 50 && i.size !== 26 && i.text !== presentation.heading)
  return { doc, items, content, pages: doc.getPageCount() }
}
function find(items: Item[], text: string): Item {
  const item = items.find(i => i.text.trim() === text)
  if (!item) throw new Error(`Not drawn as one string: ${text}`)
  return item
}
function expectInsideMargins(content: Item[]) {
  for (const item of content) {
    expect(item.y).toBeGreaterThanOrEqual(52)
    expect(item.x).toBeGreaterThanOrEqual(46)
    expect(item.right).toBeLessThanOrEqual(566)
  }
}
function expectWholeMatches(content: Item[], total: number) {
  const starts = content.map((item, i) => item.text.startsWith('Match ') ? i : -1).filter(i => i >= 0)
  expect(starts).toHaveLength(total)
  for (const start of starts) {
    const calculation = content.slice(start).find(i => i.text.startsWith('$'))!
    expect(calculation.page).toBe(content[start].page)
    expect(calculation.y).toBeLessThan(content[start].y)
  }
}

test('subject identity and key figure lead a restrained type hierarchy', async () => {
  const { content, items, pages } = await read(await render(sample(1)))
  expect(pages).toBe(2)
  const pin = find(content, PIN), address = find(content, ADDRESS), figure = find(content, FIGURE)
  const section = find(content, '1. SUBJECT PROPERTY - OFFICIAL RECORDS'), appendix = find(content, '5. SOURCE RECEIPTS')
  const ordinary = find(content, 'Township: Sample')
  for (const item of [pin, address, figure, section, appendix]) expect(item.font).toMatch(/^Helvetica-Bold/)
  expect(ordinary.font).not.toMatch(/Bold/)
  expect(address.size).toBeGreaterThan(section.size)
  expect(section.size).toBeGreaterThan(appendix.size)
  expect(appendix.size).toBeGreaterThan(ordinary.size)
  for (const item of [pin, figure]) expect(item.size).toBeGreaterThanOrEqual(12)
  expect(items.find(i => i.size === 26)!.text).toBe('Your property report')
  const label = find(content, 'Address:')
  expect(label.y).toBe(address.y)
  expect(label.right).toBeLessThan(address.x)
  expect(pin.x).toBe(address.x)
  expect([section.page, pin.page, address.page]).toEqual([0, 0, 0])
  expect(section.y).toBeGreaterThan(pin.y)
  expect(pin.y).toBeGreaterThan(address.y)
  const calculation = find(content, '$30012 / 1200 = $25.01 per sq ft'), facts = find(content, '1200 sq ft | Year built 1950 |')
  expect(calculation.y).toBe(facts.y)
  expect(calculation.font).toMatch(/^Helvetica-Bold/)
  expect(calculation.size).toBeGreaterThan(facts.size)
})

test('only page one carries the cover banner; every page keeps its notices', async () => {
  const { doc, items, content, pages } = await read(await render(mixed()))
  expect(pages).toBeGreaterThan(2)
  expect(doc.getTitle()).toBe(presentation.title)
  expect(items.filter(i => i.size === 26).map(i => i.page)).toEqual([0])
  for (let page = 0; page < pages; page++) {
    const drawn = items.filter(i => i.page === page), first = content.find(i => i.page === page)!
    if (page) expect(first.y).toBeGreaterThan(720)
    expect(first.y).toBeLessThan(find(drawn, presentation.heading).y)
    expect(find(drawn, presentation.disclaimer).right).toBeLessThan(500)
    find(drawn, 'Unicode and literal backslashes use escaped notation.')
    find(drawn, `Page ${page + 1} of ${pages}`)
  }
})

test.each([0, 1, 45])('%i matches keep all text in order with deterministic bytes', async matches => {
  const text = sample(matches), bytes = await render(text)
  expect(bytes.equals(await render(text))).toBe(true)
  const { content } = await read(bytes)
  expect(squash(content.map(i => i.text).join(''))).toBe(squash(text))
  expectInsideMargins(content)
  expectWholeMatches(content, matches)
})

test('long tokens, long addresses and escaped characters stay complete and inside the margins', async () => {
  const text = ['1. SUBJECT PROPERTY - OFFICIAL RECORDS', `Address: ${'B'.repeat(300)}`, `  ${'u'.repeat(1500)}`, 'caf\u00e9 \\ end',
    matchLine(1, 1, 'C'.repeat(256))].join('\n')
  const { content } = await read(await render(text))
  expect(squash(content.map(i => i.text).join(''))).toBe(squash(text.replace('\\', '\\\\').replace('\u00e9', '\\u{e9}')))
  expectInsideMargins(content)
  expectWholeMatches(content, 1)
  const giant = 'Z'.repeat(12000), flowed = await read(await render(`2. MATCHING FILTER\n${giant}`))
  expect(flowed.pages).toBeGreaterThan(1)
  expect(flowed.content[1].page).toBe(0)
  expect(flowed.content.slice(1).map(i => i.text).join('')).toBe(giant)
  expectInsideMargins(flowed.content)
})

test('trailing blank lines never add a page', async () => {
  const text = sample(1), plain = await read(await render(text))
  const padded = await read(await render(text + '\n'.repeat(400) + '   \n'.repeat(100)))
  expect(padded.pages).toBe(plain.pages)
  for (let page = 0; page < padded.pages; page++) expect(padded.content.some(i => i.page === page)).toBe(true)
})

test('a heading moves with its whole following paragraph at the page boundary', async () => {
  const seen = new Set<number>()
  for (let count = 40; count <= 50; count++) {
    const filler = Array.from({ length: count }, (_, i) => `Line ${i}`).join('\n')
    const { content } = await read(await render(`${filler}\n\n2. MATCHING FILTER\n\n${'word '.repeat(80).trim()}`))
    const at = content.findIndex(i => i.text === '2. MATCHING FILTER')
    const following = content.slice(at + 1)
    expect(following.length).toBeGreaterThan(2)
    for (const item of following) expect(item.page).toBe(content[at].page)
    seen.add(content[at].page)
  }
  expect(Array.from(seen).sort()).toEqual([0, 1])
})

test('a match is never split from its calculation as the page boundary shifts', async () => {
  for (let shift = 0; shift < 4; shift++) {
    const lines = Array.from({ length: shift }, (_, i) => `Line ${i}`)
    for (let i = 1; i <= 30; i++) lines.push(matchLine(i, 30))
    const { content, pages } = await read(await render(lines.join('\n')))
    expect(pages).toBeGreaterThan(1)
    expectWholeMatches(content, 30)
  }
})

test('presentation defaults and input refusals are unchanged', async () => {
  const { doc, items } = await read(await renderDeterministicTextPdf('Hello', AT))
  expect(doc.getTitle()).toBe('Your property report')
  for (const text of ['OVERTAXED IL', 'Your property report', 'Records only.', 'Hello', 'Page 1 of 1']) find(items, text)
  await expect(renderDeterministicTextPdf(' \n ', AT)).rejects.toThrow('PDF_INPUT_INVALID')
  await expect(renderDeterministicTextPdf('Hello', '2026-09-15')).rejects.toThrow('PDF_INPUT_INVALID')
})

const proofDir = process.env.OT_PDF_PROOF_DIR
;(proofDir ? test : test.skip)('exports fictional samples for visual review', async () => {
  mkdirSync(proofDir!, { recursive: true })
  for (const [name, text] of [['one-match', sample(1)], ['zero-match', sample(0)], ['mixed-multipage', mixed()]]) {
    const bytes = await render(text)
    expect(bytes.subarray(0, 4).toString()).toBe('%PDF')
    writeFileSync(join(proofDir!, `${name}.txt`), text)
    writeFileSync(join(proofDir!, `${name}.pdf`), bytes)
  }
})
