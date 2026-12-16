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
const MAX_ROUNDS = 12
const SHARED_CATEGORY = 'ingredients'

function isContainer (block, registry) {
  if (!block?.name || NOT_CONTAINER.test(block.name)) return false
  if (CONTAINER_NAMES.test(block.name)) return true
  const tags = registry.blocksByName[block.name]?.tags
  return Array.isArray(tags) && tags.some(tag => CONTAINER_TAGS.test(tag))
}

// A goal the pathfinder accepts without importing its classes: stand within `range` of a block.
function goalNear (pos, range) {
  const rangeSq = range * range
  return {
    x: pos.x,
    y: pos.y,
    z: pos.z,
    heuristic (node) {
      return Math.hypot(pos.x - node.x, pos.z - node.z) + Math.abs(pos.y - node.y)
    },
    isEnd (node) {
      const dx = pos.x - node.x
      const dy = pos.y - node.y
      const dz = pos.z - node.z
      return dx * dx + dy * dy + dz * dz <= rangeSq
    },
    hasChanged () { return false },
    isValid () { return true }
  }
}

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms))
const posKey = (p) => `${p.x},${p.y},${p.z}`
const errorText = (err) => String(err?.message || err)
const readItems = (window) => window.containerItems().map(item => ({ type: item.type, name: item.name, count: item.count }))

function countOf (window, type) {
  let count = 0
  for (const item of window.containerItems()) {
    if (item.type === type) count += item.count
  }
  return count
}

// More categories than containers: the smallest categories give up their own
// container and all move in with one host: 'ingredients' if that category is
// present, otherwise the smallest category that keeps a container.
// `totals` is { category: number of stacks }. Returns the categories that get
// a container (largest first) and the host of each of the others.
function planCategories (totals, capacity) {
  const present = CATEGORIES.filter(c => totals[c]).sort((a, b) => totals[b] - totals[a])
  if (present.length <= capacity) return { wanted: present, merged: {} }
  const shared = present.includes(SHARED_CATEGORY)
  const others = present.filter(c => c !== SHARED_CATEGORY)
  const kept = others.slice(0, shared ? capacity - 1 : capacity)
  const wanted = present.filter(c => c === SHARED_CATEGORY || kept.includes(c))
  const host = shared ? SHARED_CATEGORY : wanted.at(-1)
  const merged = {}
  for (const category of present) {
    if (!wanted.includes(category)) merged[category] = host
  }
  return { wanted, merged }
}

class Sorter {
  constructor (bot, opts) {
    this.bot = bot
    this.registry = bot.registry
    this.radius = opts.radius || 12
    this.reach = opts.reach || 3
    this.overrides = opts.overrides || null
    this.opts = opts
    this.lines = []
    this.merged = {}
    this.full = new Set() // containers that refused a deposit
    this.moved = 0
  }

  say (text) {
    this.lines.push(text)
    if (this.opts.log) this.opts.log(text)
  }

  stopped () {
    return Boolean(this.opts.shouldStop?.()) || this.bot.interrupt_code === true
  }

  // The category an item type is stored under, after sharing.
  home (type) {
    const category = categoryOf(this.registry.items[type], this.registry, this.overrides)
    return this.merged[category] || category
  }

  misplaced (box) {
    return box.items.filter(item => this.home(item.type) !== box.category)
  }

  async goTo (pos) {
    const bot = this.bot
    if (bot.entity.position.distanceTo(pos.offset(0.5, 0.5, 0.5)) <= this.reach + 0.5) return
    if (!bot.pathfinder) throw new Error('the pathfinder plugin is not loaded, and the container is out of reach')
    await bot.pathfinder.goto(goalNear(pos, this.reach))
  }

  async open (box) {
    await this.goTo(box.pos)
    const block = this.bot.blockAt(box.pos)
    if (!isContainer(block, this.registry)) throw new Error('the container at ' + posKey(box.pos) + ' is gone')
    const window = await this.bot.openContainer(block)
    await sleep(150) // let the slot contents arrive
    return window
  }

  // Remember what the container holds now, then close it.
  async close (box, window) {
    box.items = readItems(window)
    window.close()
    await sleep(100)
  }

  // A double chest is two blocks and one inventory: only its left half is listed.
  findBoxes () {
    const bot = this.bot
    const found = bot.findBlocks({
      matching: (block) => isContainer(block, this.registry),
      maxDistance: this.radius,
      count: 128,
      useExtraInfo: true
    })
    const boxes = []
    for (const pos of found) {
      const block = bot.blockAt(pos)
      const props = block.getProperties ? block.getProperties() : {}
      if (props.type === 'right') continue
      boxes.push({ pos, name: block.name, double: props.type === 'left', items: [], category: null })
    }
    const distance = (box) => bot.entity.position.distanceTo(box.pos)
    return boxes.sort((a, b) => distance(a) - distance(b))
  }

  async inspect (boxes) {
    for (const box of boxes) {
      if (this.stopped()) break
      try {
        const window = await this.open(box)
        box.slots = window.inventoryStart
        await this.close(box, window)
      } catch (err) {
        box.error = errorText(err)
        this.say(`Cannot open ${box.name} at ${posKey(box.pos)}: ${box.error}`)
      }
    }
    return boxes.filter(box => !box.error)
  }

  // Each category gets the container that already holds most of it; spare
  // containers take the overflow of the largest categories.
  assignHomes (usable) {
    const totals = {}
    for (const box of usable) {
      for (const item of box.items) {
        const category = this.home(item.type)
        totals[category] = (totals[category] || 0) + 1
      }
    }
    const { wanted, merged } = planCategories(totals, usable.length)
    this.merged = merged

    const free = new Set(usable)
    for (const category of wanted) {
      const stacksOf = (box) => box.items.filter(item => this.home(item.type) === category).length
      let best = null
      for (const box of free) {
        if (best === null || stacksOf(box) > stacksOf(best)) best = box
      }
      best.category = category
      free.delete(best)
    }
    let spare = 0
    for (const box of free) {
      box.category = wanted[spare++ % wanted.length]
      box.overflow = true
    }

    for (const box of usable) this.say(`${box.name} at ${posKey(box.pos)} -> ${box.category}${box.overflow ? ' (overflow)' : ''}`)
    for (const [category, host] of Object.entries(merged)) this.say(`${category} shares a container with ${host} (not enough containers)`)
  }

  // Containers of a category, the main one before the overflow ones.
  homesOf (usable, category) {
    return usable
      .filter(box => box.category === category)
      .sort((a, b) => Number(Boolean(a.overflow)) - Number(Boolean(b.overflow)))
  }

  // Take out of `box` everything that belongs elsewhere and has somewhere to go.
  // Returns Map(category -> [[item type, count], ...]) of what the bot now carries.
  async takeMisplaced (box, usable) {
    const carried = new Map()
    const window = await this.open(box)
    for (const item of window.containerItems()) {
      const target = this.home(item.type)
      if (target === box.category || this.bot.inventory.emptySlotCount() <= 1) continue
      if (!this.homesOf(usable, target).some(t => !this.full.has(t))) continue
      try {
        await window.withdraw(item.type, null, item.count)
      } catch (err) {
        this.say(`Could not take ${item.name} x${item.count}: ${errorText(err)}`)
        break
      }
      if (!carried.has(target)) carried.set(target, [])
      carried.get(target).push([item.type, item.count])
    }
    await this.close(box, window)
    return carried
  }

  // Deposit stacks into one container; a stack is [item type, count left to place].
  // Counts what actually arrived: a deposit that throws may still have placed a part.
  async putInto (target, stacks) {
    const window = await this.open(target)
    let placed = 0
    for (const stack of stacks) {
      if (stack[1] <= 0) continue
      const before = countOf(window, stack[0])
      try {
        await window.deposit(stack[0], null, stack[1])
      } catch (err) {
        this.full.add(target)
      }
      const put = Math.max(0, countOf(window, stack[0]) - before)
      stack[1] -= put
      placed += put
      if (this.full.has(target)) break
    }
    await this.close(target, window)
    return placed
  }

  async deliver (carried, usable) {
    let placed = 0
    for (const [category, stacks] of carried) {
      for (const target of this.homesOf(usable, category)) {
        if (this.full.has(target) || !stacks.some(stack => stack[1] > 0)) continue
        try {
          placed += await this.putInto(target, stacks)
        } catch (err) {
          this.say(`Cannot open ${posKey(target.pos)}: ${errorText(err)}`)
        }
      }
    }
    return placed
  }

  // Whatever found no room goes back where it came from.
  async giveBack (box, carried) {
    const back = [...carried.values()].flat().filter(stack => stack[1] > 0)
    if (!back.length) return
    let window
    try {
      window = await this.open(box)
    } catch (err) {
      this.say(`Could not return items to ${posKey(box.pos)}: ${errorText(err)}`)
      return
    }
    for (const stack of back) {
      try {
        await window.deposit(stack[0], null, stack[1])
        stack[1] = 0
      } catch (err) {
        this.say(`${this.registry.items[stack[0]].name} x${stack[1]} stays with the bot: no room anywhere`)
      }
    }
    await this.close(box, window)
  }

  // One pass over all containers. Returns how many items reached their home.
  async round (usable) {
    let placed = 0
    for (const box of usable) {
      if (this.stopped()) break
      if (!this.misplaced(box).length) continue
      let carried
      try {
        carried = await this.takeMisplaced(box, usable)
      } catch (err) {
        this.say(`Cannot reopen ${posKey(box.pos)}: ${errorText(err)}`)
        continue
      }
      if (!carried.size) continue
      placed += await this.deliver(carried, usable)
      await this.giveBack(box, carried)
    }
    return placed
  }

  report (usable) {
    let left = 0
    for (const box of usable) {
      left += this.misplaced(box).length
      const counts = {}
      for (const item of box.items) counts[item.name] = (counts[item.name] || 0) + item.count
      const list = Object.entries(counts).map(([name, n]) => `${name} x${n}`).join(', ')
      this.say(`${box.category} @ ${posKey(box.pos)}: ${list || 'empty'}`)
    }
    this.say(`${this.stopped() ? 'Stopped' : 'Done'}. Moved ${this.moved} items; ${left} stacks still misplaced.`)
    return left
  }

  nothingToDo (boxes, text) {
    this.say(text)
    return { ok: false, containers: boxes, moved: 0, left: 0, summary: this.lines.join('\n') }
  }

  async run () {
    const boxes = this.findBoxes()
    if (boxes.length === 0) return this.nothingToDo(boxes, `No chests or barrels within ${this.radius} blocks.`)
    if (boxes.length === 1) return this.nothingToDo(boxes, `Only one container within ${this.radius} blocks: nothing to sort between.`)

    const usable = await this.inspect(boxes)
    if (usable.length < 2) return this.nothingToDo(boxes, 'Fewer than two containers could be opened.')

    this.assignHomes(usable)
    for (let round = 0; round < MAX_ROUNDS && !this.stopped(); round++) {
      const placed = await this.round(usable)
      this.moved += placed
      if (placed === 0) break
    }
    const left = this.report(usable)
    return { ok: left === 0 && !this.stopped(), containers: boxes, moved: this.moved, left, summary: this.lines.join('\n') }
  }
}

function sortChests (bot, opts = {}) {
  return new Sorter(bot, opts).run()
}

module.exports = sortChests
module.exports.isContainer = isContainer
module.exports.planCategories = planCategories
