import React from 'react';
import {fireEvent, render, screen, within} from '@testing-library/react';
import HomePage from '@/components/ot-design/HomePage';
const original=global.fetch;
afterEach(()=>{global.fetch=original});
async function load(reply:unknown){
 const fetchMock=jest.fn().mockResolvedValueOnce({ok:true,json:async()=>({ok:true,result:{address:'Example Ave',township:'Oak Park',compCount:0,sharedMetric:null}})}).mockResolvedValueOnce({ok:true,json:async()=>reply});
 global.fetch=fetchMock;
 render(<HomePage/>);
 fireEvent.change(screen.getAllByPlaceholderText('123 S Sample Ave, La Grange IL')[1],{target:{value:'123 Example Ave, Oak Park IL'}});
 fireEvent.click(screen.getByRole('button',{name:/check my assessment/i}));
 const form=await screen.findByRole('form',{name:/free check follow-up reminders/i});
 expect(form.compareDocumentPosition(screen.getByText(/We are not offering a filing package/)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
 const button=within(form).getByRole('button'), box=within(form).getByRole('checkbox') as HTMLInputElement;
 expect(box.checked).toBe(false);expect(fetchMock).toHaveBeenCalledTimes(1);
 fireEvent.click(box);expect((button as HTMLButtonElement).disabled).toBe(true);
 fireEvent.change(within(form).getByRole('textbox'),{target:{value:'test@example.invalid'}});
 fireEvent.click(button);expect(fetchMock).toHaveBeenCalledTimes(2);
 expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({email:'test@example.invalid',emailConsent:true,smsConsent:false,township:'Oak Park'});
 return form;
}
test('closed result has a prominent optional preference before no-offer text; no reminder promise',async()=>{
 await load({ok:true,status:'received'});
 expect(await screen.findByText(/No deadline reminder is scheduled/)).toBeTruthy();
});
test('unknown response cannot confirm enrollment',async()=>{await load({ok:true});expect(await screen.findByText(/could not confirm/i)).toBeTruthy()});
test('suppression survives',async()=>{await load({ok:true,status:'received'});expect(await screen.findByText(/opt-out remains/)).toBeTruthy()});
