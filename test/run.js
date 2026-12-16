'use strict'
// Runs every test in this directory: `npm test` after `npm ci`.
// To test against the packages of an existing application instead (Mindcraft,
// minecraft-agent-harness), point NM at its node_modules, with a trailing slash:
//   NM=/path/to/mindcraft/node_modules/ node test/run.js
const { spawnSync } = require('node:child_process')
const path = require('node:path')
const preload = path.join(__dirname, '..', 'modcompat', 'preload.cjs')
const tests = [
  ['test_item_category.js', {}],
  ['test_registry_pack.js', {}],
  ['test_sort_chests.js', {}],
  ['test_shim.js', {}],
  ['test_preload.js', { ARENA_MODCOMPAT: 'fml3', NODE_OPTIONS: '--require=' + preload }]
]
let failed = 0
for (const [file, env] of tests) {
  const r = spawnSync(process.execPath, [path.join(__dirname, file)], { env: { ...process.env, ...env }, encoding: 'utf8', timeout: 120000 })
  const ok = r.status === 0 && /RESULT PASS/.test(r.stdout)
  console.log((ok ? 'PASS ' : 'FAIL ') + file)
  if (!ok) { failed++; console.log((r.stdout + r.stderr).split('\n').slice(-15).join('\n')) }
}
process.exit(failed ? 1 : 0)
