import React from 'react'
import { createRoot } from 'react-dom/client'
import { FreeCheckResult } from '@/components/check/FreeCheckResult'
import HomePage from '@/components/ot-design/HomePage'
import { FIXTURES } from './fixtures'

// Synthetic only. ?surface=check|home&kind=numeric|shortfall|untrusted|preview
const params = new URLSearchParams(window.location.search)
const kinds = ['numeric', 'shortfall', 'untrusted', 'preview'] as const
const kind = kinds.find((k) => k === params.get('kind')) ?? 'numeric'
const surface = params.get('surface') === 'home' ? 'home' : 'check'
const fixture = FIXTURES[kind]

const mount = document.getElementById('root') ?? document.body.appendChild(document.createElement('div'))
document.documentElement.setAttribute('data-fixture-kind', kind)
document.documentElement.setAttribute('data-surface', surface)

if (surface === 'home') {
  // The controller clicks the actual hero form; every request is answered locally.
  ;(window as any).fetch = async (input: unknown) => {
    const url = String(input)
    const body = url.includes('/api/free-check') ? fixture : { ok: true, status: 'received' }
    return { ok: true, status: 200, json: async () => body }
  }
  createRoot(mount).render(<HomePage />)
} else {
  createRoot(mount).render(
    <main style={{ maxWidth: 480, margin: '0 auto', padding: 16 }}>
      <FreeCheckResult result={fixture} />
    </main>,
  )
}
