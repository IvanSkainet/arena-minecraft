'use strict'
// sort-chests.js against a fake bot: containers are plain arrays, no server.
// Run: node test_sort_chests.js   (NM=<...>/node_modules/ to use another install)
const assert = require('node:assert')
const NM = process.env.NM || ''
const data = require(NM + 'minecraft-data')('1.20.1')
const { Vec3 } = require(NM + 'vec3')
const sorter = require('../skills/sort-chests')
const { categoryOf } = require('../skills/item-category')

const STACK = 64
// no pauses: the fake containers answer at once
const sortChests = (bot, opts) => sorter(bot, { settleMs: 0, ...opts })
const byName = (a, b) => a.localeCompare(b)

function stack (name, count) {
  const item = data.itemsByName[name]
  assert.ok(item, 'no such item in the test data: ' + name)
  return { type: item.id, name, count }
}

// Moves `count` items of one type between two slot lists the way a container
// window does: tops up an unfinished stack first, then takes free slots.
// Throws when the destination runs out of room, like mineflayer does.
function move (from, to, type, count, room) {
  let left = count
  for (const source of from.filter(slot => slot.type === type)) {
    while (left > 0 && source.count > 0) {
      let target = to.find(slot => slot.type === type && slot.count < STACK)
      if (!target) {
        if (to.length >= room) break
        target = { ...source, count: 0 }
        to.push(target)
      }
      const amount = Math.min(left, source.count, STACK - target.count)
      target.count += amount
      source.count -= amount
      left -= amount
    }
  }
  for (let i = from.length - 1; i >= 0; i--) {
    if (from[i].count <= 0) from.splice(i, 1)
  }
  if (left > 0) throw new Error('destination full')
}

// layout: [{ items: [[name, count]], name, props, capacity, at: [x, z] }]
function makeBot (layout, { inventory = [], invSlots = 36, limit = Infinity } = {}) {
  const boxes = layout.map((box, i) => ({
    pos: box.at ? new Vec3(box.at[0], 64, box.at[1]) : new Vec3(i * 2, 64, 0),
    name: box.name || 'chest',
    props: box.props || { type: 'single', facing: 'north' },
    items: (box.items || []).map(([name, count]) => stack(name, count)),
    capacity: box.capacity || 27,
    locked: Boolean(box.locked)
  }))
  const inv = inventory.map(([name, count]) => stack(name, count))
  const at = (pos) => boxes.find(box => box.pos.equals(pos))
  const bot = {
    registry: data,
    entity: { position: new Vec3(0.5, 64, 2.5) },
    opened: [],
    pathfinder: {
      goto: async (goal) => { bot.entity.position = new Vec3(goal.x + 0.5, goal.y, goal.z + 1.5) }
    },
    inventory: { emptySlotCount: () => invSlots - inv.length, items: () => inv },
    findBlocks: ({ count }) => boxes.map(box => box.pos).slice(0, Math.min(count, limit)),
    blockAt: (pos) => {
      const box = at(pos)
      return box ? { name: box.name, position: box.pos, getProperties: () => box.props } : null
    },
    openContainer: async (block) => {
      const box = at(block.position)
      bot.opened.push(box)
      if (box.locked) throw new Error('locked')
      return {
        inventoryStart: box.capacity,
        containerItems: () => box.items.map(slot => ({ ...slot })),
        items: () => inv.map(slot => ({ ...slot })),
        withdraw: async (type, meta, count) => move(box.items, inv, type, count, invSlots),
        deposit: async (type, meta, count) => move(inv, box.items, type, count, box.capacity),
        close: () => {}
      }
    }
  }
  return { bot, boxes, inv }
}

const names = (box) => box.items.map(slot => slot.name).sort(byName)
function totals (boxes, inv) {
  const sum = {}
  for (const slot of boxes.flatMap(box => box.items).concat(inv)) sum[slot.name] = (sum[slot.name] || 0) + slot.count
  return sum
}

async function everythingFindsItsHome () {
  const t = makeBot([
    { items: [['cobblestone', 64], ['iron_ingot', 20], ['bread', 5], ['stick', 10]] },
    { items: [['oak_planks', 40], ['cooked_beef', 7], ['gold_ingot', 9], ['stone_pickaxe', 1]] },
    { items: [['iron_sword', 1], ['apple', 12], ['stone', 50], ['poppy', 4]] },
    { name: 'barrel', props: {}, items: [['wheat_seeds', 3], ['diamond', 2], ['dirt', 30]] },
    { items: [['bow', 1], ['carrot', 9], ['torch', 16]] }
  ], { inventory: [['stone_pickaxe', 1], ['bread', 3]] })
  const before = totals(t.boxes, t.inv)
  const initial = t.boxes.map(box => box.items.map(slot => ({ ...slot })))

  let r = await sortChests(t.bot, { radius: 12 })
  assert.strictEqual(r.ok, true, r.summary)
  assert.deepStrictEqual([r.left, r.stranded, r.truncated], [0, 0, false])
  const found = {}
  for (const container of r.containers) found[container.category] = names(t.boxes.find(box => box.pos.equals(container.pos)))
  assert.deepStrictEqual(found, {
    blocks: ['cobblestone', 'dirt', 'oak_planks', 'stone'],
    materials: ['diamond', 'gold_ingot', 'iron_ingot'],
    food: ['apple', 'bread', 'carrot', 'cooked_beef'],
    gear: ['bow', 'iron_sword', 'stone_pickaxe'],
    ingredients: ['poppy', 'stick', 'torch', 'wheat_seeds']
  })
  assert.deepStrictEqual(totals(t.boxes, t.inv), before, 'nothing created or lost')
  assert.deepStrictEqual(totals([], t.inv), { stone_pickaxe: 1, bread: 3 }, "the bot's own pickaxe and bread stay with the bot")

  // only misplaced items travel: what already sits in its home container is not touched
  let misplaced = 0
  for (const container of r.containers) {
    const index = t.boxes.findIndex(box => box.pos.equals(container.pos))
    for (const slot of initial[index]) {
      if (categoryOf(data.items[slot.type], data) !== container.category) misplaced += slot.count
    }
  }
  assert.strictEqual(r.moved, misplaced)
  assert.match(r.summary, /Done\. Moved \d+ items; 0 stacks/)

  // a second run finds nothing to do
  r = await sortChests(t.bot, { radius: 12 })
  assert.deepStrictEqual([r.ok, r.moved, r.left], [true, 0, 0])
}

async function fewerContainersThanCategories () {
  // the small categories share with ingredients
  let t = makeBot([
    { items: [['cobblestone', 64], ['stone', 10], ['dirt', 5], ['bread', 5], ['stick', 1]] },
    { items: [['oak_planks', 40], ['iron_sword', 1], ['poppy', 2], ['torch', 3]] }
  ])
  let r = await sortChests(t.bot, {})
  assert.strictEqual(r.left, 0, r.summary)
  assert.deepStrictEqual(r.containers.map(c => c.category).sort(byName), ['blocks', 'ingredients'])
  assert.deepStrictEqual(names(t.boxes[0]), ['cobblestone', 'dirt', 'oak_planks', 'stone'])
  assert.match(r.summary, /shares a container with ingredients/)

  // no ingredients at all: every category without a container moves in with the
  // smallest one that has a container (and not with another homeless one)
  const plan = sorter.planCategories
  assert.deepStrictEqual(plan({ blocks: 9, materials: 5, food: 3, gear: 1 }, 2), { wanted: ['blocks', 'materials'], merged: { food: 'materials', gear: 'materials' } })
  assert.deepStrictEqual(plan({ blocks: 9, ingredients: 1, food: 3, gear: 2 }, 2), { wanted: ['blocks', 'ingredients'], merged: { food: 'ingredients', gear: 'ingredients' } })
  assert.deepStrictEqual(plan({ blocks: 2, ingredients: 9, food: 3 }, 3), { wanted: ['ingredients', 'food', 'blocks'], merged: {} })
  assert.deepStrictEqual(plan({ ingredients: 1, blocks: 5, food: 3 }, 1), { wanted: ['ingredients'], merged: { blocks: 'ingredients', food: 'ingredients' } })
  t = makeBot([
    { items: [['cobblestone', 64], ['stone', 10], ['dirt', 5], ['bread', 5], ['iron_sword', 1]] },
    { items: [['iron_ingot', 4], ['gold_ingot', 4], ['oak_planks', 3], ['apple', 2]] }
  ])
  r = await sortChests(t.bot, {})
  assert.strictEqual(r.left, 0, r.summary)
  assert.deepStrictEqual(names(t.boxes[0]), ['cobblestone', 'dirt', 'oak_planks', 'stone'])
  assert.deepStrictEqual(names(t.boxes[1]), ['apple', 'bread', 'gold_ingot', 'iron_ingot', 'iron_sword'])
}

async function doubleChests () {
  // a chest facing north: its left half has the partner to the east (clockwise)
  const partner = sorter.partnerOf
  assert.deepStrictEqual(partner(new Vec3(0, 64, 0), { type: 'left', facing: 'north' }), new Vec3(1, 64, 0))
  assert.deepStrictEqual(partner(new Vec3(1, 64, 0), { type: 'right', facing: 'north' }), new Vec3(0, 64, 0))
  assert.deepStrictEqual(partner(new Vec3(0, 64, 0), { type: 'left', facing: 'east' }), new Vec3(0, 64, 1))
  assert.deepStrictEqual(partner(new Vec3(0, 64, 0), { type: 'right', facing: 'south' }), new Vec3(1, 64, 0))
  assert.strictEqual(partner(new Vec3(0, 64, 0), { type: 'single', facing: 'north' }), null)
  assert.strictEqual(partner(new Vec3(0, 64, 0), {}), null)

  // both halves in range: one container, opened by its left half; overrides decide the category
  let t = makeBot([
    { at: [0, 0], props: { type: 'left', facing: 'north' }, capacity: 54, items: [['stick', 10], ['cobblestone', 5]] },
    { at: [1, 0], props: { type: 'right', facing: 'north' }, capacity: 54, items: [['bread', 1]] },
    { at: [4, 0], items: [['stone', 5], ['string', 2]] }
  ])
  let r = await sortChests(t.bot, { overrides: { stick: 'blocks', string: 'blocks' } })
  assert.strictEqual(r.containers.length, 2, 'the right half is not listed separately')
  assert.ok(!t.bot.opened.includes(t.boxes[1]))
  assert.ok(r.containers.every(c => c.category === 'blocks'), 'one category, the spare container is overflow')
  assert.strictEqual(r.left, 0)

  // only the right half is in range: the chest is still sorted
  t = makeBot([
    { at: [1, 0], props: { type: 'right', facing: 'north' }, capacity: 54, items: [['stone', 5], ['bread', 2]] },
    { at: [4, 0], items: [['apple', 5], ['dirt', 2]] }
  ])
  r = await sortChests(t.bot, {})
  assert.strictEqual(r.containers.length, 2)
  assert.deepStrictEqual([r.ok, r.left], [true, 0], r.summary)
}

async function noRoom () {
  // a full home: what does not fit goes back, and the result says so
  let t = makeBot([
    { capacity: 2, items: [['cobblestone', 64], ['stone', 64]] },
    { items: [['dirt', 64], ['iron_ingot', 3], ['gold_ingot', 3], ['diamond', 3]] }
  ])
  let before = totals(t.boxes, t.inv)
  let r = await sortChests(t.bot, {})
  assert.deepStrictEqual([r.ok, r.left, r.stranded], [false, 1, 0], r.summary)
  assert.deepStrictEqual(totals(t.boxes, t.inv), before)
  assert.strictEqual(t.inv.length, 0, 'the bot does not walk away with the dirt')
  assert.match(r.summary, /takes no more/)

  // the source cannot be reopened either: the items stay with the bot and the result is not ok
  t = makeBot([
    { capacity: 2, items: [['cobblestone', 64], ['stone', 64]] },
    { items: [['dirt', 64], ['iron_ingot', 3], ['gold_ingot', 3], ['diamond', 3]] }
  ])
  before = totals(t.boxes, t.inv)
  const open = t.bot.openContainer
  let opens = 0
  t.bot.openContainer = async (block) => {
    // box 1 is opened to look inside, then to take the dirt out; after that it jams
    if (block.position.equals(t.boxes[1].pos) && ++opens > 2) throw new Error('jammed')
    return open(block)
  }
  r = await sortChests(t.bot, {})
  assert.deepStrictEqual([r.ok, r.stranded], [false, 64], r.summary)
  assert.deepStrictEqual(totals([], t.inv), { dirt: 64 })
  assert.deepStrictEqual(totals(t.boxes, t.inv), before)
  assert.match(r.summary, /64 items could not be put anywhere/)
}

// Transfers that move only a part, a home that has room for one item but not
// for another, and the bot's own items that look like the ones being sorted.
async function partialTransfersAndLookalikes () {
  // a home without a free slot still takes what fits into a stack that is not full
  const iron = Array.from({ length: 26 }, () => ['iron_ingot', 64])
  let t = makeBot([
    { items: [...iron, ['gold_ingot', 32]] },
    { items: [['dirt', 64], ['dirt', 64], ['iron_ingot', 10], ['gold_ingot', 10]] }
  ])
  let before = totals(t.boxes, t.inv)
  const ironId = data.itemsByName.iron_ingot.id
  let ironTrips = 0
  const openCounted = t.bot.openContainer
  t.bot.openContainer = async (block) => {
    const window = await openCounted(block)
    const withdraw = window.withdraw
    window.withdraw = (type, meta, count) => {
      if (type === ironId) ironTrips++
      return withdraw(type, meta, count)
    }
    return window
  }
  let r = await sortChests(t.bot, {})
  assert.deepStrictEqual([r.moved, r.left, r.stranded, r.ok], [10, 1, 0, false], r.summary)
  assert.match(r.summary, /takes no more iron_ingot/)
  assert.strictEqual(ironTrips, 1, 'what its home has refused is not taken out a second time')
  assert.deepStrictEqual(totals(t.boxes, t.inv), before)
  assert.strictEqual(t.inv.length, 0)

  // a refusal is forgotten once something is taken out of that container
  t = makeBot([
    { items: [['dirt', 64], ['dirt', 64], ['iron_ingot', 10]] },
    { items: [['apple', 5], ['carrot', 3]] },
    { capacity: 2, items: [['gold_ingot', 64], ['bread', 5]] }
  ])
  before = totals(t.boxes, t.inv)
  r = await sortChests(t.bot, {})
  assert.deepStrictEqual([r.ok, r.left, r.moved], [true, 0, 15], r.summary)
  assert.deepStrictEqual(names(t.boxes[2]), ['gold_ingot', 'iron_ingot'])
  assert.deepStrictEqual(totals(t.boxes, t.inv), before)

  // a withdrawal that fails half-way: the part that came out is carried on, not forgotten in the inventory
  t = makeBot([
    { items: [['dirt', 64], ['dirt', 64], ['iron_ingot', 40]] },
    { items: [['gold_ingot', 64], ['gold_ingot', 64]] }
  ])
  before = totals(t.boxes, t.inv)
  let open = t.bot.openContainer
  let cut = true
  t.bot.openContainer = async (block) => {
    const window = await open(block)
    const withdraw = window.withdraw
    window.withdraw = async (type, meta, count) => {
      if (!cut) return withdraw(type, meta, count)
      cut = false
      await withdraw(type, meta, 15)
      throw new Error('the window was closed')
    }
    return window
  }
  r = await sortChests(t.bot, {})
  assert.match(r.summary, /Could not take iron_ingot x25: the window was closed/)
  assert.deepStrictEqual([r.ok, r.left, r.moved, r.stranded], [true, 0, 40, 0], r.summary)
  assert.strictEqual(t.inv.length, 0, 'nothing is left with the bot')
  assert.deepStrictEqual(totals(t.boxes, t.inv), before)

  // going back: the source filled up meanwhile and takes only a part; only the rest counts as stranded
  t = makeBot([
    { capacity: 3, items: [['dirt', 64], ['dirt', 32], ['iron_ingot', 64]] },
    { capacity: 1, items: [['gold_ingot', 64]] }
  ])
  open = t.bot.openContainer
  t.bot.openContainer = async (block) => {
    // while the bot stands at the full materials chest, somebody puts 48 iron into the slot it emptied
    if (block.position.equals(t.boxes[1].pos) && t.inv.length && !t.boxes[0].items.some(slot => slot.name === 'iron_ingot')) {
      t.boxes[0].items.push(stack('iron_ingot', 48))
    }
    return open(block)
  }
  r = await sortChests(t.bot, {})
  assert.deepStrictEqual([r.ok, r.stranded], [false, 48], r.summary)
  assert.match(r.summary, /iron_ingot x48 stays with the bot/)
  assert.deepStrictEqual(totals([], t.inv), { iron_ingot: 48 })

  // the bot's own sword and a differently enchanted one in a chest: the chest's sword is left alone
  t = makeBot([
    { items: [['dirt', 64], ['dirt', 64], ['diamond_sword', 1], ['iron_ingot', 3]] },
    { items: [['iron_pickaxe', 1], ['bow', 1]] },
    { items: [['gold_ingot', 9]] }
  ], { inventory: [['diamond_sword', 1]] })
  t.inv[0].nbt = { name: 'Excalibur' }
  t.boxes[0].items[2].nbt = { name: 'Durendal' }
  r = await sortChests(t.bot, {})
  assert.deepStrictEqual([r.ok, r.left, r.moved], [false, 1, 3], r.summary)
  assert.match(r.summary, /Left diamond_sword where it is/)
  assert.deepStrictEqual(t.inv.map(slot => slot.nbt), [{ name: 'Excalibur' }], 'the bot keeps its own sword')
  assert.deepStrictEqual(t.boxes[0].items.find(slot => slot.name === 'diamond_sword').nbt, { name: 'Durendal' })
  // an identical one (same data) is no reason to hold back
  t = makeBot([
    { items: [['dirt', 64], ['dirt', 64], ['diamond_sword', 1]] },
    { items: [['iron_pickaxe', 1], ['bow', 1]] }
  ], { inventory: [['diamond_sword', 1]] })
  r = await sortChests(t.bot, {})
  assert.deepStrictEqual([r.ok, r.moved], [true, 1], r.summary)
  assert.deepStrictEqual(totals([], t.inv), { diamond_sword: 1 })
  // the same type with another metadata value counts as different too
  t = makeBot([
    { items: [['dirt', 64], ['dirt', 64], ['diamond_sword', 1]] },
    { items: [['iron_pickaxe', 1], ['bow', 1]] }
  ], { inventory: [['diamond_sword', 1]] })
  t.inv[0].metadata = 3
  r = await sortChests(t.bot, {})
  assert.deepStrictEqual([r.ok, r.moved, r.left], [false, 0, 1], r.summary)
}

async function edges () {
  let t = makeBot([{ items: [['stone', 1]] }])
  let r = await sortChests(t.bot, {})
  assert.deepStrictEqual([r.ok, r.moved], [false, 0])
  assert.match(r.summary, /Only one container/)

  t = makeBot([])
  assert.match((await sortChests(t.bot, {})).summary, /No chests or barrels/)

  t = makeBot([{}, {}, {}])
  r = await sortChests(t.bot, {})
  assert.deepStrictEqual([r.ok, r.moved, r.left], [true, 0, 0], 'nothing is out of place')
  assert.match(r.summary, /All containers are empty/)
  assert.ok(!r.summary.includes('undefined'))

  // a container that cannot be opened is reported and skipped
  t = makeBot([{ items: [['stone', 1], ['bread', 1]] }, { items: [['apple', 1], ['dirt', 1]] }, { items: [['stick', 1]], locked: true }])
  r = await sortChests(t.bot, {})
  assert.match(r.summary, /Cannot open chest at 4,64,0: locked/)
  assert.deepStrictEqual([r.left, r.unopened, r.ok], [0, 1, false], 'what the shut container holds is unknown: not done')
  t = makeBot([{}, {}, { items: [['stick', 1]], locked: true }])
  r = await sortChests(t.bot, {})
  assert.deepStrictEqual([r.ok, r.unopened], [false, 1], r.summary)
  assert.match(r.summary, /The containers that could be opened are empty/)

  // an interrupt stops the work
  t = makeBot([{ items: [['stone', 1], ['bread', 1]] }, { items: [['apple', 1], ['dirt', 1]] }])
  t.bot.interrupt_code = true
  r = await sortChests(t.bot, {})
  assert.deepStrictEqual([r.ok, r.moved], [false, 0])
  assert.match(r.summary, /Stopped before all containers were looked into/)
  assert.strictEqual(t.bot.opened.length, 0)
  // ... also in the middle of it: what was already carried is still put down
  t = makeBot([{ items: [['stone', 1], ['bread', 1]] }, { items: [['apple', 1], ['dirt', 1]] }, { items: [['stick', 1], ['bow', 1]] }])
  const before = totals(t.boxes, t.inv)
  let asked = 0
  r = await sortChests(t.bot, { shouldStop: () => ++asked > 6 })
  assert.deepStrictEqual([r.ok, r.moved, r.left], [false, 1, 1], 'stopped half way')
  assert.match(r.summary, /Stopped\. Moved \d+ items/)
  assert.deepStrictEqual(totals(t.boxes, t.inv), before)
  assert.strictEqual(t.inv.length, 0, 'nothing is left in the hands of an interrupted bot')

  // more containers than the sorter handles: it says so and does not claim to be complete
  const many = Array.from({ length: 130 }, (unused, i) => ({ at: [i % 13, Math.floor(i / 13) * 2], items: i < 2 ? [['stone', 1], ['bread', 1]] : [] }))
  t = makeBot(many)
  r = await sortChests(t.bot, {})
  assert.strictEqual(r.containers.length, 128)
  assert.deepStrictEqual([r.ok, r.truncated, r.left], [false, true, 0], r.summary.split('\n').slice(-3).join(' | '))
  assert.match(r.summary, /More than 128 containers/)
}

async function main () {
  await everythingFindsItsHome()
  await fewerContainersThanCategories()
  await doubleChests()
  await noRoom()
  await partialTransfersAndLookalikes()
  await edges()
  console.log('RESULT PASS')
}
main().catch(err => {
  console.error(err)
  process.exit(1)
})
