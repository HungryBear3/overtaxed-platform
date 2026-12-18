/** @jest-environment jsdom */
import React from 'react';
import {act, fireEvent, render, screen} from '@testing-library/react';
import fs from 'fs';
import path from 'path';
import HomePage from '@/components/ot-design/HomePage';
const err='Lookup failed';
function setup() {
 const jobs: {resolve:(v:any)=>void,reject:(v:any)=>void}[]=[];
 global.fetch=jest.fn(()=>new Promise((resolve,reject)=>jobs.push({resolve,reject}))) as any;
 Object.defineProperty(window,'scrollTo',{value:jest.fn(),writable:true});
 render(<HomePage/>);
 const input=(sticky=false)=>document.querySelector(sticky?'.ot-sticky-bar-input':'.ot-check-card input')!;
 let edits=0;
 const edit=(sticky=false)=>fireEvent.change(input(sticky),{target:{value:++edits+' Sample Road'}});
 const submit=(sticky=false)=>fireEvent.submit(document.querySelector(sticky?'.ot-sticky-bar-form':'form.ot-check-card')!);
 const settle=async(i:number,kind='error')=>act(async()=>{
  if(kind==='reject') jobs[i].reject(new Error('offline'));
  else jobs[i].resolve({ok:kind==='success',status:kind==='success'?200:503,json:async()=>kind==='success'?{subject:{address:'CURRENT PROPERTY '+i}}:{error:err}});
 });
 return {edit,submit,settle};
}
function noSamples(){
 expect(document.querySelector('.ot-hero-preview')).toBeNull();
 expect(document.querySelector('.ot-sample')).toBeNull();
 expect(document.body.textContent).not.toContain('$42,500');
 expect(document.querySelectorAll('#sample-report')).toHaveLength(1);
 expect(document.getElementById('sample-report')!.textContent).toContain('illustrative sample report is hidden');
}
it.each(['success','error','reject'])('sticky %s removes both samples from DOM on attempt and after completion',async kind=>{
 const s=setup();s.edit(true);s.submit(true);noSamples();await s.settle(0,kind);noSamples();
});
it.each(['error','reject','success'])('hero ignores late %s after sticky owns the page',async kind=>{
 const s=setup();s.edit();s.submit();s.edit(true);s.submit(true);await s.settle(1,'success');await s.settle(0,kind);
 expect(screen.getByText(/Your free check · CURRENT PROPERTY 1/)).toBeTruthy();expect(screen.queryByText(err)).toBeNull();noSamples();
});
it.each(['error','reject','success'])('sticky ignores late %s after hero mode change',async kind=>{
 const s=setup();s.edit(true);s.submit(true);fireEvent.click(screen.getByRole('button',{name:/I have my PIN instead/}));await s.settle(0,kind);
 expect(screen.queryByText(/Your free check ·/)).toBeNull();expect(document.body.textContent).not.toContain(err);
 expect(document.querySelector('.ot-sticky-bar-cta')!.hasAttribute('disabled')).toBe(false);
});
it('sticky edit clears inline and hero errors',async()=>{
 const s=setup();s.edit(true);s.submit(true);await s.settle(0);expect(document.body.textContent).toContain(err);s.edit(true);expect(document.body.textContent).not.toContain(err);
});
it('old sticky response cannot unlock newer sticky request',async()=>{
 const s=setup();s.edit(true);s.submit(true);s.edit(true);s.submit(true);await s.settle(0);
 expect(document.querySelector('.ot-sticky-bar-cta')!.hasAttribute('disabled')).toBe(true);
 expect(document.body.textContent).not.toContain(err);await s.settle(1,'success');
});
it('mobile form precedes verbose hero copy via scoped responsive rule',()=>{
 const css=fs.readFileSync(path.join(process.cwd(),'app/ot-design.css'),'utf8');
 expect(css).toMatch(/@media \(max-width: 1100px\)\s*\{\s*\.ot-hero-split \.ot-hero-inner-split \{ gap: 0; \}/);
 expect(css).toContain('.ot-hero-split .ot-hero-r { order: 1; margin: 24px 0 32px; }');
 expect(css).toContain('.ot-hero-split .ot-hero-deliverables { order: 2; }');
});
