/** @jest-environment node */
import { NextRequest } from 'next/server'
import { POST } from '@/app/api/followups/enroll/route'
import {prisma} from '@/lib/db/prisma'
jest.mock('@/lib/marketing/preview-gate',()=>({hostFromRequest:()=>'',isPreviewStubEnabled:()=>false}))
jest.mock('@/lib/db/prisma',()=>{const db:any={freeCheckFollowupSubscriber:{findFirst:jest.fn(),createMany:jest.fn(),upsert:jest.fn().mockResolvedValue({id:'synthetic'})},freeCheckFollowupMessage:{createMany:jest.fn()}};db.$transaction=jest.fn((fn)=>fn(db));return {prisma:db}})
const db=prisma as any, subscribers=db.freeCheckFollowupSubscriber
async function request(extra={}){return POST(new NextRequest('https://example.invalid/api/followups/enroll',{method:'POST',body:JSON.stringify({email:'test@example.invalid',emailConsent:true,smsConsent:false,township:'Oak Park',...extra})}))}
beforeEach(()=>{jest.clearAllMocks();subscribers.findFirst.mockResolvedValue(null);subscribers.createMany.mockResolvedValue({count:1})})
test('suppression across consent versions is durable and opaque',async()=>{
 subscribers.findFirst.mockResolvedValue({id:'prior',emailSuppressedAt:new Date()});const a=await request();expect(subscribers.findFirst).toHaveBeenCalledWith(expect.objectContaining({where:{emailNormalized:'test@example.invalid',emailSuppressedAt:{not:null}}}));expect(subscribers.createMany).not.toHaveBeenCalled();expect(subscribers.upsert).not.toHaveBeenCalled();subscribers.findFirst.mockResolvedValue(null);const b=await request();expect(await a.json()).toEqual(await b.json())
})
test('save only the optional preference, not property context, schedules, SMS or savings',async()=>{
 const response=await request({propertyAddress:'PRIVATE',potentialSavings:100,phone:'PRIVATE'});expect(await response.json()).toEqual({ok:true,status:'received'});expect(subscribers.createMany).toHaveBeenCalledTimes(1);const call=subscribers.createMany.mock.calls[0][0];expect(call.skipDuplicates).toBe(true);expect(call.data.township).toBe('Oak Park');expect(JSON.stringify(call)).not.toMatch(/PRIVATE|potentialSavings|phoneE164|propertyAddress/);expect(db.freeCheckFollowupMessage.createMany).not.toHaveBeenCalled()
})
test.each([{emailConsent:false},{smsConsent:true},{email:'a'.repeat(250)+'@example.invalid'}])('no implicit acceptance',async extra=>{expect((await request(extra)).status).toBe(400);expect(db.$transaction).not.toHaveBeenCalled()})
