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

const GEAR_TAGS = /^(forge|c|minecraft):(tools|weapons|armors?|swords|pickaxes|axes|shovels|hoes|shields|bows|crossbows|arrows|trimmable_armor)(\/|$)/
const MATERIAL_TAGS = /^(forge|c):(ingots|gems|nuggets|dusts|raw_materials|ores|rods|plates|gears|wires|dyes|leather|string|feathers|bones|slimeballs|gunpowder|ender_pearls|nether_stars|coal|charcoal)(\/|$)|^minecraft:(coals|trim_materials|beacon_payment_items)$/
const MATERIAL_NAMES = /(^|[:_])(ingot|nugget|gem|dust|shard|crystal|scrap|raw_[a-z]+|diamond|emerald|coal|charcoal|redstone|lapis_lazuli|quartz|amethyst_shard|leather|string|feather|bone|flint|clay_ball|brick|nether_brick|slime_ball|gunpowder|blaze_rod|ender_pearl|netherite_scrap|[a-z]+_dye)$/
const GEAR_NAMES = /(^|[:_])(sword|pickaxe|axe|shovel|hoe|helmet|chestplate|leggings|boots|bow|crossbow|shield|trident|arrow|shears|fishing_rod|flint_and_steel|elytra)$/

const VANILLA = 'minecraft:'
const FALLBACK = 'ingredients'

// The category a person chose for this item, or null. Vanilla items may be
// written with or without the 'minecraft:' prefix.
function forcedCategory (name, overrides) {
  if (!overrides) return null
  const forced = overrides[name] || overrides[VANILLA + name]
  return CATEGORIES.includes(forced) ? forced : null
}

function isGear (item, tags) {
  if (item.toolKind || item.armorSlot || item.maxDurability > 0) return true
  return tags.some(tag => GEAR_TAGS.test(tag)) || GEAR_NAMES.test(item.name)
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
  if (tags.some(tag => MATERIAL_TAGS.test(tag))) return 'materials'
  const block = placedBlock(item, data)
  // not solid: flowers, saplings, torches, rails, redstone wire
  if (block) return block.solid ? 'blocks' : FALLBACK
  return MATERIAL_NAMES.test(item.name) ? 'materials' : FALLBACK
}

module.exports = { categoryOf, CATEGORIES }
