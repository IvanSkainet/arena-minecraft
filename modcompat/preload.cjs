'use strict'
// Preload for unmodified mineflayer applications (Mindcraft, minecraft-agent-harness):
//   set NODE_OPTIONS=--require=<path>\preload.cjs  and  ARENA_MODCOMPAT=fml3
// Every minecraft-protocol client created in the process (and in child node
// processes, NODE_OPTIONS is inherited) gets:
//   - the Forge FML3 login handshake (1.18 - 1.20.1),
//   - a tolerant play parser (unreadable modded packets are dropped, not fatal),
//   - the Immersive Portals wire adapter (inert unless the server has the mod),
//   - a registry pack (ARENA_REGISTRY_FILE): real names, shapes and tools of modded blocks,
//   - total registry lookups: ids still unknown resolve to placeholders,
//   - a firewall: a packet listener that throws is logged, the session lives.
// Independently of ARENA_MODCOMPAT, every mineflayer bot gets bot.arena (see ../skills).
const Module = require('node:module')
const fs = require('node:fs')

const mode = process.env.ARENA_MODCOMPAT || ''
const verbose = process.env.ARENA_MODCOMPAT_LOG === '1'
const TAG = '[modcompat]'
const log = (...a) => { if (verbose) console.log(TAG, ...a) }
const VANILLA = 'minecraft:'

// ----------------------------------------------------------------- skills
// Extra skills (../skills) are offered as bot.arena on every mineflayer bot,
// modded server or not. ARENA_SKILLS=0 switches that off.
function installSkills () {
  const load = Module._load
  const wrapped = new WeakSet()
  Module._load = function arenaSkillsLoad (request, ...rest) {
    const exp = load.call(this, request, ...rest)
    if (request !== 'mineflayer' || typeof exp?.createBot !== 'function' || wrapped.has(exp)) return exp
    wrapped.add(exp)
    const create = exp.createBot
    exp.createBot = function (...args) {
      const bot = create.apply(this, args)
      try {
        require('../skills').attach(bot)
      } catch (err) {
        console.error('[arena skills] not attached:', err?.message)
      }
      return bot
    }
    return exp
  }
}

// ------------------------------------------------------------- mod compat
// A listener that throws on modded data (missing item metadata, unknown
// entity fields) must not take the whole process down: node-minecraft-protocol
// rethrows it from the framing stream as an uncaught exception.
function firewall (client) {
  const seen = new Map()
  const emit = client.emit
  client.emit = function guardedEmit (name, ...args) {
    try {
      return emit.call(this, name, ...args)
    } catch (err) {
      if (name === 'error') throw err
      const key = name + '|' + err?.message
      const n = (seen.get(key) || 0) + 1
      seen.set(key, n)
      if (n === 1 || n % 100 === 0) {
        const where = String(err?.stack).split('\n').slice(0, 4).join(' | ')
        console.error(`${TAG} listener for '${String(name)}' threw (${n}x): ${where}`)
      }
      return true
    }
  }
}

// What the bot holds, read off the wire: lets the registry pack offer recipe
// variants made of held items first.
function trackHeldItems (client) {
  const slots = new Map()
  const put = (slot, item) => {
    const holds = item && item.present !== false && item.itemId !== undefined && item.itemCount > 0
    if (holds) slots.set(slot, item.itemId)
    else slots.delete(slot)
  }
  client.on('window_items', (p) => {
    if (p?.windowId !== 0 || !Array.isArray(p.items)) return
    slots.clear()
    p.items.forEach((item, slot) => put(slot, item))
  })
  client.on('set_slot', (p) => {
    if (p?.windowId === 0 || p?.windowId === -2) put(p.slot, p.item)
  })
  require('./registry-pack').setHeldItems(() => new Set(slots.values()))
}

function readPack () {
  const file = process.env.ARENA_REGISTRY_FILE
  if (!file) return null
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (err) {
    console.error(`${TAG} cannot read registry pack:`, err.message)
    return null
  }
}

function packSummary (r) {
  return `registry pack: +${r.blocks} blocks (${r.states} states), +${r.items} items, +${r.entities} entity types, ` +
    `${r.recipes} crafting recipes (+${r.otherRecipes} of other types); ` +
    `vanilla blocks with shifted states ${r.vanillaBlocksMoved} (changed by mods ${r.vanillaBlocksReshaped}), ` +
    `ids moved: blocks ${r.vanillaBlockIdsMoved}, items ${r.vanillaItemsMoved}, entities ${r.vanillaEntitiesMoved}`
}

// Vanilla ids must not move on a Forge server; count the ones that did.
function countMoved (map, table) {
  const count = { vanilla: 0, moved: 0, modded: 0 }
  for (const [id, name] of map) {
    if (!name.startsWith(VANILLA)) {
      count.modded++
      continue
    }
    const known = table[name.slice(VANILLA.length)]
    if (!known) continue
    count.vanilla++
    if (known.id !== id) count.moved++
  }
  return count
}

function installModCompat () {
  const pack = readPack() // block states, shapes, tools, items, entities and recipes dumped from the game
  const patched = new WeakSet()
  const dataModules = new Set()
  let appRequire = null
  let lastClient = null

  // our own files live outside the application: borrow its node_modules
  const resolve = Module._resolveFilename
  Module._resolveFilename = function (request, parent, ...rest) {
    try {
      return resolve.call(this, request, parent, ...rest)
    } catch (err) {
      if (appRequire && parent?.filename?.startsWith(__dirname)) return appRequire.resolve(request)
      throw err
    }
  }

  // id -> name as delivered by the FML3 handshake of the latest client
  const names = (registry, id) => lastClient?.forgeRegistries?.[registry]?.get(id) || null

  function applyPack (md, version) {
    if (!pack || version !== pack.minecraftVersion) return
    try {
      const report = require('./registry-pack')(md(version), pack)
      if (report.applied) console.log(TAG, packSummary(report))
      else if (report.skipped) console.error(`${TAG} registry pack skipped:`, report.skipped)
    } catch (err) {
      console.error(`${TAG} registry pack failed:`, err?.stack)
    }
  }

  function patchVersion (version) {
    if (typeof version !== 'string') return
    for (const md of dataModules) {
      applyPack(md, version)
      try {
        if (require('./registry-fallback')(md(version), names)) log('registry fallback installed for', version)
      } catch (err) {
        console.error(`${TAG} registry fallback failed:`, err?.message)
      }
    }
  }

  function checkVanillaIds (client) {
    try {
      const md = [...dataModules][0]
      const data = md?.(client.version)
      if (!data || !client.forgeRegistries) return
      for (const [registry, table] of [['item', data.itemsByName], ['entity_type', data.entitiesByName]]) {
        const map = client.forgeRegistries[registry]
        if (!map) continue
        const count = countMoved(map, table)
        console.log(`${TAG} registry ${registry}: ${count.vanilla} vanilla ids checked, ${count.moved} moved, ${count.modded} modded names known`)
      }
    } catch (err) {
      console.error(`${TAG} id check failed:`, err?.message)
    }
  }

  function installOnClient (client) {
    try {
      const mods = process.env.ARENA_MODS_DIR
      require('./vendor/forgeHandshake3')(client, mods ? { owoModsPaths: [mods] } : {})
      require('./vendor/tolerantPlayParser')(client)
      require('./immptl-compat')(client, { log })
      firewall(client)
      client.on('forgeChannelMismatch', (m) => console.error(`${TAG} server rejected channels:`, JSON.stringify(m).slice(0, 800)))
      console.log(`${TAG} fml3 handshake, tolerant parser and immptl adapter installed`)
    } catch (err) {
      console.error(`${TAG} install failed:`, err?.stack)
    }
  }

  function wrapCreateClient (exp) {
    const create = exp.createClient
    exp.createClient = function (options, ...rest) {
      const client = create.call(this, options, ...rest)
      lastClient = client
      patchVersion(options?.version || client.version)
      client.once('login', () => {
        patchVersion(client.version)
        checkVanillaIds(client)
      })
      try {
        trackHeldItems(client)
      } catch (err) {
        log('held items are not tracked:', err?.message)
      }
      installOnClient(client)
      return client
    }
  }

  const isMinecraftData = (request, exp) => typeof exp === 'function' && exp.versionsByMinecraftVersion &&
    /(^|[\\/])minecraft-data([\\/]index\.js)?$/.test(request)

  const load = Module._load
  Module._load = function (request, parent, ...rest) {
    const exp = load.call(this, request, parent, ...rest)
    if (isMinecraftData(request, exp)) {
      dataModules.add(exp)
      if (pack) applyPack(exp, pack.minecraftVersion)
    }
    if (request === 'minecraft-protocol' && typeof exp?.createClient === 'function' && !patched.has(exp)) {
      patched.add(exp)
      if (parent?.filename) appRequire = Module.createRequire(parent.filename)
      wrapCreateClient(exp)
    }
    return exp
  }
}

if (process.env.ARENA_SKILLS !== '0') installSkills()
if (mode === 'fml3') installModCompat()
