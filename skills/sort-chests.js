'use strict'
// Sorts the containers around the bot by item category.
//
// Works on any mineflayer bot that has the pathfinder plugin loaded (Mindcraft
// and minecraft-agent-harness both do). Nothing here is specific to a modpack:
// containers are recognised by name and by tag, categories come from
// item-category.js.
//
//   const result = await sortChests(bot, { radius: 12 })
//   result.summary   text for a person or a language model
//
// Steps: look into every container; give each category a home (the container
// that already holds most of it); then carry misplaced stacks to their home.
// Only what was taken out of containers is put back: the bot's own inventory
// is never deposited.
const { categoryOf, CATEGORIES } = require('./item-category')

const CONTAINER_NAMES = /(^|:)(chest|trapped_chest|barrel)$/
const CONTAINER_TAGS = /^(forge|c):(chests|barrels)(\/(wooden|trapped))?$/
const NOT_CONTAINER = /ender_chest/

function isContainer (block, registry) {
  if (!block || !block.name || NOT_CONTAINER.test(block.name)) return false
  if (CONTAINER_NAMES.test(block.name)) return true
  const known = registry.blocksByName[block.name]
  return !!(known && known.tags && known.tags.some(t => CONTAINER_TAGS.test(t)))
}

// A goal the pathfinder accepts without importing its classes: stand within `range` of a block.
function goalNear (pos, range) {
  const rangeSq = range * range
  return {
    x: pos.x,
    y: pos.y,
    z: pos.z,
    heuristic (node) { const dx = pos.x - node.x; const dy = pos.y - node.y; const dz = pos.z - node.z; return Math.sqrt(dx * dx + dz * dz) + Math.abs(dy) },
    isEnd (node) { const dx = pos.x - node.x; const dy = pos.y - node.y; const dz = pos.z - node.z; return dx * dx + dy * dy + dz * dz <= rangeSq },
    hasChanged () { return false },
    isValid () { return true }
  }
}

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms))
const posKey = (p) => `${p.x},${p.y},${p.z}`

async function sortChests (bot, opts = {}) {
  const radius = opts.radius || 12
  const reach = opts.reach || 3
  const overrides = opts.overrides || null
  const lines = []
  const say = (text) => { lines.push(text); if (opts.log) opts.log(text) }
  const stopped = () => (opts.shouldStop && opts.shouldStop()) || bot.interrupt_code === true
  const registry = bot.registry
  const category = (type) => categoryOf(registry.items[type], registry, overrides)

  async function goTo (pos) {
    if (bot.entity.position.distanceTo(pos.offset(0.5, 0.5, 0.5)) <= reach + 0.5) return
    if (!bot.pathfinder) throw new Error('the pathfinder plugin is not loaded, and the container is out of reach')
    await bot.pathfinder.goto(goalNear(pos, reach))
  }
  async function open (box) {
    await goTo(box.pos)
    const block = bot.blockAt(box.pos)
    if (!block || !isContainer(block, registry)) throw new Error('the container at ' + posKey(box.pos) + ' is gone')
    const window = await bot.openContainer(block)
    await sleep(150) // let the slot contents arrive
    return window
  }
  const read = (window) => window.containerItems().map(item => ({ type: item.type, name: item.name, count: item.count }))
  const freeSlots = () => bot.inventory.emptySlotCount()

  // 1. find the containers; a double chest is two blocks and one inventory
  const found = bot.findBlocks({ matching: (block) => isContainer(block, registry), maxDistance: radius, count: 128, useExtraInfo: true })
  const boxes = []
  for (const pos of found) {
    const block = bot.blockAt(pos)
    const props = block.getProperties ? block.getProperties() : {}
    if (props.type === 'right') continue
    boxes.push({ pos, name: block.name, double: props.type === 'left', items: [], category: null })
  }
  boxes.sort((a, b) => bot.entity.position.distanceTo(a.pos) - bot.entity.position.distanceTo(b.pos))
  if (boxes.length < 2) {
    const summary = boxes.length ? 'Only one container within ' + radius + ' blocks: nothing to sort between.' : 'No chests or barrels within ' + radius + ' blocks.'
    return { ok: false, containers: boxes, moved: 0, left: 0, summary }
  }

  // 2. look inside
  for (const box of boxes) {
    if (stopped()) break
    try {
      const window = await open(box)
      box.items = read(window); box.slots = window.inventoryStart
      window.close()
      await sleep(100)
    } catch (err) { box.error = String(err.message || err); say(`Cannot open ${box.name} at ${posKey(box.pos)}: ${box.error}`) }
  }
  const usable = boxes.filter(box => !box.error)
  if (usable.length < 2) return { ok: false, containers: boxes, moved: 0, left: 0, summary: lines.concat('Fewer than two containers could be opened.').join('\n') }

  // 3. a home for every category. More categories than containers: the smallest ones share with 'ingredients'.
  const totals = {}
  for (const box of usable) for (const item of box.items) totals[category(item.type)] = (totals[category(item.type)] || 0) + 1
  let wanted = CATEGORIES.filter(c => totals[c]).sort((a, b) => totals[b] - totals[a])
  const merged = {}
  while (wanted.length > usable.length) {
    const drop = wanted.filter(c => c !== 'ingredients').pop() || wanted.pop()
    wanted = wanted.filter(c => c !== drop)
    merged[drop] = wanted.includes('ingredients') ? 'ingredients' : wanted[wanted.length - 1]
    if (!wanted.includes(merged[drop])) wanted.push(merged[drop])
  }
  const home = (type) => { const c = category(type); return merged[c] || c }
  const free = new Set(usable)
  for (const c of wanted) {
    let best = null; let most = -1
    for (const box of free) { const n = box.items.filter(item => home(item.type) === c).length; if (n > most) { most = n; best = box } }
    best.category = c; free.delete(best)
  }
  // spare containers take the overflow of the largest categories
  let spare = 0
  for (const box of free) { box.category = wanted[spare++ % wanted.length]; box.overflow = true }
  const homes = (c) => usable.filter(box => box.category === c).sort((a, b) => (a.overflow ? 1 : 0) - (b.overflow ? 1 : 0))
  for (const box of usable) say(`${box.name} at ${posKey(box.pos)} -> ${box.category}${box.overflow ? ' (overflow)' : ''}`)
  for (const c of Object.keys(merged)) say(`${c} shares a container with ${merged[c]} (not enough containers)`)

  // 4. carry misplaced stacks home
  let moved = 0
  const full = new Set()
  for (let round = 0; round < 12 && !stopped(); round++) {
    let progress = false
    for (const box of usable) {
      if (stopped()) break
      if (!box.items.some(item => home(item.type) !== box.category)) continue
      const carry = new Map() // item type -> count taken out of containers
      let window
      try { window = await open(box) } catch (err) { say(`Cannot reopen ${posKey(box.pos)}: ${err.message}`); continue }
      for (const item of window.containerItems()) {
        const target = home(item.type)
        if (target === box.category || freeSlots() <= 1) continue
        if (!homes(target).some(t => !full.has(t))) continue
        try {
          await window.withdraw(item.type, null, item.count)
          carry.set(item.type, (carry.get(item.type) || 0) + item.count)
        } catch (err) { say(`Could not take ${item.name} x${item.count}: ${err.message}`); break }
      }
      box.items = read(window)
      window.close(); await sleep(100)
      if (!carry.size) continue

      const byTarget = new Map()
      for (const [type, count] of carry) { const c = home(type); if (!byTarget.has(c)) byTarget.set(c, []); byTarget.get(c).push([type, count]) }
      for (const [c, stacks] of byTarget) {
        for (const target of homes(c)) {
          if (!stacks.some(s => s[1] > 0) || full.has(target)) continue
          let tw
          try { tw = await open(target) } catch (err) { say(`Cannot open ${posKey(target.pos)}: ${err.message}`); continue }
          for (const stack of stacks) {
            if (stack[1] <= 0) continue
            const before = tw.containerItems().filter(i => i.type === stack[0]).reduce((n, i) => n + i.count, 0)
            try { await tw.deposit(stack[0], null, stack[1]) } catch (err) { full.add(target) }
            const after = tw.containerItems().filter(i => i.type === stack[0]).reduce((n, i) => n + i.count, 0)
            const put = Math.max(0, after - before)
            stack[1] -= put; moved += put
            if (put > 0) progress = true
            if (full.has(target)) break
          }
          target.items = read(tw)
          tw.close(); await sleep(100)
        }
      }
      // whatever found no room goes back where it came from
      const back = [...byTarget.values()].flat().filter(s => s[1] > 0)
      if (back.length) {
        try {
          const bw = await open(box)
          for (const stack of back) { try { await bw.deposit(stack[0], null, stack[1]); stack[1] = 0 } catch (err) { say(`${registry.items[stack[0]].name} x${stack[1]} stays with the bot: no room anywhere`) } }
          box.items = read(bw)
          bw.close(); await sleep(100)
        } catch (err) { say(`Could not return items to ${posKey(box.pos)}: ${err.message}`) }
      }
    }
    if (!progress) break
  }

  const left = usable.reduce((n, box) => n + box.items.filter(item => home(item.type) !== box.category).length, 0)
  for (const box of usable) {
    const counts = {}
    for (const item of box.items) counts[item.name] = (counts[item.name] || 0) + item.count
    const list = Object.entries(counts).map(([name, n]) => `${name} x${n}`).join(', ')
    say(`${box.category} @ ${posKey(box.pos)}: ${list || 'empty'}`)
  }
  say(stopped() ? `Stopped. Moved ${moved} items; ${left} stacks still misplaced.` : `Done. Moved ${moved} items; ${left} stacks still misplaced.`)
  return { ok: left === 0 && !stopped(), containers: boxes, moved, left, summary: lines.join('\n') }
}

module.exports = sortChests
module.exports.isContainer = isContainer
