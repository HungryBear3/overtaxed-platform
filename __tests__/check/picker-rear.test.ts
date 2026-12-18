import {parseFreeCheckAddress as parse, rankAddressCandidates as rank, resolveAddressCandidates as resolve, recordCorroboratesAddress as corroborates} from '@/lib/free-check-address'
// Synthetic PINs reproduce the verified two-parcel shape; no live data requests.
const rear = {pin:'20111110010000', address:'5046 S GREENWOOD AVE REAR', city:'CHICAGO', zip:'60615'}
const front = {...rear, pin:'20111110020000', address:'5046 S GREENWOOD AVE'}
const input = parse(front.address, front.city)
const selectedRear = () => rank(input, [rear])[0]
it('models REAR separately and preserves display and query identity', () => {
  const p = parse(rear.address, rear.city)
  expect(p).toMatchObject({streetName:'GREENWOOD',suffix:'AVE',locationQualifier:'REAR'})
  expect(p.street).toBe(rear.address)
  expect(p.streetDisplay).toBe(rear.address)
})
it('offers both parcels without merging or automatic selection', () => {
  const r = resolve(input,[rear,front])
  expect(r.kind).toBe('ambiguous')
  if(r.kind !== 'none') expect(r.selectable.map(c=>c.pin).sort()).toEqual([rear.pin,front.pin])
})
it('even one REAR candidate requires explicit selection', () => {
  expect(resolve(parse(rear.address, rear.city),[rear]).kind).toBe('ambiguous')
})
it('selected locality cannot drift when input omits city', () => {
  expect(corroborates(parse(front.address),selectedRear(),rear.pin,rear.address,'EVANSTON')).toBe(false)
})
it('qualified input cannot select unqualified index evidence', () => {
  expect(resolve(parse(rear.address, rear.city),[front]).kind).toBe('none')
})
it('matching explicitly qualified evidence can corroborate', () => {
  expect(corroborates(input,selectedRear(),rear.pin,rear.address,rear.city)).toBe(true)
})
it.each([
 ['missing qualifier',rear.pin,front.address,'CHICAGO'],
 ['changed qualifier',rear.pin,'5046 S GREENWOOD AVE FRONT','CHICAGO'],
 ['unrelated tail',rear.pin,'5046 S GREENWOOD AVE GARDEN','CHICAGO'],
 ['wrong PIN',front.pin,rear.address,'CHICAGO'],
 ['direction',rear.pin,'5046 N GREENWOOD AVE REAR','CHICAGO'],
 ['missing direction',rear.pin,'5046 GREENWOOD AVE REAR','CHICAGO'],
 ['city',rear.pin,rear.address,'EVANSTON'],
 ['missing city',rear.pin,rear.address,''],
])('refuses %s',(_label,pin,address,city)=>{
  expect(selectedRear()).toBeDefined()
  expect(corroborates(input,selectedRear(),pin,address,city)).toBe(false)
})
it('unqualified index selection cannot corroborate REAR',()=>{
  const chosen=rank(input,[{...rear,address:front.address}])[0]
  expect(corroborates(input,chosen,rear.pin,rear.address,rear.city)).toBe(false)
})
it('preserves an explicit unit alongside REAR',()=>{
  const address=rear.address+' UNIT 2'
  const p=parse(address,'CHICAGO'); const chosen=rank(p,[{...rear,address}])[0]
  expect(p.unit).toBe('2')
  expect(p.locationQualifier).toBe('REAR')
  expect(corroborates(p,chosen,rear.pin,address,'CHICAGO')).toBe(true)
  expect(corroborates(p,chosen,rear.pin,rear.address+' UNIT 3','CHICAGO')).toBe(false)
})
it.each(['5046 S REAR AVE','5046 S GREENWOOD REAR','5046 S GREENWOOD AVE GARDEN'])('does not guess qualifier in %s',address=>{
 expect(parse(address).locationQualifier).toBeNull()
})
