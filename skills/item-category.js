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

function categoryOf (item, data, overrides) {
  if (!item) return 'ingredients'
  const name = item.name
  const forced = overrides && (overrides[name] || overrides['minecraft:' + name])
  if (forced && CATEGORIES.includes(forced)) return forced
  const tags = item.tags || []
  if (item.toolKind || item.armorSlot || item.maxDurability > 0 || tags.some(t => GEAR_TAGS.test(t)) || GEAR_NAMES.test(name)) return 'gear'
  if (item.foodPoints !== undefined || (data && data.foodsByName && data.foodsByName[name])) return 'food'
  if (tags.some(t => MATERIAL_TAGS.test(t))) return 'materials'
  const block = item.block !== undefined ? item.block : (data && data.blocksByName && data.blocksByName[name] ? name : null)
  if (block) {
    const solid = item.blockSolid !== undefined ? item.blockSolid : (data.blocksByName[block].boundingBox === 'block')
    if (solid) return 'blocks'
    return 'ingredients' // flowers, saplings, torches, rails, redstone wire
  }
  if (MATERIAL_NAMES.test(name)) return 'materials'
  return 'ingredients'
}

module.exports = { categoryOf, CATEGORIES }
