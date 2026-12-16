'use strict'
// Sorts an item into one of a few storage categories.
//
//   gear         tools, weapons, armor, ammunition, anything with durability
//   food         edible items
//   materials    ingots, gems, nuggets, dusts, raw ores, ore blocks, coal, dyes, leather, string ...
//   blocks       items that place a solid block
//   ingredients  everything else: plants, mob drops, redstone parts, potions, books
//
// With a registry pack (modcompat) items carry tags, tool kinds, armor slots
// and their block; then the answer comes from data. Without one (a vanilla
// server, or a modpack that was not exported) it falls back to the static
// tables and to names, which is weaker but never fails.
// `overrides` ({ 'modid:item': 'category' }) wins over everything: it is where
// a person or a language model corrects the rules for a particular pack.
const CATEGORIES = ['blocks', 'materials', 'ingredients', 'food', 'gear']

// Tags: 'namespace:first/rest'. A tag counts when its namespace and its first
// path segment are both listed ('forge:ingots/iron' is 'forge' + 'ingots').
const COMMON_NAMESPACES = new Set(['forge', 'c'])
const GEAR_NAMESPACES = new Set(['forge', 'c', 'minecraft'])
const GEAR_TAG_PATHS = new Set(['tools', 'weapons', 'armor', 'armors', 'swords', 'pickaxes', 'axes', 'shovels', 'hoes', 'shields', 'bows', 'crossbows', 'arrows', 'trimmable_armor'])
const MATERIAL_TAG_PATHS = new Set([
  'ingots', 'gems', 'nuggets', 'dusts', 'raw_materials', 'ores', 'rods', 'plates', 'gears', 'wires', 'dyes', 'leather', 'string',
  'feathers', 'bones', 'slimeballs', 'gunpowder', 'ender_pearls', 'nether_stars', 'coal', 'charcoal'
])
const MATERIAL_VANILLA_TAGS = new Set(['minecraft:coals', 'minecraft:trim_materials', 'minecraft:beacon_payment_items'])

function tagIn (tag, namespaces, paths) {
  const colon = tag.indexOf(':')
  return namespaces.has(tag.slice(0, colon)) && paths.has(tag.slice(colon + 1).split('/')[0])
}
const isGearTag = (tag) => tagIn(tag, GEAR_NAMESPACES, GEAR_TAG_PATHS)
const isMaterialTag = (tag) => tagIn(tag, COMMON_NAMESPACES, MATERIAL_TAG_PATHS) || MATERIAL_VANILLA_TAGS.has(tag)

// Names: the last words of 'modid:some_item_name' decide ('steel_ingot',
// 'lapis_lazuli', 'flint_and_steel').
const MATERIAL_ENDINGS = new Set([
  'ingot', 'nugget', 'gem', 'dust', 'shard', 'crystal', 'scrap', 'diamond', 'emerald', 'coal', 'charcoal', 'redstone', 'lapis_lazuli',
  'quartz', 'leather', 'string', 'feather', 'bone', 'flint', 'clay_ball', 'brick', 'slime_ball', 'gunpowder', 'blaze_rod', 'ender_pearl'
])
const GEAR_ENDINGS = new Set([
  'sword', 'pickaxe', 'axe', 'shovel', 'hoe', 'helmet', 'chestplate', 'leggings', 'boots', 'bow', 'crossbow', 'shield', 'trident', 'arrow',
  'shears', 'fishing_rod', 'flint_and_steel', 'elytra'
])
const LONGEST_ENDING = 3 // words
const LETTERS = /^[a-z]+$/

const wordsOf = (name) => name.slice(name.indexOf(':') + 1).split('_')
function endsWith (words, endings) {
  for (let n = 1; n <= Math.min(LONGEST_ENDING, words.length); n++) {
    if (endings.has(words.slice(-n).join('_'))) return true
  }
  return false
}
const isGearName = (name) => endsWith(wordsOf(name), GEAR_ENDINGS)
function isMaterialName (name) {
  const words = wordsOf(name)
  if (endsWith(words, MATERIAL_ENDINGS)) return true
  if (words.length < 2) return false
  const [before, last] = words.slice(-2)
  // raw_iron, raw_cloggrum; red_dye, light_blue_dye
  return (before === 'raw' && LETTERS.test(last)) || (last === 'dye' && LETTERS.test(before))
}

const VANILLA = 'minecraft:'
const FALLBACK = 'ingredients'

// The category a person chose for this item, or null. Vanilla items may be
// written with or without the 'minecraft:' prefix.
function forcedCategory (name, overrides) {
  if (!overrides) return null
  const short = name.startsWith(VANILLA) ? name.slice(VANILLA.length) : name
  const forced = overrides[name] || overrides[short] || overrides[VANILLA + short]
  return CATEGORIES.includes(forced) ? forced : null
}

function isGear (item, tags) {
  if (item.toolKind || item.armorSlot || item.maxDurability > 0) return true
  return tags.some(isGearTag) || isGearName(item.name)
}

// The block the item places and whether it is solid, or null. With a registry
// pack the item says so itself; without one a block of the same name is assumed.
function placedBlock (item, data) {
  if (item.block !== undefined) return item.block ? { solid: Boolean(item.blockSolid) } : null
  const block = data?.blocksByName?.[item.name]
  return block ? { solid: block.boundingBox === 'block' } : null
}

// `item` is a minecraft-data item ({ name, ... }); an object with only a name
// is enough for overrides and name rules to apply.
function categoryOf (item, data, overrides) {
  if (!item?.name) return FALLBACK
  const forced = forcedCategory(item.name, overrides)
  if (forced) return forced
  const tags = item.tags || []
  if (isGear(item, tags)) return 'gear'
  if (item.foodPoints !== undefined || data?.foodsByName?.[item.name]) return 'food'
  if (tags.some(isMaterialTag)) return 'materials'
  const block = placedBlock(item, data)
  // not solid: flowers, saplings, torches, rails, redstone wire
  if (block) return block.solid ? 'blocks' : FALLBACK
  return isMaterialName(item.name) ? 'materials' : FALLBACK
}

module.exports = { categoryOf, CATEGORIES }
