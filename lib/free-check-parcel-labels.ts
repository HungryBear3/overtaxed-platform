import type { AddressCandidateRecord } from './free-check-address'
import { OFFICIAL_TAX_YEAR } from './fulfillment-runtime/t2-county-gateway'

const normalize = (s:string) => s.trim().replace(/\s+/g,' ').toUpperCase()
// Enrich duplicate index labels only. Never transfer a selection or infer a qualifier.
export async function parcelLabels(input: AddressCandidateRecord[]): Promise<AddressCandidateRecord[]> {
  const pairs = input.filter(a => a.city && a.address && /^\d{14}$/.test(a.pin) && input.some(b => b.pin !== a.pin && normalize(a.city) === normalize(b.city) && normalize(a.address) === normalize(b.address)))
  if (pairs.length < 2 || pairs.length > 8 || new Set(pairs.map(x=>x.pin)).size !== pairs.length) return input
  try {
    const year=String(OFFICIAL_TAX_YEAR)
    const url=new URL('https://datacatalog.cookcountyil.gov/resource/3723-97qp.json')
    url.searchParams.set('$select','pin,year,prop_address_full,prop_address_city_name,prop_address_state')
    url.searchParams.set('$where',`year=${year} AND pin in (${pairs.map(x=>`'${x.pin}'`).join(',')})`)
    url.searchParams.set('$limit',String(pairs.length+1))
    const response=await fetch(url.toString(),{cache:'no-store',redirect:'error',credentials:'omit',signal:AbortSignal.timeout(3500)})
    if(!response.ok) return input
    const rows:unknown=await response.json()
    if(!Array.isArray(rows)||rows.length!==pairs.length)return input
    const labels=new Map<string,string>()
    for(const c of pairs){
      const matches=rows.filter(r=>r?.pin===c.pin && String(r.year)===year)
      if(matches.length!==1)return input
      const r=matches[0]
      if(r.prop_address_state!=='IL'||normalize(r.prop_address_city_name)!==normalize(c.city))return input
      const current=normalize(r.prop_address_full),original=normalize(c.address)
      if(current===original)continue
      if(current!==`${original} REAR` || !/ (AVE|ST|RD|BLVD|DR|LN|CT|PL|WAY|PKWY)$/.test(original))return input
      labels.set(c.pin,current)
    }
    return input.map(c=>labels.has(c.pin)?{...c,address:labels.get(c.pin)!}:c)
  }catch{return input} // loss of enrichment never relaxes record corroboration
}
