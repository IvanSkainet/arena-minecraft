'use strict'
// Extra skills offered on every bot as `bot.arena`, whatever application created it.
// They are plain async functions of the bot; nothing runs until something calls them.
const sortChests = require('./sort-chests')
const { categoryOf, CATEGORIES } = require('./item-category')

function loadOverrides () {
  const file = process.env.ARENA_ITEM_CATEGORIES
  if (!file) return null
  try { return JSON.parse(require('node:fs').readFileSync(file, 'utf8')) } catch (err) { console.error('[arena skills] cannot read ARENA_ITEM_CATEGORIES:', err.message); return null }
}

function attach (bot) {
  if (!bot || bot.arena) return
  const overrides = loadOverrides()
  bot.arena = {
    categories: CATEGORIES,
    categoryOf: (itemName) => categoryOf(bot.registry.itemsByName[itemName], bot.registry, overrides),
    sortChests: (opts = {}) => sortChests(bot, { overrides, ...opts })
  }
}

module.exports = { attach, sortChests, categoryOf }
