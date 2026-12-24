import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { MAX_ARTIFACT_BYTES, parseStrictInstant } from "./validation";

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
    .join("");  const pdf = await PDFDocument.create({ updateMetadata: false })
  pdf.setCreationDate(new Date(instant)); pdf.setModificationDate(new Date(instant))
  pdf.setTitle(presentation.title ?? 'Your property report'); pdf.setProducer('OverTaxed IL')
  const body = await pdf.embedFont(StandardFonts.Helvetica)
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold)
  const serif = await pdf.embedFont(StandardFonts.TimesRomanBold)
  const ink = rgb(.09,.21,.24), accent = rgb(.05,.37,.34), paper = rgb(.986,.975,.945)
  function sheet(){
    if(pdf.getPageCount() >= 100) throw new Error('PDF_INPUT_INVALID')
    const p=pdf.addPage([612,792])
    p.drawRectangle({x:0,y:698,width:612,height:94,color:paper})
    p.drawRectangle({x:46,y:718,width:4,height:50,color:accent})
    p.drawText(presentation.heading ?? 'OVERTAXED IL',{x:62,y:758,font:bold,size:9,color:accent})
    p.drawText('Your property report',{x:61,y:722,font:serif,size:26,color:ink})
    p.drawText(presentation.disclaimer ?? 'Records only.',{x:46,y:37,font:body,size:8,color:ink})
    p.drawText('Unicode and literal backslashes use escaped notation.',{x:46,y:24,font:body,size:7,color:ink})
    return p
  }
  let page=sheet(),y=674, appendix=false
  for(const line of printable.split('\n')) {
    if(!line) {y-=5;continue}
    const section=/^[1-6]\. [A-Z]/.test(line) || line==='HOW TO READ THIS REPORT'
    if(line==='5. SOURCE RECEIPTS') appendix=true
    const highlight=/^(Match \d+ of |Assessed total |No matching properties)/.test(line)
    const font=section || highlight ? bold : body
    const size=section?11:appendix?8.5:10
    const step=size+3
    const rows:string[]=[]
    let row='',width=0
    for(const token of line.match(/\S+| +/g) ?? []) {
      if(line.startsWith('Match ') && token.startsWith('$') && row && !row.includes('$')) {
        rows.push(row);row='';width=0
      }
      const tw=font.widthOfTextAtSize(token,size)
      if(width+tw>506 && row){ rows.push(row);row='';width=0 }
      if(tw<=506){row+=token;width+=tw;continue}
      for(const ch of token){
        const cw=font.widthOfTextAtSize(ch,size)
        if(width+cw>506){rows.push(row);row='';width=0}
        row+=ch;width+=cw
      }
    }
    if(row)rows.push(row)
    if(y-Math.min(610,rows.length*step+(section?32:0))<52){page=sheet();y=674}
    if(section)y-=5
    for(const value of rows){
      if(y<60){page=sheet();y=674}
      if(section || highlight) page.drawRectangle({x:46,y:y-4,width:520,height:step+3,color:section?accent:paper})
      page.drawText(value,{x:53,y,size,font,color:section?rgb(1,1,1):ink})
      y-=step
    }
    if(section || highlight)y-=5
  }
  pdf.getPages().forEach((p,i)=>p.drawText(`Page ${i+1} of ${pdf.getPageCount()}`,{x:500,y:36,size:9,font:bold,color:accent}))
  const bytes=Buffer.from(await pdf.save({useObjectStreams:false,addDefaultPage:false}))
  if(bytes.length>MAX_ARTIFACT_BYTES)throw new Error('PDF_INPUT_INVALID')
  return bytes
}
