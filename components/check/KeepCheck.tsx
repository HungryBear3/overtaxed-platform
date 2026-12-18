'use client'
import { useEffect, useState } from 'react'
import type { FreeComparisonBrief } from '@/lib/free-check-comparison-contract'

const calendar='https://www.cookcountyassessoril.gov/assessment-calendar-and-deadlines'
const gather=['Dated photos of the property and any damage.', 'Notes on condition issues, when they started and repair estimates.', 'A recent appraisal, if you already have one.']
function localDate(){const d=new Date();return [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-')}
export function calendarFile(day:string){
  if(!/^\d{4}-\d{2}-\d{2}$/.test(day)||new Date(day+'T00:00:00Z').toISOString().slice(0,10)!==day)throw Error('invalid date')
  const stamp=new Date().toISOString().replace(/[-:]/g,'').slice(0,15)+'Z'
  return ['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//OverTaxed IL//Personal reminder//EN','BEGIN:VEVENT',`UID:check-calendar-${day}@overtaxed-il.com`,`DTSTAMP:${stamp}`,`DTSTART;VALUE=DATE:${day.replace(/-/g,'')}`,'SUMMARY:Check the Cook County township appeal calendar','DESCRIPTION:Personal reminder only - not a filing deadline.',`URL:${calendar}`,'BEGIN:VALARM','ACTION:DISPLAY','TRIGGER:PT9H','DESCRIPTION:Check the county calendar','END:VALARM','END:VEVENT','END:VCALENDAR',''].join('\r\n')
}
function download(file:File){
  const a=document.createElement('a');const url=URL.createObjectURL(file)
  try{a.download=file.name;a.href=url;document.body.appendChild(a);a.click()}
  finally{a.remove();setTimeout(()=>URL.revokeObjectURL(url),30000)}
}
export function KeepCheck({brief,shortfall,provenance,pins=[]}:{brief:FreeComparisonBrief|null;shortfall:boolean;provenance?:string|null;pins?:string[]}){
 const [day,setDay]=useState(''),[message,setMessage]=useState(''),[share,setShare]=useState(false)
 const report=()=>new File([['OverTaxed IL | Free assessment check',`Saved on ${localDate()} • Snapshot only, not a current filing date.`,...(brief?[brief.subjectTotal,brief.subject,brief.median,brief.difference,brief.adequacy,brief.adequacyGloss,provenance,...pins.filter(x=>/^\d{2}-\d{2}-\d{3}-\d{3}-\d{4}$/.test(x)).map(x=>'Comparable PIN: '+x)]:[shortfall?'Fewer than 3 properties met the comparison rules.':'Comparison unavailable.','What to gather:',...gather]),'Source: Cook County Open Data — https://datacatalog.cookcountyil.gov/','Check official appeal dates now:',calendar].filter(Boolean).join('\n')],'assessment-check.txt',{type:'text/plain'})
 useEffect(()=>{try{setShare(typeof navigator.share==='function' && !!navigator.canShare?.({files:[new File(['check'],'assessment-check.txt',{type:'text/plain'})]}))}catch{setShare(false)}},[])
 function save(reminder=false){try{
   if(reminder && (!day||day<localDate())){setMessage('Choose today or a future date.');return}
   download(reminder?new File([calendarFile(day)],'check-county-calendar.ics',{type:'text/calendar'}):report())
   setMessage(reminder?'Open the downloaded file in your calendar to add the reminder.':'Download requested. Keep your copy private.')
 }catch{setMessage('Unable to download. Use your browser’s print or save option.')}}
 const style={minHeight:44,padding:'9px 12px',border:'1px solid currentColor',borderRadius:8,fontWeight:600} as const
 return <section aria-label="Keep your free check" style={{margin:'16px 0',textAlign:'left',padding:16,borderRadius:12,background:'#f3f7fa',color:'#18334a',fontSize:15,lineHeight:1.55}}>
  {!brief && <><strong>What to gather</strong><ul style={{listStyle:'disc',paddingLeft:20}}>{gather.map(x=><li key={x}>{x}</li>)}</ul><p>Keep these for your own records. No upload is needed.</p></>}
  <div style={{display:'flex',flexWrap:'wrap',gap:8,margin:'12px 0'}}>
   <button type="button" style={style} onClick={()=>save()}>{brief?'Save free comparison':'Save checklist'}</button>
   {share&&<button type="button" style={style} onClick={async()=>{try{await navigator.share({files:[report()]})}catch{setMessage('Sharing did not finish. You can download a copy instead.')}}}>Share or email a copy</button>}
  </div>
  <a href={calendar} target="_blank" rel="noopener noreferrer" style={{textDecoration:'underline'}}>Check township dates with Cook County now</a>
  <p>Pick a day to check again. This is your personal reminder, not an official deadline or an automatic opening alert.</p>
  <div style={{display:'flex',flexWrap:'wrap',gap:8,marginTop:8}}>
    <input type="date" aria-label="Day to check the county calendar" value={day} onChange={e=>setDay(e.target.value)} style={{minWidth:0,maxWidth:'100%',fontSize:16}}/>
    <button type="button" style={style} disabled={!day} onClick={()=>save(true)}>Add calendar reminder</button>
  </div>
  <span role="status">{message}</span>
 </section>
}
