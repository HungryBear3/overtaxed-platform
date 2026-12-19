// Maps @/ aliases to .ts pure modules only and strips TypeScript types with
// node:module.stripTypeScriptTypes. No npm dependencies.
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

export async function resolve(specifier, context, next) {
  if (specifier.startsWith('@/')) {
    const file = path.join(root, specifier.slice(2)) + '.ts'
    if (!existsSync(file)) throw new Error('alias limited to existing .ts pure modules: ' + specifier)
    return { url: pathToFileURL(file).href, shortCircuit: true }
  }
  return next(specifier, context)
}

export async function load(url, context, next) {
  if (url.startsWith('file:') && url.endsWith('.ts')) {
    const src = await readFile(fileURLToPath(url), 'utf8')
    return { format: 'module', source: stripTypeScriptTypes(src, { mode: 'strip' }), shortCircuit: true }
  }
  return next(url, context)
}
