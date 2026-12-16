'use strict'
// Runs every test in this directory: `npm test` after `npm ci`.
// To test against the packages of an existing application instead (Mindcraft,
// minecraft-agent-harness), point NM at its node_modules, with a trailing slash:
//   NM=/path/to/mindcraft/node_modules/ node test/run.js
const { spawnSync } = require('node:child_process')
const path = require('node:path')
// Quoted, so a checkout under a path with spaces works; with forward slashes,
// because inside the quotes Node reads a backslash as an escape character.
const preload = path.join(__dirname, '..', 'modcompat', 'preload.cjs').replaceAll('\\', '/')
const withPreload = { ARENA_MODCOMPAT: 'fml3', NODE_OPTIONS: `--require="${preload}"` }
const tests = [
  { file: 'test_item_category.js' },
  { file: 'test_registry_pack.js' },
  { file: 'test_registry_renumber.js' },
  { file: 'test_sort_chests.js' },
  { file: 'test_shim.js' },
  { file: 'test_immptl.js' },
  { file: 'test_entity_metadata.js' },
  { file: 'test_held_items.js' },
  { file: 'test_launch.js' },
  { file: 'test_preload.js', env: withPreload }
]
let failed = 0
for (const { file, env = {} } of tests) {
  const r = spawnSync(process.execPath, [path.join(__dirname, file)], { env: { ...process.env, ...env }, encoding: 'utf8', timeout: 120000 })
  const ok = r.status === 0 && r.stdout.includes('RESULT PASS')
  console.log(`${ok ? 'PASS' : 'FAIL'} ${file}`)
  if (ok) continue
  failed++
  console.log((r.stdout + r.stderr).split('\n').slice(-15).join('\n'))
}
process.exit(failed ? 1 : 0)
