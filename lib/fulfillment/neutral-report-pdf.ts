import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import type { PDFFont } from "pdf-lib";
import { MAX_ARTIFACT_BYTES, parseStrictInstant } from "./validation";

const COVER_TOP = 702, NEXT_TOP = 746, BOTTOM = 52
const LEFT = 46, WIDTH = 520, TEXT_X = 53, TEXT_WIDTH = 506

type Color = ReturnType<typeof rgb>
/** One drawn line. `label` is small text drawn before the value on the same baseline. */
type Row = { text: string; font: PDFFont; size: number; height: number; x: number; color: Color; label?: string }
/** `gap` and `after` are outer spacing; `top` and `bottom` are padding inside the block. */
type Block = { rows: Row[]; gap: number; top: number; bottom: number; after: number; fill?: boolean; bar?: boolean; rule?: boolean; keep?: boolean }

/** Measured wrapping. Every character is kept; oversized tokens break by character. */
function wrap(text: string, font: PDFFont, size: number, max: number): string[] {
  const rows: string[] = []
  let row = '', width = 0
  for (const token of text.match(/\S+| +/g) ?? []) {
    const tw = font.widthOfTextAtSize(token, size)
    // Spaces at a line end are invisible, so they never start the next line.
    if (token[0] === ' ' && row.trim()) { row += token; width += tw; continue }
    if (width + tw > max && row.trim()) { rows.push(row); row = ''; width = 0 }
    if (width + tw <= max) { row += token; width += tw; continue }
    for (const ch of token) {
      const cw = font.widthOfTextAtSize(ch, size)
      if (width + cw > max && row) { rows.push(row); row = ''; width = 0 }
      row += ch; width += cw
    }
  }
  if (row) rows.push(row)
  return rows
}

/** Height that must fit before a block may start on the current page. */
function leadHeight(block: Block): number {
  const sum = (rows: Row[]) => rows.reduce((total, row) => total + row.height, block.top)
  const full = sum(block.rows) + block.bottom
  return full <= (block.fill ? 640 : 300) ? full : sum(block.rows.slice(0, 2))
}

/** Stable, bounded PDF serialization; no clock, data lookup or provider access. */
export async function renderDeterministicTextPdf(
  text: string,
  generatedAt: string,
  presentation: {
    title?: string;
    heading?: string;
    disclaimer?: string;
  } = {},
): Promise<Buffer> {
  const instant = parseStrictInstant(generatedAt);
  if (!text.trim() || text.length > 200000 || instant === null)
    throw new Error("PDF_INPUT_INVALID");
  // Standard PDF fonts cannot represent arbitrary Unicode. Escapes preserve
  // unsupported characters visibly instead of silently dropping/replacing them.
  const printable = Array.from(text.replace(/\r\n?/g, "\n"))
    .map((c) =>
      c === "\\"
        ? "\\\\"
        : c === "\n" || (c >= " " && c <= "~")
          ? c
          : `\\u{${c.codePointAt(0)!.toString(16)}}`,
    )
    .join("");
  const pdf = await PDFDocument.create({ updateMetadata: false })
  pdf.setCreationDate(new Date(instant)); pdf.setModificationDate(new Date(instant))
  pdf.setTitle(presentation.title ?? 'Your property report'); pdf.setProducer('OverTaxed IL')
  const body = await pdf.embedFont(StandardFonts.Helvetica)
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold)
  const serif = await pdf.embedFont(StandardFonts.TimesRomanBold)
  const ink = rgb(.09,.21,.24), accent = rgb(.05,.37,.34), paper = rgb(.986,.975,.945)

  function sheet() {
    const count = pdf.getPageCount()
    if (count >= 100) throw new Error('PDF_INPUT_INVALID')
    const p = pdf.addPage([612,792])
    const heading = presentation.heading ?? 'OVERTAXED IL'
    if (count === 0) {
      p.drawRectangle({x:0,y:712,width:612,height:80,color:paper})
      p.drawRectangle({x:LEFT,y:726,width:4,height:50,color:accent})
      p.drawText(heading,{x:62,y:765,font:bold,size:9,color:accent})
      p.drawText('Your property report',{x:61,y:732,font:serif,size:26,color:ink})
    } else {
      p.drawText(heading,{x:LEFT,y:766,font:bold,size:8,color:accent})
      p.drawRectangle({x:LEFT,y:757,width:WIDTH,height:.75,color:accent})
    }
    p.drawText(presentation.disclaimer ?? 'Records only.',{x:LEFT,y:37,font:body,size:8,color:ink})
    p.drawText('Unicode and literal backslashes use escaped notation.',{x:LEFT,y:24,font:body,size:7,color:ink})
    return p
  }

  const plain = (value: string, font: PDFFont, size: number, height = size + 3, x = TEXT_X, color: Color = ink): Row[] =>
    wrap(value, font, size, TEXT_WIDTH).map(row => ({ text: row, font, size, height, x, color }))
  const labelled = (label: string, value: string, size: number, height: number, color: Color, column = 0): Row[] => {
    const offset = Math.max(column, body.widthOfTextAtSize(label, 9) + 2)
    if (offset > 240) return plain(label + value, bold, 10)
    return wrap(value, bold, size, TEXT_WIDTH - offset).map((row, i) => ({
      text: row, font: bold, size, height, x: TEXT_X + offset, color, label: i === 0 ? label : undefined,
    }))
  }

  const blocks: Block[] = []
  let gap = 0, section = '', appendix = false
  for (const line of printable.split('\n')) {
    // Blank lines only add space before later content, so trailing ones draw nothing.
    if (!line.trim()) { gap += 5; continue }
    if (line === '5. SOURCE RECEIPTS') appendix = true
    const key = section === '1' ? /^(PIN:|Address:|Assessed total \/ arithmetic:) (.+)$/.exec(line) : null
    const match = /^(Match \d+ of \d+: .+ \|) ([\d.,]+ sq ft \| Year built \d+ \|) (\$.+)$/.exec(line)
    if (/^[1-6]\. [A-Z]/.test(line) || line === 'HOW TO READ THIS REPORT') {
      section = line[0]
      const size = appendix || section === 'H' ? 11 : 13
      blocks.push({ rows: plain(line, bold, size, size + 3, LEFT, accent), gap: gap + 4, top: 0, bottom: 2, after: 3, rule: true, keep: true })
    } else if (key && key[1] === 'PIN:') {
      blocks.push({ rows: labelled('PIN: ', key[2], 13, 17, ink, 44), gap, top: 4, bottom: 0, after: 0, fill: true, bar: true, keep: true })
    } else if (key && key[1] === 'Address:') {
      blocks.push({ rows: labelled('Address: ', key[2], 15, 19, ink, 44), gap, top: 1, bottom: 4, after: 4, fill: true, bar: true })
    } else if (key) {
      blocks.push({ rows: labelled(`${key[1]} `, key[2], 13, 17, accent), gap, top: 3, bottom: 3, after: 3, fill: true })
    } else if (match) {
      blocks.push({ rows: [...plain(match[1], bold, 10), ...labelled(`${match[2]} `, match[3], 11, 14, accent)], gap, top: 2, bottom: 2, after: 4, fill: true })
    } else if (/^(Match \d+ of |Assessed total |No matching properties)/.test(line)) {
      blocks.push({ rows: plain(line, bold, 10), gap, top: 2, bottom: 2, after: 4, fill: true })
    } else {
      blocks.push({ rows: plain(line, body, appendix ? 8.5 : 10), gap, top: 0, bottom: 0, after: 0 })
    }
    gap = 0
  }

  // A kept block needs room for itself and the start of whatever follows it.
  const need: number[] = blocks.map(leadHeight)
  for (let i = blocks.length - 2; i >= 0; i--) {
    if (!blocks[i].keep) continue
    const chained = need[i] + blocks[i].after + blocks[i + 1].gap + need[i + 1]
    if (chained <= NEXT_TOP - BOTTOM) need[i] = chained
  }

  let page = sheet(), y = COVER_TOP, fresh = true
  const turn = () => { page = sheet(); y = NEXT_TOP; fresh = true }
  blocks.forEach((block, index) => {
    if (!fresh && y - block.gap - need[index] < BOTTOM) turn()
    if (!fresh) y -= block.gap
    block.rows.forEach((row, i) => {
      const top = i === 0 ? block.top : 0
      const height = top + row.height + (i === block.rows.length - 1 ? block.bottom : 0)
      if (!fresh && y - height < BOTTOM) turn()
      if (block.fill) page.drawRectangle({x:LEFT,y:y-height,width:WIDTH,height,color:paper})
      if (block.bar) page.drawRectangle({x:LEFT,y:y-height,width:3,height,color:accent})
      const baseline = y - top - row.height + 4
      if (row.label) page.drawText(row.label,{x:TEXT_X,y:baseline,font:body,size:9,color:ink})
      page.drawText(row.text,{x:row.x,y:baseline,font:row.font,size:row.size,color:row.color})
      y -= height
      fresh = false
    })
    if (block.rule) page.drawRectangle({x:LEFT,y,width:WIDTH,height:.75,color:accent})
    y -= block.after
  })

  pdf.getPages().forEach((p,i)=>p.drawText(`Page ${i+1} of ${pdf.getPageCount()}`,{x:500,y:36,size:9,font:bold,color:accent}))
  const bytes=Buffer.from(await pdf.save({useObjectStreams:false,addDefaultPage:false}))
  if(bytes.length>MAX_ARTIFACT_BYTES)throw new Error('PDF_INPUT_INVALID')
  return bytes
}
