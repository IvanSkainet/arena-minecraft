'use strict'
// Applies a registry pack (arena_registry.json, written inside the game by
// dump/arena_registry_dump.js) to a minecraft-data dataset, in place.
//
// The pack carries what a 1.20.1 server never sends: which block owns each
// block state id, its properties, collision shapes, hardness and tool tags,
// plus item stack sizes / tool tiers and entity sizes / categories. Vanilla
// blocks keep their static extras (drops, harvest tools) but take state
// ranges, properties and shapes from the pack; modded entries are added under
// their full 'modid:name'. A vanilla block, item or entity whose numeric id
// differs from the static table is renumbered to the id the server uses, and
// everything that refers to items by id (drops, harvest tools, tool speeds,
// foods, static recipes) follows; the report counts them.
const SHAPE_BASE = 1000000
const VANILLA = 'minecraft:'

const isVanilla = (name) => name.startsWith(VANILLA)
// Static tables name vanilla entries without the namespace.
const shortName = (name) => isVanilla(name) ? name.slice(VANILLA.length) : name

function title (name) {
  return name.slice(name.indexOf(':') + 1)
    .split(/[_/]/)
    .filter(Boolean)
    .map(word => word[0].toUpperCase() + word.slice(1))
    .join(' ')
}

function propType (values) {
  if (values.length === 2 && values.includes('true') && values.includes('false')) return 'bool'
  return values.every(v => /^\d+$/.test(v)) ? 'int' : 'enum'
}

// Gives entries the ids the server uses. `moves` is [[entry, newId]]. Two
// passes, because the new id of one entry may be the old id of another.
function renumber (table, moves) {
  for (const [entry] of moves) {
    if (table[entry.id] === entry) delete table[entry.id]
  }
  for (const [entry, id] of moves) {
    entry.id = id
    table[id] = entry
  }
}

const PASSIVE = 'Passive mobs'
const ENTITY_TYPES = {
  monster: ['hostile', 'Hostile mobs'],
  creature: ['animal', PASSIVE],
  ambient: ['ambient', PASSIVE],
  axolotls: ['water_creature', PASSIVE],
  water_creature: ['water_creature', PASSIVE],
  water_ambient: ['water_creature', PASSIVE],
  underground_water_creature: ['water_creature', PASSIVE]
}

// ---------------------------------------------------------------- recipes
// An ingredient is a list of acceptable items (a tag expands to hundreds:
// this pack has 150+ kinds of planks). The static table wants one concrete
// item per slot, so a recipe is expanded into variants on every read:
//   1. combinations of the acceptable items the bot is holding right now
//      (so "2 oak + 2 birch planks" still makes a crafting table);
//   2. the n-th choice of every slot together ("all oak", "all birch"), which
//      is what planning code that has no inventory yet wants to see.
const MAX_HELD_VARIANTS = 64
const MAX_PLAN_VARIANTS = 256
let heldItems = () => null

// The n-th choice of every slot; shorter lists repeat their last choice.
const nthOfEach = (lists, n) => lists.map(list => list[Math.min(n, list.length - 1)])
const longestOf = (lists) => Math.max(...lists.map(list => list.length))

// Every combination of one choice per slot, numbered 0 .. total - 1.
function combination (lists, number) {
  let rest = number
  return lists.map(list => {
    const choice = list[rest % list.length]
    rest = Math.floor(rest / list.length)
    return choice
  })
}

function heldVariants (lists, held) {
  const mine = lists.map(list => {
    const have = list.filter(id => held.has(id))
    return have.length ? have : [list[0]]
  })
  const total = mine.reduce((n, list) => n * list.length, 1)
  const out = []
  if (total <= MAX_HELD_VARIANTS) {
    for (let n = 0; n < total; n++) out.push(combination(mine, n))
  } else {
    for (let n = 0; n < longestOf(mine); n++) out.push(nthOfEach(mine, n))
  }
  return out
}

function variants (lists, held) {
  const picks = held?.size ? heldVariants(lists, held) : []
  const plans = Math.min(MAX_PLAN_VARIANTS, longestOf(lists))
  for (let n = 0; n < plans; n++) picks.push(nthOfEach(lists, n))
  const seen = new Set()
  return picks.filter(pick => {
    const key = pick.join(',')
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

// One pack recipe -> prismarine-recipe entries, one per variant.
function expand (recipe, sets, held) {
  const lists = recipe.in.map(i => i < 0 ? [null] : sets[i])
  return variants(lists, held).map(pick => {
    const result = { count: recipe.n, id: recipe.out }
    if (!recipe.w) return { ingredients: pick.filter(id => id !== null), result }
    const inShape = []
    for (let y = 0; y < recipe.h; y++) inShape.push(pick.slice(y * recipe.w, (y + 1) * recipe.w))
    return { inShape, result }
  })
}

// Crafting recipes replace the static table wholesale: packs remove and
// rewrite vanilla recipes too. Other recipe types (smelting, stonecutting,
// modded machines) are kept as data.recipesByType for callers that ask.
function applyRecipes (data, pack, report) {
  if (!Array.isArray(pack.recipes) || !pack.recipes.length || !data.recipes) return
  const sets = pack.ingredients
  for (const key of Object.keys(data.recipes)) delete data.recipes[key]
  const byResult = new Map()
  const byType = {}
  for (const recipe of pack.recipes) {
    if (recipe.t === 'minecraft:crafting') {
      if (!byResult.has(recipe.out)) byResult.set(recipe.out, [])
      byResult.get(recipe.out).push(recipe)
      report.recipes++
      continue
    }
    if (!byType[recipe.t]) byType[recipe.t] = []
    byType[recipe.t].push({
      id: recipe.id,
      ingredients: recipe.in.map(i => i < 0 ? [] : sets[i]),
      result: { id: recipe.out, count: recipe.n }
    })
    report.otherRecipes++
  }
  for (const [id, list] of byResult) {
    Object.defineProperty(data.recipes, id, {
      enumerable: true,
      configurable: true,
      get: () => {
        const held = heldItems()
        return list.flatMap(recipe => expand(recipe, sets, held))
      }
    })
  }
  Object.defineProperty(data, 'recipesByType', { value: byType, configurable: true })
}

// ------------------------------------------------------------------ items
// Facts about an item that the static tables do not carry; used by skills
// (sorting, choosing tools).
function describe (item, packItem, tagNames) {
  if (packItem.tags) item.tags = packItem.tags.map(t => tagNames[t])
  if (packItem.tool) item.toolKind = packItem.tool
  if (packItem.armor) item.armorSlot = packItem.armor
  if (packItem.food !== undefined) item.foodPoints = packItem.food
}

function addFood (data, packItem, item) {
  if (packItem.food === undefined || !data.foods || data.foodsByName[packItem.n]) return
  const food = {
    id: packItem.id,
    name: packItem.n,
    displayName: item.displayName,
    stackSize: packItem.stack,
    foodPoints: packItem.food,
    saturation: packItem.food * 0.6,
    effectiveQuality: packItem.food * 1.6,
    saturationRatio: 0.6
  }
  data.foods[packItem.id] = food
  data.foodsByName[packItem.n] = food
  if (data.foodsArray) data.foodsArray.push(food)
}

function addModdedItem (data, packItem, tagNames) {
  const item = { id: packItem.id, name: packItem.n, displayName: title(packItem.n), stackSize: packItem.stack }
  if (packItem.dur > 0) item.maxDurability = packItem.dur
  describe(item, packItem, tagNames)
  data.items[packItem.id] = item
  data.itemsByName[packItem.n] = item
  data.itemsArray.push(item)
  addFood(data, packItem, item)
  const speeds = data.materials?.['mineable/' + packItem.tool]
  if (packItem.tool && packItem.speed && speeds) speeds[packItem.id] = packItem.speed
}

const moved = (ids, id) => ids.has(id) ? ids.get(id) : id

// An object keyed by item id, with the keys renamed.
function rekeyed (table, ids) {
  const out = {}
  for (const [key, value] of Object.entries(table)) out[moved(ids, Number(key))] = value
  return out
}

function remapRecipe (recipe, ids) {
  const slot = (id) => id === null ? null : moved(ids, id)
  if (recipe.inShape) recipe.inShape = recipe.inShape.map(row => row.map(slot))
  if (recipe.outShape) recipe.outShape = recipe.outShape.map(row => row.map(slot))
  if (recipe.ingredients) recipe.ingredients = recipe.ingredients.map(slot)
  if (recipe.result) recipe.result.id = moved(ids, recipe.result.id)
}

// Vanilla items changed their numeric ids (ids: Map old -> new): every static
// table that names an item by id is brought in line. Runs before blocks and
// recipes from the pack are applied, so those see the final ids.
function remapBlocks (blocks, ids) {
  for (const block of blocks) {
    if (block.harvestTools) block.harvestTools = rekeyed(block.harvestTools, ids)
    if (block.drops) block.drops = block.drops.map(drop => typeof drop === 'number' ? moved(ids, drop) : drop)
  }
}

function remapFoods (table, ids) {
  const foods = Object.values(table)
  for (const key of Object.keys(table)) delete table[key]
  for (const food of foods) {
    food.id = moved(ids, food.id)
    table[food.id] = food
  }
}

function remapRecipes (table, ids) {
  const recipes = Object.entries(table)
  for (const [key] of recipes) delete table[key]
  for (const [key, list] of recipes) {
    list.forEach(recipe => remapRecipe(recipe, ids))
    table[moved(ids, Number(key))] = list
  }
}

function remapItemIds (data, ids) {
  const materials = data.materials || {}
  for (const [name, speeds] of Object.entries(materials)) materials[name] = rekeyed(speeds, ids)
  remapBlocks(data.blocksArray || [], ids)
  if (data.foods) remapFoods(data.foods, ids)
  if (data.recipes) remapRecipes(data.recipes, ids)
}

// { kind: [pack items] } for every tool kind in the pack.
function toolsByKind (packItems) {
  const tools = {}
  for (const packItem of packItems) {
    if (!packItem.tool) continue
    if (!tools[packItem.tool]) tools[packItem.tool] = []
    tools[packItem.tool].push(packItem)
  }
  return tools
}

// Returns { byId: Map(id -> pack item), tools: { kind: [pack items] } }.
function applyItems (data, pack, report) {
  const tagNames = pack.itemTags || []
  const byId = new Map(pack.items.map(packItem => [packItem.id, packItem]))
  const tools = toolsByKind(pack.items)
  const moves = []
  for (const packItem of pack.items.filter(packItem => isVanilla(packItem.n))) {
    const known = data.itemsByName[shortName(packItem.n)]
    if (!known) continue
    if (known.id !== packItem.id) moves.push([known, packItem.id])
    describe(known, packItem, tagNames)
  }
  // vanilla items take their places first: a modded item may own an id that
  // the static table gives to a vanilla one
  if (moves.length) {
    const ids = new Map(moves.map(([item, id]) => [item.id, id]))
    renumber(data.items, moves)
    remapItemIds(data, ids)
  }
  report.vanillaItemsMoved = moves.length
  for (const packItem of pack.items) {
    if (isVanilla(packItem.n) || data.itemsByName[packItem.n]) continue
    addModdedItem(data, packItem, tagNames)
    report.items++
  }
  return { byId, tools }
}

// ----------------------------------------------------------------- blocks
const shapeList = (packBlock) => Array.isArray(packBlock.shape) ? packBlock.shape : null
// Collision boxes of the block's first state.
function firstShape (pack, packBlock) {
  const list = shapeList(packBlock)
  return pack.shapes[list ? list[0] : packBlock.shape] || []
}

// Which items place a block, and whether that block is something to stand on.
function linkItemsToBlocks (data, pack) {
  for (const packBlock of pack.blocks) {
    const item = packBlock.item > 0 && data.items[packBlock.item]
    if (!item || item.block) continue
    item.block = shortName(packBlock.n)
    item.blockSolid = firstShape(pack, packBlock).length > 0
  }
}

function blockStates (packBlock) {
  return packBlock.props.map(([name, values]) => {
    const type = propType(values)
    const state = { name, type, num_values: values.length }
    if (type !== 'bool') state.values = values
    return state
  })
}

// A vanilla block keeps its static extras and takes ids and ranges from the pack.
function updateVanillaBlock (block, packBlock, states, report) {
  const count = block.maxStateId - block.minStateId + 1
  if (block.minStateId !== packBlock.min || count !== packBlock.cnt) report.vanillaBlocksMoved++
  if (count !== packBlock.cnt) {
    report.vanillaBlocksReshaped++
    block.states = states
  }
  block.minStateId = packBlock.min
  block.maxStateId = packBlock.min + packBlock.cnt - 1
  block.defaultState = packBlock.def
  block.hardness = packBlock.hard
  block.resistance = packBlock.res
}

// Vanilla numbers tool tiers wood and gold 0, stone 1, iron 2, diamond 3, netherite 4.
// Tiers that mods define themselves (their own needs_*_tool tags) are not known here.
const TIER_TAGS = {
  'minecraft:needs_stone_tool': 1,
  'forge:needs_stone_tool': 1,
  'minecraft:needs_iron_tool': 2,
  'forge:needs_iron_tool': 2,
  'minecraft:needs_diamond_tool': 3,
  'forge:needs_diamond_tool': 3,
  'forge:needs_netherite_tool': 4
}

// The exported tier, or a higher one named by the block's tags (packs written
// before the dump script knew forge:needs_netherite_tool say 0 for such blocks).
function requiredTier (packBlock, tagNames) {
  const fromTags = (packBlock.tags || []).map(t => TIER_TAGS[tagNames[t]] || 0)
  return Math.max(packBlock.tier || 0, ...fromTags)
}

function harvestTools (packBlock, tools, tagNames) {
  const tier = requiredTier(packBlock, tagNames)
  const usable = {}
  for (const tool of tools) {
    if ((tool.tier || 0) >= tier) usable[tool.id] = true
  }
  return usable
}

function newBlock (pack, packBlock, states, items, tagNames) {
  const stack = items.byId.get(packBlock.item)
  const block = {
    id: packBlock.id,
    name: shortName(packBlock.n),
    displayName: title(packBlock.n),
    hardness: packBlock.hard,
    resistance: packBlock.res,
    stackSize: stack ? stack.stack : 64,
    diggable: packBlock.hard >= 0 && !packBlock.air && !packBlock.liquid,
    material: packBlock.tool ? 'mineable/' + packBlock.tool : 'default',
    transparent: !packBlock.occl,
    emitLight: packBlock.light,
    filterLight: packBlock.filter,
    defaultState: packBlock.def,
    minStateId: packBlock.min,
    maxStateId: packBlock.min + packBlock.cnt - 1,
    states,
    drops: packBlock.item > 0 ? [packBlock.item] : [],
    boundingBox: firstShape(pack, packBlock).length ? 'block' : 'empty',
    replaceable: Boolean(packBlock.repl)
  }
  const tools = packBlock.need && packBlock.tool && items.tools[packBlock.tool]
  if (tools) block.harvestTools = harvestTools(packBlock, tools, tagNames)
  return block
}

function applyShapes (data, pack, packBlock, block) {
  const list = shapeList(packBlock)
  block.shapes = firstShape(pack, packBlock)
  if (list) block.stateShapes = list.map(i => pack.shapes[i] || [])
  else delete block.stateShapes
  const shapes = data.blockCollisionShapes
  if (shapes) shapes.blocks[block.name] = list ? list.map(i => SHAPE_BASE + i) : SHAPE_BASE + packBlock.shape
}

// The pack is authoritative for EVERY block, vanilla included: mods add
// properties to vanilla blocks (seen live: note_block 1150 -> 1300 states,
// nether_wart_block, bone_block, weeping/twisting vines), which shifts the
// state ids of every block registered after them.
function applyBlocks (data, pack, items, report) {
  const shapes = data.blockCollisionShapes
  if (shapes) pack.shapes.forEach((boxes, i) => { shapes.shapes[SHAPE_BASE + i] = boxes })
  const tagNames = pack.blockTags || []
  const byState = data.blocksByStateId
  for (const key of Object.keys(byState)) delete byState[key]

  // known blocks take the server's ids before new ones are added: a modded
  // block may own an id that the static table gives to a vanilla one
  const moves = []
  for (const packBlock of pack.blocks) {
    const known = data.blocksByName[shortName(packBlock.n)]
    if (known && known.id !== packBlock.id) moves.push([known, packBlock.id])
  }
  renumber(data.blocks, moves)
  report.vanillaBlockIdsMoved = moves.length

  for (const packBlock of pack.blocks) {
    const states = blockStates(packBlock)
    let block = data.blocksByName[shortName(packBlock.n)]
    if (block) {
      updateVanillaBlock(block, packBlock, states, report)
    } else {
      block = newBlock(pack, packBlock, states, items, tagNames)
      data.blocks[block.id] = block
      data.blocksByName[block.name] = block
      data.blocksArray.push(block)
      report.blocks++
      report.states += packBlock.cnt
    }
    block.tags = (packBlock.tags || []).map(t => tagNames[t])
    applyShapes(data, pack, packBlock, block)
    for (let stateId = packBlock.min; stateId < packBlock.min + packBlock.cnt; stateId++) byState[stateId] = block
  }
}

// --------------------------------------------------------------- entities
function applyEntities (data, pack, report) {
  const moves = []
  for (const packEntity of pack.entities) {
    const known = isVanilla(packEntity.n) && data.entitiesByName[shortName(packEntity.n)]
    if (known && known.id !== packEntity.id) moves.push([known, packEntity.id])
  }
  renumber(data.entities, moves)
  for (const [entity, id] of moves) entity.internalId = id
  report.vanillaEntitiesMoved = moves.length

  for (const packEntity of pack.entities) {
    if (isVanilla(packEntity.n) || data.entitiesByName[packEntity.n]) continue
    const [type, category] = ENTITY_TYPES[packEntity.cat] || ['other', 'UNKNOWN']
    const entity = {
      id: packEntity.id,
      internalId: packEntity.id,
      name: packEntity.n,
      displayName: title(packEntity.n),
      width: packEntity.w,
      height: packEntity.h,
      type,
      category
    }
    data.entities[packEntity.id] = entity
    data.entitiesByName[packEntity.n] = entity
    data.entitiesArray.push(entity)
    report.entities++
  }
}

function applyPack (data, pack) {
  const report = {
    applied: false,
    blocks: 0,
    states: 0,
    items: 0,
    entities: 0,
    recipes: 0,
    otherRecipes: 0,
    vanillaBlocksMoved: 0,
    vanillaBlocksReshaped: 0,
    vanillaBlockIdsMoved: 0,
    vanillaItemsMoved: 0,
    vanillaEntitiesMoved: 0
  }
  if (data?.type !== 'pc' || !pack || data._arenaPack) return report
  if (pack.format !== 1 || pack.minecraftVersion !== data.version.minecraftVersion) {
    report.skipped = `pack is for ${pack.minecraftVersion}, data is ${data.version.minecraftVersion}`
    return report
  }
  Object.defineProperty(data, '_arenaPack', { value: true })
  // items first: blocks refer to them for stack sizes and harvest tools
  const items = applyItems(data, pack, report)
  linkItemsToBlocks(data, pack)
  applyBlocks(data, pack, items, report)
  applyEntities(data, pack, report)
  applyRecipes(data, pack, report)
  report.applied = true
  return report
}

module.exports = applyPack
// fn() -> Set of item ids the bot holds, or null; used to order recipe variants
applyPack.setHeldItems = (fn) => { heldItems = fn }
