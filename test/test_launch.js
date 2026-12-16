'use strict'
// launch/make_profile.js against a made-up Mindcraft checkout, the shared
// helpers of the probes and, on Windows, the PowerShell launchers. No dependencies.
const assert = require('node:assert')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { number } = require('../tools/lib/join')

const script = path.join(__dirname, '..', 'launch', 'make_profile.js')
// With a space on purpose. The native realpath turns a Windows short name
// (RUNNER~1) into the long one, so paths can be compared.
const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'arena launch ')))
const same = (a, b) => fs.realpathSync.native(a).toLowerCase() === fs.realpathSync.native(b).toLowerCase()
const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' })

// Windows PowerShell by its full path, so the test does not depend on PATH.
const POWERSHELL = path.join(process.env.SystemRoot || String.raw`C:\Windows`, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')

// The PowerShell launchers against a made-up Mindcraft whose main.js reports
// what it was started with. Windows only; the folder name has a space.
function powershell (cwd, file, args, env = {}) {
  const launcher = path.join(__dirname, '..', 'launch', file)
  return spawnSync(POWERSHELL, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', launcher, ...args], { cwd, encoding: 'utf8', env: { ...process.env, ...env } })
}

function launchers () {
  const mindcraft = path.join(dir, 'mindcraft')
  const report = path.join(dir, 'report.json')
  fs.writeFileSync(path.join(mindcraft, 'main.js'), `
    const fs = require('node:fs')
    const env = process.env
    fs.writeFileSync(${JSON.stringify(report)}, JSON.stringify({
      cwd: process.cwd(),
      preloaded: Object.keys(require.cache).some(file => file.endsWith('preload.cjs')),
      modcompat: env.ARENA_MODCOMPAT || null,
      pack: env.ARENA_REGISTRY_FILE || null,
      mods: env.ARENA_MODS_DIR || null,
      settings: JSON.parse(env.SETTINGS_JSON)
    }))
    console.log('fake mindcraft ran')
    console.error('a warning on stderr')
    process.exit(7)
  `)
  fs.writeFileSync(path.join(dir, 'bot.json'), '{}')
  fs.writeFileSync(path.join(dir, 'pack.json'), '{"format":0}')
  fs.writeFileSync(path.join(dir, 'init.txt'), ' Hello from the init file. \n')
  fs.writeFileSync(path.join(dir, 'more.json'), JSON.stringify({ max_messages: 50, num_examples: 0, load_memory: false, allow_insecure_coding: true, port: 1 }))
  fs.mkdirSync(path.join(dir, 'mods'))
  const read = () => JSON.parse(fs.readFileSync(report, 'utf8'))
  const base = ['-Mindcraft', 'mindcraft', '-Profile', 'bot.json', '-Port', '4242', '-Log', String.raw`logs\run.log`]

  // relative paths, called from a directory that is not the checkout
  let r = powershell(dir, 'run_mindcraft.ps1', [...base, '-Pack', 'pack.json', '-Mods', 'mods', '-InitFile', 'init.txt', '-Insecure', '1'])
  assert.strictEqual(r.status, 7, 'the exit code of node is passed on: ' + r.stdout + r.stderr)
  let seen = read()
  assert.ok(same(seen.cwd, mindcraft), seen.cwd)
  assert.strictEqual(seen.preloaded, true, 'the preload is loaded although its path has a space')
  assert.strictEqual(seen.modcompat, 'fml3')
  for (const [given, name] of [[seen.pack, 'pack.json'], [seen.mods, 'mods'], [seen.settings.profiles[0], 'bot.json']]) {
    assert.ok(path.isAbsolute(given) && same(given, path.join(dir, name)), `${name} is passed on as an absolute path: ${given}`)
  }
  assert.strictEqual(seen.settings.profiles.length, 1)
  assert.deepStrictEqual([seen.settings.port, seen.settings.allow_insecure_coding, seen.settings.init_message], [4242, true, 'Hello from the init file.'])
  const log = fs.readFileSync(path.join(dir, 'logs', 'run.log'), 'utf8')
  assert.match(log, /fake mindcraft ran/)
  assert.match(log, /a warning on stderr/)
  assert.doesNotMatch(log, /NativeCommandError|CategoryInfo/, 'stderr lines are logged as they are')
  assert.match(log, /exit 7/)

  // a vanilla launch does not inherit what an earlier modded one left in the session
  fs.rmSync(report)
  r = powershell(dir, 'run_mindcraft.ps1', [...base, '-Modded', '0', '-SettingsFile', 'more.json'], { ARENA_MODCOMPAT: 'fml3', ARENA_REGISTRY_FILE: String.raw`C:\stale.json`, ARENA_MODS_DIR: String.raw`C:\stale` })
  assert.strictEqual(r.status, 7, r.stdout + r.stderr)
  seen = read()
  assert.deepStrictEqual([seen.preloaded, seen.modcompat, seen.pack, seen.mods], [true, null, null, null])
  // the settings file adds and replaces defaults, but never what a parameter decides
  const { max_messages: maxMessages, num_examples: examples, load_memory: memory, allow_vision: vision } = seen.settings
  assert.deepStrictEqual([maxMessages, examples, memory, vision], [50, 0, false, false])
  assert.deepStrictEqual([seen.settings.allow_insecure_coding, seen.settings.port], [false, 4242], 'the parameters win over the file')

  // a wrong path stops the launch before anything runs
  fs.rmSync(report)
  for (const [option, what] of [['-Pack', 'Registry pack'], ['-Mods', 'Mods folder'], ['-InitFile', 'Init file'], ['-SettingsFile', 'Settings file'], ['-Profile', 'Profile']]) {
    const args = base.includes(option) ? base.map((arg, i) => base[i - 1] === option ? 'no such thing' : arg) : [...base, option, 'no such thing']
    r = powershell(dir, 'run_mindcraft.ps1', args)
    assert.notStrictEqual(r.status, 0, option)
    assert.ok((r.stdout + r.stderr).includes(what + ' not found'), option + ': ' + r.stdout + r.stderr)
    assert.ok(!fs.existsSync(report), option + ': Mindcraft was not started')
  }

  r = powershell(dir, 'run_shim.ps1', ['-Upstream', 'http://127.0.0.1:1/v1', '-KeyFile', 'no key.txt', '-LogDir', 'logs'])
  assert.notStrictEqual(r.status, 0)
  assert.ok((r.stdout + r.stderr).includes('Key file not found'), r.stdout + r.stderr)
  fs.writeFileSync(path.join(dir, 'empty.txt'), '  \n')
  r = powershell(dir, 'run_shim.ps1', ['-Upstream', 'http://127.0.0.1:1/v1', '-KeyFile', 'empty.txt', '-LogDir', 'logs'])
  assert.ok((r.stdout + r.stderr).includes('Key file is empty'), r.stdout + r.stderr)
}

try {
  const defaults = {
    conversing: 'You are $NAME.\nSummarized memory:\'$MEMORY\'\nConversation Begin:',
    coding: 'Write code. No markers here.',
    modes: { self_preservation: true, hunting: true, torch_placing: true, a_mode_of_the_future: true }
  }
  fs.mkdirSync(path.join(dir, 'mindcraft', 'profiles', 'defaults'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'mindcraft', 'profiles', 'defaults', '_default.json'), JSON.stringify(defaults))
  const out = path.join(dir, 'bot.json')

  let r = run(path.join(dir, 'mindcraft'), out, 'Tester', 'some-model', 'http://127.0.0.1:1/v1')
  assert.strictEqual(r.status, 0, r.stderr)
  let profile = JSON.parse(fs.readFileSync(out, 'utf8'))
  assert.strictEqual(profile.name, 'Tester')
  assert.deepStrictEqual(profile.model, { api: 'openai', model: 'some-model', url: 'http://127.0.0.1:1/v1' })
  assert.deepStrictEqual(profile.embedding, profile.model, 'embeddings stay on the local endpoint unless a service is named')
  assert.deepStrictEqual(profile.modes, { self_preservation: true, hunting: false, torch_placing: false, a_mode_of_the_future: true }, 'modes are inherited, two are pinned')
  const note = profile.conversing.indexOf('bot.arena.sortChests')
  assert.ok(note > 0 && note < profile.conversing.indexOf('Summarized memory:'), 'the note goes before the memory, where the prompt stays cacheable')
  assert.ok(profile.conversing.endsWith('Conversation Begin:'))
  assert.ok(profile.coding.startsWith('Write code. No markers here. The bot also has ready-made skills'), 'no marker: the note is appended')

  r = run(path.join(dir, 'mindcraft'), out, 'Tester', 'some-model', 'http://127.0.0.1:1/v1', 'https://embeddings.example/v1')
  assert.strictEqual(r.status, 0, r.stderr)
  profile = JSON.parse(fs.readFileSync(out, 'utf8'))
  assert.deepStrictEqual(profile.embedding, { api: 'openai', model: 'text-embedding-3-small', url: 'https://embeddings.example/v1' })

  r = run()
  assert.strictEqual(r.status, 2)
  assert.match(r.stderr, /usage:/)

  if (process.platform === 'win32') launchers()

  // numbers from the environment: a bad value falls back instead of becoming NaN
  assert.deepStrictEqual([number('12', 5), number('0', 5), number('', 5), number(undefined, 5), number('abc', 5), number('-3', 5)], [12, 0, 5, 5, 5, 5])
  console.log('RESULT PASS')
} finally {
  fs.rmSync(dir, { recursive: true, force: true })
}
