'use strict'
// Run: node test_item_category.js   (NM=<...>/node_modules/ to use another install)
const assert = require('node:assert')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const NM = process.env.NM || ''
const { categoryOf } = require('../skills/item-category')
const skills = require('../skills')
const data = require(NM + 'minecraft-data')('1.20.1')

function cat (name) {
  const item = data.itemsByName[name]
  assert.ok(item, 'no such item in the test data: ' + name)
  return categoryOf(item, data)
}

// static tables and names only (no registry pack)
const expected = {
  stone: 'blocks',
  oak_planks: 'blocks',
  chest: 'blocks',
  glass: 'blocks',
  oak_stairs: 'blocks',
  iron_ingot: 'materials',
  diamond: 'materials',
  coal: 'materials',
  raw_iron: 'materials',
  redstone: 'materials',
  leather: 'materials',
  string: 'materials',
  gold_nugget: 'materials',
  red_dye: 'materials',
  bread: 'food',
  cooked_beef: 'food',
  apple: 'food',
  carrot: 'food',
  iron_sword: 'gear',
  stone_pickaxe: 'gear',
  diamond_chestplate: 'gear',
  bow: 'gear',
  arrow: 'gear',
  shears: 'gear',
  elytra: 'gear',
  stick: 'ingredients',
  wheat_seeds: 'ingredients',
  poppy: 'ingredients',
  torch: 'ingredients',
  rotten_flesh: 'food',
  book: 'ingredients',
  oak_sapling: 'ingredients',
  rail: 'ingredients'
}
for (const [name, want] of Object.entries(expected)) assert.strictEqual(cat(name), want, name)

// facts from a registry pack win over names
assert.strictEqual(categoryOf({ name: 'mod:cloggrum_thing', tags: ['forge:ingots', 'forge:ingots/cloggrum'] }, data), 'materials')
assert.strictEqual(categoryOf({ name: 'mod:odd_ore', tags: ['forge:ores'], block: 'mod:odd_ore', blockSolid: true }, data), 'materials', 'ore blocks go with materials')
assert.strictEqual(categoryOf({ name: 'mod:depthrock', block: 'mod:depthrock', blockSolid: true }, data), 'blocks')
assert.strictEqual(categoryOf({ name: 'mod:glowing_fern', block: 'mod:glowing_fern', blockSolid: false }, data), 'ingredients')
assert.strictEqual(categoryOf({ name: 'mod:club', toolKind: 'sword' }, data), 'gear')
assert.strictEqual(categoryOf({ name: 'mod:hat', armorSlot: 'head' }, data), 'gear')
assert.strictEqual(categoryOf({ name: 'mod:stew', foodPoints: 6 }, data), 'food')
assert.strictEqual(categoryOf({ name: 'mod:mystery' }, data), 'ingredients')
// overrides win over everything, with or without the minecraft: prefix; an unknown category is ignored
assert.strictEqual(categoryOf(data.itemsByName.stick, data, { stick: 'materials' }), 'materials')
assert.strictEqual(categoryOf(data.itemsByName.stick, data, { 'minecraft:stick': 'blocks' }), 'blocks')
assert.strictEqual(categoryOf(data.itemsByName.stick, data, { stick: 'nonsense' }), 'ingredients')
assert.strictEqual(categoryOf({ name: 'minecraft:stick' }, data, { stick: 'gear' }), 'gear', 'the name itself may carry the prefix')
assert.strictEqual(categoryOf({ name: 'minecraft:stick' }, data, { 'minecraft:stick': 'gear' }), 'gear')
assert.strictEqual(categoryOf(undefined, data), 'ingredients')
// an item the registry does not know: overrides and name rules still apply
assert.strictEqual(categoryOf({ name: 'mod:unknown_thing' }, data, { 'mod:unknown_thing': 'food' }), 'food')
assert.strictEqual(categoryOf({ name: 'mod:steel_ingot' }, data), 'materials')

// bot.arena: names with and without the namespace, the overrides file
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arena-categories-'))
const file = path.join(dir, 'categories.json')
const errors = []
const consoleError = console.error
console.error = (...args) => errors.push(args.join(' '))
try {
  fs.writeFileSync(file, JSON.stringify({ stick: 'materials', 'mod:gizmo': 'gear', bread: 'Gear', torch: 7 }))
  assert.deepStrictEqual(skills.loadOverrides(file), { stick: 'materials', 'mod:gizmo': 'gear' })
  assert.strictEqual(errors.length, 1)
  assert.match(errors[0], /ignored 2 entries.*bread: "Gear"; torch: 7/)

  fs.writeFileSync(file, '{ not json')
  assert.strictEqual(skills.loadOverrides(file), null)
  fs.writeFileSync(file, '["stick"]')
  assert.strictEqual(skills.loadOverrides(file), null)
  assert.strictEqual(errors.length, 3)
  assert.strictEqual(skills.loadOverrides(''), null)

  fs.writeFileSync(file, JSON.stringify({ stick: 'materials', 'mod:gizmo': 'gear' }))
  process.env.ARENA_ITEM_CATEGORIES = file
  const bot = { registry: data }
  skills.attach(bot)
  assert.strictEqual(bot.arena.categoryOf('stone'), 'blocks')
  assert.strictEqual(bot.arena.categoryOf('minecraft:stone'), 'blocks', 'works without the modcompat alias too')
  assert.strictEqual(bot.arena.categoryOf('minecraft:stick'), 'materials')
  assert.strictEqual(bot.arena.categoryOf('mod:gizmo'), 'gear', 'an override for an item the registry does not know')
  assert.strictEqual(bot.arena.categoryOf('mod:whatever'), 'ingredients')
  const first = bot.arena
  skills.attach(bot)
  assert.strictEqual(bot.arena, first, 'attached once')
} finally {
  console.error = consoleError
  delete process.env.ARENA_ITEM_CATEGORIES
  fs.rmSync(dir, { recursive: true, force: true })
}
console.log('RESULT PASS')
