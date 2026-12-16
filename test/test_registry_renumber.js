'use strict'
// registry-pack.js when the server numbers vanilla blocks, items and entities
// differently from the static tables: everything that refers to them by id follows.
// Run: node test_registry_renumber.js   (NM=<...>/node_modules/ to use another install)
const assert = require('node:assert')
const NM = process.env.NM || ''
const applyPack = require('../modcompat/registry-pack')
const data = require(NM + 'minecraft-data')('1.20.1')
const registry = require(NM + 'prismarine-registry')('1.20.1')

const items = data.itemsByName
const old = {
  stone: items.stone.id,
  granite: items.granite.id,
  apple: items.apple.id,
  stick: items.stick.id,
  cobblestone: items.cobblestone.id,
  woodenPickaxe: items.wooden_pickaxe.id,
  stonePickaxe: items.stone_pickaxe.id,
  ironPickaxe: items.iron_pickaxe.id,
  diamondPickaxe: items.diamond_pickaxe.id,
  netheritePickaxe: items.netherite_pickaxe.id
}
const blocks = data.blocksByName
const stone = blocks.stone
const granite = blocks.granite
const zombie = data.entitiesByName.zombie
const allay = data.entitiesByName.allay
const oldBlock = { stone: stone.id, granite: granite.id }
const oldEntity = { zombie: zombie.id, allay: allay.id }
const stoneSpeed = data.materials['mineable/pickaxe'][old.stonePickaxe]
const stoneTools = Object.keys(stone.harvestTools).map(Number).sort((a, b) => a - b)
assert.ok(stoneTools.includes(old.woodenPickaxe))
assert.deepStrictEqual(stone.drops, [old.cobblestone])

// The server's numbering: stone and granite swap (blocks and items), the stone
// pickaxe and the apple move to free ids, a modded item sits where the stone
// pickaxe used to be, a modded block where granite will no longer be... and
// the zombie and the allay swap, with a modded entity elsewhere.
const NEW_PICK = 5001
const NEW_APPLE = 5002
const MOD_BLOCK = 5003
const MOD_ENTITY = 5004
const solid = { hard: 1.5, res: 6, light: 0, filter: 15, occl: true, air: false, liquid: false, repl: false, need: true, tool: 'pickaxe', shape: 0, props: [] }
const packItem = (n, id, extra) => ({ n, id, stack: 64, dur: 0, ...extra })
const pack = {
  format: 1,
  minecraftVersion: '1.20.1',
  blockTags: ['minecraft:mineable/pickaxe', 'forge:needs_netherite_tool', 'minecraft:needs_iron_tool'],
  shapes: [[[0, 0, 0, 1, 1, 1]]],
  blocks: [
    { ...solid, n: 'minecraft:stone', id: oldBlock.granite, min: stone.minStateId, cnt: 1, def: stone.minStateId, tier: 0, tags: [0], item: old.granite },
    { ...solid, n: 'minecraft:granite', id: oldBlock.stone, min: granite.minStateId, cnt: 1, def: granite.minStateId, tier: 0, tags: [0], item: old.stone },
    // exported by an older dump script: tier 0, but the tags know better
    { ...solid, n: 'testmod:star_ore', id: MOD_BLOCK, min: 40000, cnt: 1, def: 40000, tier: 0, tags: [0, 1], item: old.stonePickaxe },
    { ...solid, n: 'testmod:iron_like', id: MOD_BLOCK + 1, min: 40001, cnt: 1, def: 40001, tier: 0, tags: [0, 2], item: 0 }
  ],
  items: [
    packItem('minecraft:stone', old.granite),
    packItem('minecraft:granite', old.stone),
    packItem('minecraft:stone_pickaxe', NEW_PICK, { stack: 1, dur: 131, tool: 'pickaxe', tier: 1, speed: 4 }),
    packItem('minecraft:apple', NEW_APPLE, { food: 4 }),
    packItem('minecraft:iron_pickaxe', old.ironPickaxe, { stack: 1, dur: 250, tool: 'pickaxe', tier: 2, speed: 6 }),
    packItem('minecraft:diamond_pickaxe', old.diamondPickaxe, { stack: 1, dur: 1561, tool: 'pickaxe', tier: 3, speed: 8 }),
    packItem('minecraft:netherite_pickaxe', old.netheritePickaxe, { stack: 1, dur: 2031, tool: 'pickaxe', tier: 4, speed: 9 }),
    packItem('testmod:star_ore', old.stonePickaxe)
  ],
  entities: [
    { n: 'minecraft:zombie', id: oldEntity.allay, w: 0.6, h: 1.95, cat: 'monster' },
    { n: 'minecraft:allay', id: oldEntity.zombie, w: 0.35, h: 0.6, cat: 'creature' },
    { n: 'testmod:beast', id: MOD_ENTITY, w: 1.2, h: 2.5, cat: 'monster' }
  ],
  ingredients: [],
  recipes: [] // none in the pack: the static recipes stay and must follow the new ids
}

const report = applyPack(data, pack)
assert.strictEqual(report.applied, true)
assert.deepStrictEqual([report.vanillaBlockIdsMoved, report.vanillaItemsMoved, report.vanillaEntitiesMoved], [2, 4, 2])
assert.deepStrictEqual([report.blocks, report.items, report.entities], [2, 1, 1])

// items: ids, the id table, and nothing left behind at the old places
assert.deepStrictEqual([items.stone.id, items.granite.id, items.stone_pickaxe.id, items.apple.id], [old.granite, old.stone, NEW_PICK, NEW_APPLE])
assert.strictEqual(data.items[old.granite], items.stone)
assert.strictEqual(data.items[old.stone], items.granite)
assert.strictEqual(data.items[NEW_PICK], items.stone_pickaxe)
assert.strictEqual(data.items[old.stonePickaxe], items['testmod:star_ore'], 'the modded item owns the id the stone pickaxe had')
assert.strictEqual(data.items[old.apple], undefined)
assert.strictEqual(registry.items[NEW_APPLE].name, 'apple', 'prismarine-registry sees the same table')
for (const item of data.itemsArray) assert.strictEqual(data.items[item.id], item, item.name)

// everything that names an item by id
assert.strictEqual(data.foodsByName.apple.id, NEW_APPLE)
assert.strictEqual(data.foods[NEW_APPLE], data.foodsByName.apple)
assert.strictEqual(data.foods[old.apple], undefined)
const speeds = data.materials['mineable/pickaxe']
assert.strictEqual(speeds[NEW_PICK], stoneSpeed)
assert.strictEqual(speeds[old.stonePickaxe], undefined, 'the modded ore is not a pickaxe')
const want = stoneTools.map(id => id === old.stonePickaxe ? NEW_PICK : id).sort((a, b) => a - b)
assert.deepStrictEqual(Object.keys(stone.harvestTools).map(Number).sort((a, b) => a - b), want)
assert.deepStrictEqual(stone.drops, [old.cobblestone], 'cobblestone did not move')
assert.deepStrictEqual(granite.drops, [old.stone], 'granite drops the granite item, which has a new id')
assert.deepStrictEqual(blocks.stone_bricks.drops, [items.stone_bricks.id])
const recipe = data.recipes[NEW_PICK]
assert.ok(recipe, 'the static recipe is filed under the new id')
assert.strictEqual(data.recipes[old.stonePickaxe], undefined)
assert.ok(recipe.every(r => r.result.id === NEW_PICK))
assert.ok(recipe.some(r => r.inShape[0].every(id => id === old.cobblestone) && r.inShape[1][1] === old.stick))
const furnace = data.recipes[items.furnace.id]
assert.ok(furnace.some(r => r.inShape[1][1] === null), 'empty slots stay empty')

// blocks: ids swapped, a modded block added, state lookups intact
assert.deepStrictEqual([stone.id, granite.id], [oldBlock.granite, oldBlock.stone])
assert.strictEqual(data.blocks[oldBlock.granite], stone)
assert.strictEqual(data.blocks[oldBlock.stone], granite)
assert.strictEqual(data.blocks[MOD_BLOCK].name, 'testmod:star_ore')
assert.strictEqual(data.blocksByStateId[stone.minStateId], stone)
for (const block of data.blocksArray) assert.strictEqual(data.blocks[block.id], block, block.name)

// harvest tiers: the tags decide when the exported tier is missing
const tools = (name) => Object.keys(blocks[name].harvestTools).map(Number).sort((a, b) => a - b)
assert.deepStrictEqual(tools('testmod:star_ore'), [old.netheritePickaxe], 'forge:needs_netherite_tool: netherite only')
assert.deepStrictEqual(tools('testmod:iron_like'), [old.ironPickaxe, old.diamondPickaxe, old.netheritePickaxe].sort((a, b) => a - b))

// entities
assert.deepStrictEqual([zombie.id, zombie.internalId, allay.id, allay.internalId], [oldEntity.allay, oldEntity.allay, oldEntity.zombie, oldEntity.zombie])
assert.strictEqual(data.entities[oldEntity.allay], zombie)
assert.strictEqual(data.entities[oldEntity.zombie], allay)
assert.strictEqual(data.entities[MOD_ENTITY].name, 'testmod:beast')
for (const entity of data.entitiesArray) assert.strictEqual(data.entities[entity.id], entity, entity.name)

console.log('RESULT PASS')
