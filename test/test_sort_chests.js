'use strict'
// sort-chests.js against a fake bot: containers are plain arrays, no server.
// Run: NM=<...>/node_modules/ node test_sort_chests.js   (needs minecraft-data, vec3)
const assert = require('node:assert')
const NM = process.env.NM || ''
const data = require(NM + 'minecraft-data')('1.20.1')
const { Vec3 } = require(NM + 'vec3')
const sortChests = require('../skills/sort-chests')

const id = (name) => data.itemsByName[name].id
const stack = (name, count) => ({ type: id(name), name, count })

function makeBot (layout, { inventory = [], invSlots = 36, capacity = 27 } = {}) {
  const boxes = layout.map((b, i) => ({ pos: new Vec3(i * 2, 64, 0), name: b.name || 'chest', props: b.props || { type: 'single' }, items: b.items.map(([n, c]) => stack(n, c)), capacity: b.capacity || capacity }))
  const inv = inventory.map(([n, c]) => stack(n, c))
  const at = (pos) => boxes.find(b => b.pos.equals(pos))
  const opened = []
  const move = (from, to, type, count, room) => {
    let left = count
    for (const s of from.filter(s => s.type === type)) {
      if (!left) break
      const take = Math.min(left, s.count)
      const same = to.find(t => t.type === type && t.count < 64)
      if (same) { const fit = Math.min(take, 64 - same.count); same.count += fit; s.count -= fit; left -= fit; if (fit < take && to.length < room) { to.push({ ...s, count: take - fit }); s.count -= take - fit; left -= take - fit } } else if (to.length < room) { to.push({ ...s, count: take }); s.count -= take; left -= take } else break
    }
    for (let i = from.length - 1; i >= 0; i--) if (from[i].count <= 0) from.splice(i, 1)
    if (left) throw new Error('destination full')
  }
  const bot = {
    registry: data,
    entity: { position: new Vec3(0.5, 64, 2.5) },
    pathfinder: { goto: async (goal) => { bot.entity.position = new Vec3(goal.x + 0.5, goal.y, goal.z + 1.5); bot.walks++ } },
    walks: 0,
    opened,
    inventory: { emptySlotCount: () => invSlots - inv.length, items: () => inv },
    findBlocks: () => boxes.map(b => b.pos),
    blockAt: (pos) => { const b = at(pos); return b ? { name: b.name, position: b.pos, getProperties: () => b.props } : null },
    openContainer: async (block) => {
      const b = at(block.position); opened.push(b)
      if (b.locked) throw new Error('locked')
      return {
        inventoryStart: b.capacity,
        containerItems: () => b.items.map(s => ({ ...s })),
        withdraw: async (type, meta, count) => move(b.items, inv, type, count, invSlots),
        deposit: async (type, meta, count) => move(inv, b.items, type, count, b.capacity),
        close: () => {}
      }
    }
  }
  return { bot, boxes, inv }
}
const names = (box) => box.items.map(s => s.name).sort()
const total = (boxes, inv) => { const t = {}; for (const s of boxes.flatMap(b => b.items).concat(inv)) t[s.name] = (t[s.name] || 0) + s.count; return t }

async function main () {
  // five categories, five containers: everything ends up with its own kind
  let t = makeBot([
    { items: [['cobblestone', 64], ['iron_ingot', 20], ['bread', 5], ['stick', 10]] },
    { items: [['oak_planks', 40], ['cooked_beef', 7], ['gold_ingot', 9], ['stone_pickaxe', 1]] },
    { items: [['iron_sword', 1], ['apple', 12], ['stone', 50], ['poppy', 4]] },
    { name: 'barrel', props: {}, items: [['wheat_seeds', 3], ['diamond', 2], ['dirt', 30]] },
    { items: [['bow', 1], ['carrot', 9], ['torch', 16]] }
  ], { inventory: [['stone_pickaxe', 1], ['bread', 3]] })
  const before = total(t.boxes, t.inv)
  const initial = t.boxes.map(b => b.items.map(i => ({ ...i })))
  let r = await sortChests(t.bot, { radius: 12 })
  assert.strictEqual(r.ok, true, r.summary)
  assert.strictEqual(r.left, 0)
  const byCategory = Object.fromEntries(r.containers.map(c => [c.category, names(t.boxes.find(b => b.pos.equals(c.pos)))]))
  assert.deepStrictEqual(byCategory.blocks, ['cobblestone', 'dirt', 'oak_planks', 'stone'])
  assert.deepStrictEqual(byCategory.materials, ['diamond', 'gold_ingot', 'iron_ingot'])
  assert.deepStrictEqual(byCategory.food, ['apple', 'bread', 'carrot', 'cooked_beef'])
  assert.deepStrictEqual(byCategory.gear, ['bow', 'iron_sword', 'stone_pickaxe'])
  assert.deepStrictEqual(byCategory.ingredients, ['poppy', 'stick', 'torch', 'wheat_seeds'])
  assert.deepStrictEqual(total(t.boxes, t.inv), before, 'nothing created or lost')
  assert.deepStrictEqual(t.inv.map(s => [s.name, s.count]).sort(), [['bread', 3], ['stone_pickaxe', 1]], "the bot's own pickaxe and bread stay with the bot")
  // only misplaced items travel: what already sits in its home container is not touched
  const { categoryOf } = require('../skills/item-category')
  let misplaced = 0
  r.containers.forEach((c) => { const i = t.boxes.findIndex(b => b.pos.equals(c.pos)); for (const item of initial[i]) if (categoryOf(data.items[item.type], data) !== c.category) misplaced += item.count })
  assert.strictEqual(r.moved, misplaced)
  assert.match(r.summary, /Done\. Moved \d+ items; 0 stacks/)
  // a second run finds nothing to do
  r = await sortChests(t.bot, { radius: 12 })
  assert.deepStrictEqual([r.ok, r.moved, r.left], [true, 0, 0])

  // two containers, four categories: the small ones share with ingredients
  t = makeBot([
    { items: [['cobblestone', 64], ['stone', 10], ['dirt', 5], ['bread', 5], ['stick', 1]] },
    { items: [['oak_planks', 40], ['iron_sword', 1], ['poppy', 2], ['torch', 3]] }
  ])
  r = await sortChests(t.bot, {})
  assert.strictEqual(r.left, 0, r.summary)
  assert.deepStrictEqual(r.containers.map(c => c.category).sort(), ['blocks', 'ingredients'])
  const blocksBox = t.boxes.find(b => names(b).includes('cobblestone'))
  assert.deepStrictEqual(names(blocksBox), ['cobblestone', 'dirt', 'oak_planks', 'stone'])
  assert.match(r.summary, /shares a container with ingredients/)

  // no ingredients at all: every category without a container moves in with the
  // smallest one that has a container (and not with another homeless one)
  assert.deepStrictEqual(sortChests.planCategories({ blocks: 9, materials: 5, food: 3, gear: 1 }, 2), { wanted: ['blocks', 'materials'], merged: { food: 'materials', gear: 'materials' } })
  assert.deepStrictEqual(sortChests.planCategories({ blocks: 9, ingredients: 1, food: 3, gear: 2 }, 2), { wanted: ['blocks', 'ingredients'], merged: { food: 'ingredients', gear: 'ingredients' } })
  assert.deepStrictEqual(sortChests.planCategories({ blocks: 2, ingredients: 9, food: 3 }, 3), { wanted: ['ingredients', 'food', 'blocks'], merged: {} })
  assert.deepStrictEqual(sortChests.planCategories({ ingredients: 1, blocks: 5, food: 3 }, 1), { wanted: ['ingredients'], merged: { blocks: 'ingredients', food: 'ingredients' } })
  t = makeBot([
    { items: [['cobblestone', 64], ['stone', 10], ['dirt', 5], ['bread', 5], ['iron_sword', 1]] },
    { items: [['iron_ingot', 4], ['gold_ingot', 4], ['oak_planks', 3], ['apple', 2]] }
  ])
  r = await sortChests(t.bot, {})
  assert.strictEqual(r.left, 0, r.summary)
  assert.deepStrictEqual(names(t.boxes[0]), ['cobblestone', 'dirt', 'oak_planks', 'stone'])
  assert.deepStrictEqual(names(t.boxes[1]), ['apple', 'bread', 'gold_ingot', 'iron_ingot', 'iron_sword'])

  // a double chest is one container; overrides decide the category
  t = makeBot([
    { props: { type: 'left' }, capacity: 54, items: [['stick', 10], ['cobblestone', 5]] },
    { props: { type: 'right' }, capacity: 54, items: [['bread', 1]] },
    { items: [['stone', 5], ['string', 2]] }
  ])
  r = await sortChests(t.bot, { overrides: { stick: 'blocks', string: 'blocks' } })
  assert.strictEqual(r.containers.length, 2, 'the right half is not opened separately')
  assert.ok(!t.bot.opened.includes(t.boxes[1]))
  assert.strictEqual(r.containers.every(c => c.category === 'blocks'), true, 'one category, the spare container is overflow')
  assert.strictEqual(r.left, 0)

  // a full home: what does not fit goes back, and the result says so
  t = makeBot([
    { capacity: 2, items: [['cobblestone', 64], ['stone', 64]] },
    { items: [['dirt', 64], ['iron_ingot', 3], ['gold_ingot', 3], ['diamond', 3]] }
  ])
  const sum = total(t.boxes, t.inv)
  r = await sortChests(t.bot, {})
  assert.strictEqual(r.ok, false)
  assert.strictEqual(r.left, 1, r.summary)
  assert.deepStrictEqual(total(t.boxes, t.inv), sum)
  assert.strictEqual(t.inv.length, 0, 'the bot does not walk away with the dirt')

  // nothing to sort between
  t = makeBot([{ items: [['stone', 1]] }])
  r = await sortChests(t.bot, {})
  assert.deepStrictEqual([r.ok, r.moved], [false, 0]); assert.match(r.summary, /Only one container/)
  t = makeBot([])
  assert.match((await sortChests(t.bot, {})).summary, /No chests or barrels/)

  // a container that cannot be opened is reported and skipped
  t = makeBot([{ items: [['stone', 1], ['bread', 1]] }, { items: [['apple', 1], ['dirt', 1]] }, { items: [['stick', 1]] }])
  t.boxes[2].locked = true
  r = await sortChests(t.bot, {})
  assert.match(r.summary, /Cannot open chest at 4,64,0: locked/)
  assert.strictEqual(r.left, 0)

  // an interrupt stops the work
  t = makeBot([{ items: [['stone', 1], ['bread', 1]] }, { items: [['apple', 1], ['dirt', 1]] }])
  t.bot.interrupt_code = true
  r = await sortChests(t.bot, {})
  assert.strictEqual(r.moved, 0)
  console.log('RESULT PASS')
}
main().catch(err => { console.error(err); process.exit(1) })
