#!/usr/bin/env node
// The engine refuses an atom imported from another file, so each hooks file declares the atoms
// it uses. Two declarations of one atom must agree, or two parts would start from different
// values. A test cannot read files, so this runs beside the tests: locally and in the pull-request check.
import { readFileSync, readdirSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const dir = join(dirname(realpathSync(fileURLToPath(import.meta.url))), '..', 'hooks')
const byKey = new Map()
let count = 0
for (const name of readdirSync(dir).filter(file => /\.tsx?$/.test(file))) {
  const text = readFileSync(join(dir, name), 'utf8')
  for (const [, declaration, key] of text.matchAll(/=\s*(atom(?:<[^(]*>)?\(\s*\{[^}]*key:\s*'([^']+)'[^\n]*\))\s*\n/g)) {
    count++
    const forms = byKey.get(key) ?? new Map()
    const form = declaration.replace(/\s+/g, ' ')
    forms.set(form, [...(forms.get(form) ?? []), name])
    byKey.set(key, forms)
  }
}
const differing = [...byKey].filter(([, forms]) => forms.size > 1)
for (const [key, forms] of differing) {
  console.error(`atom "${key}" is declared in more than one way:`)
  for (const [form, files] of forms) console.error(`  ${files.join(', ')}: ${form}`)
}
if (count < 12) {
  console.error(`only ${count} atom declarations found under hooks/: this check no longer reads them`)
  process.exit(1)
}
if (differing.length) process.exit(1)
console.log(`atoms: ${count} declarations of ${byKey.size} atoms agree`)
