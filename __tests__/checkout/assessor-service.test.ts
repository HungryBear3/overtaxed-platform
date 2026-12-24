import { assessService, type ServiceReview } from "@/lib/commerce/assessor-service"
const subject = { pin:"14000000000000", ownerRef:"owner-a", year:2026, stage:"assessor" } as const
const review: ServiceReview = {
  ...subject, activeMonitoring:true, verifiedRecipient:true, reminder:"none", filing:"none",
  window:"verified-open", eligible:true, practitionerVerified:true, capacity:true,
  authorization:{...subject, valid:true}, payment:{...subject, priorServiceComplete:false, status:"settled", cents:14900, currency:"usd", recurring:false},
}
test("one filing requires manual review and never initiates billing or submission",()=>{
  expect(assessService(review)).toEqual({action:"manual-filing-review",remind:false})
  expect(assessService({...review,payment:null})).toEqual({action:"offer-one-time-149",remind:true})
})
test.each(["filed","in-flight","unknown"] as const)("reconcile filing state %s without retry", filing=>{
  expect(assessService({...review,filing})).toEqual({action:filing==="filed"?"complete":"reconcile",remind:false})
})
test("new year does not reuse either prior authorization or payment",()=>{
  const next={...review,year:2027,payment:{...review.payment!,priorServiceComplete:true}}
  expect(assessService({...next,payment:review.payment}).action).toBe("reconcile")
  expect(assessService(next)).toEqual({action:"request-new-authorization",remind:true})
  expect(assessService({...next,authorization:{...subject,year:2027,valid:true}}).action).toBe("offer-one-time-149")
})
test.each([{activeMonitoring:false},{verifiedRecipient:false},{reminder:"sent"},{reminder:"unknown"},{reminder:"in-flight"}] as const)("suppress notification %j", patch=>{
  expect(assessService({...review,payment:null,...patch}).remind).toBe(false)
})
test.each([{stage:"bor"},{window:"unverified"},{window:"closed"},{eligible:false},{practitionerVerified:false},{capacity:false}] as const)("no sale or filing %j", patch=>{
  expect(assessService({...review,...patch})).toEqual({action:"hold",remind:false})
})
test.each([{recurring:true},{cents:6900},{currency:"eur"},{status:"reversed"},{status:"unknown"},{ownerRef:"other"},{pin:"14000000000001"}] as const)("untrusted payment %j", patch=>{
  expect(assessService({...review,payment:{...review.payment!,...patch}})).toEqual({action:"reconcile",remind:false})
})
