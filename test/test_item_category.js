'use strict'
// Run: NM=<...>/node_modules/ node test_item_category.js
const assert = require('node:assert')
const NM = process.env.NM || ''
const { categoryOf } = require('../skills/item-category')
const data = require(NM + 'minecraft-data')('1.20.1')
const cat = (name, extra) => categoryOf({ ...data.itemsByName[name], ...extra }, data)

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
assert.strictEqual(categoryOf(undefined, data), 'ingredients')
console.log('RESULT PASS')
