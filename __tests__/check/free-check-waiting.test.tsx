/** @jest-environment jsdom */
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { FreeCheckForm } from '@/components/check/FreeCheckForm'
import HomePage from '@/components/ot-design/HomePage'
import { StickyAddressBar } from '@/components/ot-design/SiteChrome'

const surfaces = ['check', 'hero', 'sticky'] as const
function setup(surface: typeof surfaces[number]) {
 const result=jest.fn()
 const view=render(surface==='check'?<FreeCheckForm onResult={result}/>:surface==='hero'?<HomePage/>:<><div id="hero-check"/><StickyAddressBar/></>)
 const form=view.container.querySelector(surface==='hero'?'.ot-check-card':'form') as HTMLFormElement
 const input=form.querySelector('input')!
 fireEvent.change(input,{target:{value:'123 Fictional Street'}})
 return {form,input,result,view}
}
beforeEach(()=>{
 Object.defineProperty(window,'scrollTo',{value:jest.fn(),writable:true})
 global.IntersectionObserver=class {
  callback:any
  constructor(callback:any){this.callback=callback}
  observe(){this.callback([{isIntersecting:false,boundingClientRect:{top:-100}}])}
  disconnect(){}
 } as any
})
it.each(surfaces)('%s presents truthful waiting help, cancels and ignores late completion',async surface=>{
 let finish!: (value:unknown)=>void
 global.fetch=jest.fn(()=>new Promise(resolve=>{finish=resolve})) as any
 const {form,result,view}=setup(surface)
 fireEvent.submit(form)
 const waiting=within(form).getByRole('status',{name:'Assessment check in progress'})
 expect(waiting.textContent).toContain('Waiting for the check response')
 expect(waiting.textContent).toContain('Dated photos')
 expect(waiting.textContent).not.toMatch(/\d+%|seconds|minutes|email|notify/i)
 expect(waiting.textContent).not.toContain('123 Fictional')
 expect(within(form).queryByRole('progressbar')).toBeNull()
 fireEvent.submit(form)
 expect(global.fetch).toHaveBeenCalledTimes(1)
 const signal=(global.fetch as jest.Mock).mock.calls[0][1].signal as AbortSignal
 fireEvent.click(within(form).getByRole('button',{name:'Cancel check'}))
 expect(signal.aborted).toBe(true)
 expect(within(form).queryByRole('status',{name:'Assessment check in progress'})).toBeNull()
 await act(async()=>{finish({ok:true,json:async()=>({address:'STALE RESULT'})})})
 expect(result).not.toHaveBeenCalled()
 expect(view.container.textContent).not.toContain('STALE RESULT')
})
it.each(surfaces)('%s editing fences stale failure and preserves newer pending request',async surface=>{
 const pending: Array<(x:any)=>void>=[]
 global.fetch=jest.fn(()=>new Promise(resolve=>pending.push(resolve))) as any
 const {form,input}=setup(surface)
 fireEvent.submit(form)
 fireEvent.change(input,{target:{value:'456 Fictional Street'}})
 fireEvent.submit(form)
 await act(async()=>pending[0]({ok:false,status:503,json:async()=>({error:'STALE ERROR'})}))
 expect(document.body.textContent).not.toContain('STALE ERROR')
 expect(within(form).getByRole('status',{name:'Assessment check in progress'})).toBeTruthy()
 fireEvent.submit(form)
 expect(global.fetch).toHaveBeenCalledTimes(2)
 await act(async()=>pending[1]({ok:false,status:503,json:async()=>({error:'Current failure'})}))
 expect(document.body.textContent).toContain('Current failure')
 expect(within(form).queryByRole('status',{name:'Assessment check in progress'})).toBeNull()
})
it.each(surfaces)('%s unmount aborts the owned transport',surface=>{
 global.fetch=jest.fn(()=>new Promise(()=>{})) as any
 const {form,view}=setup(surface)
 fireEvent.submit(form)
 const signal=(global.fetch as jest.Mock).mock.calls[0][1].signal as AbortSignal
 view.unmount()
 expect(signal.aborted).toBe(true)
})
