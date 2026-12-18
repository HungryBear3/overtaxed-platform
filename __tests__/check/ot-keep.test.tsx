import React from 'react'
import {render,fireEvent,screen} from '@testing-library/react'
import {KeepCheck, calendarFile} from '@/components/check/KeepCheck'
const original=Object.getOwnPropertyDescriptors(navigator)
afterEach(()=>{for(const key of ['share','canShare']){Reflect.deleteProperty(navigator,key); if(original[key])Object.defineProperty(navigator,key,original[key])}})
it('refuses invalid dates and calendar injection, makes a self reminder not a county date',()=>{
 for(const bad of ['2027-02-29','2027-12-32','2027-02-01\r\nEMAIL:x',''])expect(()=>calendarFile(bad)).toThrow()
 const out=calendarFile('2028-02-29');expect(out).toContain('DTSTART;VALUE=DATE:20280229');expect(out).toContain('not a filing deadline');expect(out).not.toMatch(/ATTENDEE|ORGANIZER|mailto:/i)
})
it('no automatic sharing; share file only on request with no location context',async()=>{
 const share=jest.fn().mockResolvedValue(undefined);Object.defineProperties(navigator,{share:{value:share,configurable:true},canShare:{value:()=>true,configurable:true}})
 window.history.replaceState({},'', '/?email=PRIVATE')
 render(<KeepCheck shortfall={true} brief={null} />)
 expect(share).not.toHaveBeenCalled();fireEvent.click(await screen.findByRole('button',{name:/share or email/i}));expect(share).toHaveBeenCalledTimes(1)
 const msg=share.mock.calls[0][0];expect(Object.keys(msg)).toEqual(['files']);expect(msg.files[0].name).toBe('assessment-check.txt');expect(msg.files[0].size).toBeGreaterThan(100)
 expect(screen.queryByRole('textbox')).toBeNull()
})
