'use strict'
// Extra skills offered on every bot as `bot.arena`, whatever application created it.
// They are plain async functions of the bot; nothing runs until something calls them.
const fs = require('node:fs')
const sortChests = require('./sort-chests')
const { categoryOf, CATEGORIES } = require('./item-category')

const TAG = '[arena skills]'
const VANILLA = 'minecraft:'

// ARENA_ITEM_CATEGORIES names a JSON file { "modid:item": "category" } with
// corrections for sorting. Entries with an unknown category are reported and
// left out, so a typo does not pass unnoticed.
function loadOverrides (file = process.env.ARENA_ITEM_CATEGORIES) {
  if (!file) return null
  let parsed
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (err) {
    console.error(`${TAG} cannot read ARENA_ITEM_CATEGORIES:`, err.message)
    return null
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    console.error(`${TAG} ARENA_ITEM_CATEGORIES must hold an object { "item": "category" }`)
    return null
  }
  const overrides = {}
  const rejected = []
  for (const [name, category] of Object.entries(parsed)) {
    if (CATEGORIES.includes(category)) overrides[name] = category
    else rejected.push(`${name}: ${JSON.stringify(category)}`)
  }
  if (rejected.length) {
    console.error(`${TAG} ARENA_ITEM_CATEGORIES: ignored ${rejected.length} entries with an unknown category ` +
      `(known: ${CATEGORIES.join(', ')}): ${rejected.slice(0, 10).join('; ')}`)
  }
  return overrides
}

function attach (bot) {
  if (!bot || bot.arena) return
  const overrides = loadOverrides()
  bot.arena = {
    categories: CATEGORIES,
    // accepts 'stone', 'minecraft:stone' and 'modid:item'; an item the registry
    // does not know is still judged by overrides and by its name
    categoryOf (itemName) {
      const name = String(itemName)
      const short = name.startsWith(VANILLA) ? name.slice(VANILLA.length) : name
      const item = bot.registry.itemsByName[name] || bot.registry.itemsByName[short] || { name: short }
      return categoryOf(item, bot.registry, overrides)
    },
    sortChests: (opts = {}) => sortChests(bot, { overrides, ...opts })
  }
}

module.exports = { attach, loadOverrides, sortChests, categoryOf }
