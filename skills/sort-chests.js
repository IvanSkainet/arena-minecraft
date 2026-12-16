'use strict'
// Sorts the containers around the bot by item category.
//
// Works on any mineflayer bot that has the pathfinder plugin loaded (Mindcraft
// and minecraft-agent-harness both do). Nothing here is specific to a modpack:
// containers are recognised by name and by tag, categories come from
// item-category.js.
//
//   const result = await sortChests(bot, { radius: 12 })
//   result.summary     text for a person or a language model
//   result.ok          everything is in its place (false too when there was nothing to sort between)
//   result.moved       items carried to their home container
//   result.left        stacks still in a wrong container
//   result.stranded    items left in the bot's inventory: no container took them
//   result.unopened    containers that could not be opened: what is in them is unknown
//   result.truncated   there were more containers than the sorter handles at once
//
// Steps: look into every container; give each category a home (the container
// that already holds most of it); then carry misplaced stacks to their home.
// Only what was taken out of containers is put back: the bot's own inventory
// is never deposited. Items are moved by type and count, so a stack is left
// where it is when the bot carries an item of the same type with other data
// (another enchantment, another name): the two could not be told apart.
const { categoryOf, CATEGORIES } = require('./item-category')

const CONTAINER_NAMES = /(^|:)(chest|trapped_chest|barrel)$/
const CONTAINER_TAGS = /^(forge|c):(chests|barrels)(\/(wooden|trapped))?$/
const NOT_CONTAINER = /ender_chest/
const MAX_ROUNDS = 12
const MAX_CONTAINERS = 128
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

// Where the other half of a double chest is. The halves are named from the
// chest's own point of view: the partner of a 'left' half is clockwise of the
// direction the chest faces, the partner of a 'right' half counter-clockwise.
const CLOCKWISE = { north: [1, 0], east: [0, 1], south: [-1, 0], west: [0, -1] }
function partnerOf (pos, props) {
  const step = CLOCKWISE[props.facing]
  if (!step || (props.type !== 'left' && props.type !== 'right')) return null
  const sign = props.type === 'left' ? 1 : -1
  return pos.offset(step[0] * sign, 0, step[1] * sign)
}

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms))
const posKey = (p) => `${p.x},${p.y},${p.z}`
const errorText = (err) => String(err?.message || err)
const readItems = (window) => window.containerItems().map(item => ({ type: item.type, name: item.name, count: item.count }))

function countIn (items, type) {
  let count = 0
  for (const item of items) {
    if (item.type === type) count += item.count
  }
  return count
}
const countOf = (window, type) => countIn(window.containerItems(), type) // in the container
const heldCount = (window, type) => countIn(window.items(), type) // with the bot
const dataOf = (item) => JSON.stringify([item.metadata ?? 0, item.nbt ?? null])

// Runs one withdraw or deposit and measures what it moved with `count()` taken
// before and after: a transfer that throws may still have moved a part.
async function transfer (action, count) {
  const before = count()
  let failure = null
  try {
    await action()
  } catch (err) {
    failure = err
  }
  return { moved: Math.max(0, count() - before), failure }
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
  lines = []
  merged = {} // category without a container -> the category it shares with
  refused = new Map() // container -> item types it had no room for (forgotten when something is taken out of it)
  lookalikes = new Set() // item types left alone because the bot carries a different one of the same type
  unopened = 0 // containers that could not be opened
  moved = 0 // items that reached their home
  stranded = 0 // items taken out that could be put nowhere: they stay with the bot
  truncated = false // more containers around than MAX_CONTAINERS

  constructor (bot, opts) {
    this.bot = bot
    this.registry = bot.registry
    this.radius = opts.radius || 12
    this.reach = opts.reach || 3
    this.overrides = opts.overrides || null
    // pause after opening a container, for its contents to arrive; and a shorter one after closing
    this.settleMs = opts.settleMs ?? 150
    this.opts = opts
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
    await sleep(this.settleMs)
    return window
  }

  // Remember what the container holds now, then close it.
  async close (box, window) {
    box.items = readItems(window)
    window.close()
    await sleep(Math.round(this.settleMs * 2 / 3))
  }

  // A double chest is two blocks and one inventory: it is listed once, by its
  // left half, or by the right one when the left half is outside the radius.
  findBoxes () {
    const bot = this.bot
    const found = bot.findBlocks({
      matching: (block) => isContainer(block, this.registry),
      maxDistance: this.radius,
      count: MAX_CONTAINERS + 1,
      useExtraInfo: true
    })
    this.truncated = found.length > MAX_CONTAINERS
    const nearest = found.slice(0, MAX_CONTAINERS)
    const listed = new Set(nearest.map(posKey))
    const boxes = []
    for (const pos of nearest) {
      const block = bot.blockAt(pos)
      const props = block.getProperties ? block.getProperties() : {}
      const partner = partnerOf(pos, props)
      if (props.type === 'right' && partner && listed.has(posKey(partner))) continue
      boxes.push({ pos, name: block.name, double: Boolean(partner), items: [], category: null })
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
      if (target === box.category || !this.mayTake(window, item, this.homesOf(usable, target))) continue
      const { moved: taken, failure } = await transfer(() => window.withdraw(item.type, null, item.count), () => heldCount(window, item.type))
      if (taken > 0) {
        if (!carried.has(target)) carried.set(target, [])
        carried.get(target).push([item.type, taken])
        this.refused.delete(box) // there is room in it again
      }
      if (failure) {
        this.say(`Could not take ${item.name} x${item.count - taken}: ${errorText(failure)}`)
        break
      }
    }
    await this.close(box, window)
    return carried
  }

  // Room in the inventory, a home that still accepts this item, and no risk of mixing it up.
  mayTake (window, item, homes) {
    if (this.bot.inventory.emptySlotCount() <= 1) return false
    if (!homes.some(home => !this.refuses(home, item.type))) return false
    return !this.hasLookalike(window, item)
  }

  refuses (box, type) {
    return Boolean(this.refused.get(box)?.has(type))
  }

  // The bot's own item of the same type but with other data: a deposit by type
  // could put that one into the container instead of the one taken out.
  hasLookalike (window, item) {
    const data = dataOf(item)
    if (!window.items().some(own => own.type === item.type && dataOf(own) !== data)) return false
    if (!this.lookalikes.has(item.type)) {
      this.lookalikes.add(item.type)
      this.say(`Left ${item.name} where it is: the bot carries another ${item.name} with different data, and the two could be mixed up.`)
    }
    return true
  }

  // Deposit stacks into one container; a stack is [item type, count left to place].
  // Counts what actually arrived: a deposit that throws may still have placed a part.
  async putInto (target, stacks) {
    const window = await this.open(target)
    let placed = 0
    for (const stack of stacks) {
      if (stack[1] <= 0 || this.refuses(target, stack[0])) continue
      const { moved, failure } = await transfer(() => window.deposit(stack[0], null, stack[1]), () => countOf(window, stack[0]))
      if (failure) {
        // mineflayer throws when the container has no room for all of it. Another
        // item may still fit (into a stack that is not full), so the rest is tried.
        if (!this.refused.has(target)) this.refused.set(target, new Set())
        this.refused.get(target).add(stack[0])
        this.say(`${target.name} at ${posKey(target.pos)} takes no more ${this.registry.items[stack[0]].name}: ${errorText(failure)}`)
      }
      stack[1] -= moved
      placed += moved
    }
    await this.close(target, window)
    return placed
  }

  async deliver (carried, usable) {
    let placed = 0
    for (const [category, stacks] of carried) {
      for (const target of this.homesOf(usable, category)) {
        if (!stacks.some(stack => stack[1] > 0 && !this.refuses(target, stack[0]))) continue
        try {
          placed += await this.putInto(target, stacks)
        } catch (err) {
          this.say(`Cannot open ${posKey(target.pos)}: ${errorText(err)}`)
        }
      }
    }
    return placed
  }

  // Whatever found no room goes back where it came from. What cannot go back
  // either stays with the bot and is counted as stranded.
  async giveBack (box, carried) {
    const back = [...carried.values()].flat().filter(stack => stack[1] > 0)
    if (!back.length) return
    let window = null
    try {
      window = await this.open(box)
    } catch (err) {
      this.say(`Could not return items to ${posKey(box.pos)}: ${errorText(err)}`)
    }
    for (const stack of back) {
      const { moved, failure } = window
        ? await transfer(() => window.deposit(stack[0], null, stack[1]), () => countOf(window, stack[0]))
        : { moved: 0, failure: new Error('the container cannot be opened') }
      const kept = stack[1] - moved
      if (!failure || kept <= 0) continue
      this.stranded += kept
      this.say(`${this.registry.items[stack[0]].name} x${kept} stays with the bot: ${errorText(failure)}`)
    }
    if (window) await this.close(box, window)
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
    if (this.stranded) this.say(`${this.stranded} items could not be put anywhere and are in the bot's inventory.`)
    if (this.truncated) this.say(`More than ${MAX_CONTAINERS} containers around: only the nearest ${MAX_CONTAINERS} were sorted.`)
    this.say(`${this.stopped() ? 'Stopped' : 'Done'}. Moved ${this.moved} items; ${left} stacks still misplaced.`)
    return left
  }

  result (boxes, ok, left) {
    return {
      ok,
      containers: boxes,
      moved: this.moved,
      left,
      stranded: this.stranded,
      unopened: this.unopened,
      truncated: this.truncated,
      summary: this.lines.join('\n')
    }
  }

  nothingToDo (boxes, text) {
    this.say(text)
    return this.result(boxes, false, 0)
  }

  async run () {
    const boxes = this.findBoxes()
    if (boxes.length === 0) return this.nothingToDo(boxes, `No chests or barrels within ${this.radius} blocks.`)
    if (boxes.length === 1) return this.nothingToDo(boxes, `Only one container within ${this.radius} blocks: nothing to sort between.`)

    const usable = await this.inspect(boxes)
    // interrupted while looking: the containers not reached yet are unknown, not empty
    if (this.stopped()) return this.nothingToDo(boxes, 'Stopped before all containers were looked into.')
    this.unopened = boxes.length - usable.length
    if (usable.length < 2) return this.nothingToDo(boxes, 'Fewer than two containers could be opened.')
    if (usable.every(box => box.items.length === 0)) {
      this.say(this.unopened ? 'The containers that could be opened are empty: nothing to sort.' : 'All containers are empty: nothing to sort.')
      return this.result(boxes, !this.truncated && this.unopened === 0, 0)
    }

    this.assignHomes(usable)
    for (let round = 0; round < MAX_ROUNDS && !this.stopped(); round++) {
      const placed = await this.round(usable)
      this.moved += placed
      if (placed === 0) break
    }
    const left = this.report(usable)
    // a container that stayed shut may hold anything: the job cannot be called done
    const complete = left === 0 && this.stranded === 0 && this.unopened === 0 && !this.truncated && !this.stopped()
    return this.result(boxes, complete, left)
  }
}

function sortChests (bot, opts = {}) {
  return new Sorter(bot, opts).run()
}

module.exports = sortChests
module.exports.isContainer = isContainer
module.exports.planCategories = planCategories
module.exports.partnerOf = partnerOf
