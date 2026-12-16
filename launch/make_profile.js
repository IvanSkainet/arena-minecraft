'use strict'
// Writes a Mindcraft profile that talks to an OpenAI-compatible endpoint and
// knows about the bot.arena skills. Mindcraft's own default prompts are kept
// and one paragraph is appended to each, so the profile follows whatever
// Mindcraft version is installed.
//   node make_profile.js <mindcraft dir> <out.json> <bot name> <model> <base url>
const fs = require('node:fs')
const path = require('node:path')
const [mindcraft, out, name = 'Sol', model = 'gpt-6.1-sol', url = 'http://127.0.0.1:8790/v1'] = process.argv.slice(2)
if (!mindcraft || !out) { console.error('usage: node make_profile.js <mindcraft dir> <out.json> [name] [model] [base url]'); process.exit(2) }
const defaults = JSON.parse(fs.readFileSync(path.join(mindcraft, 'profiles', 'defaults', '_default.json'), 'utf8'))
const CONVERSING = 'You also have extra skills that are not in the command list; they are run through !newAction. To sort the chests and barrels around you by category (blocks, materials, ingredients, food, gear), call !newAction with exactly this prompt: "Run this code: const r = await bot.arena.sortChests({radius: 12}); log(bot, r.summary);" and then tell the player the result briefly.'
const CODING = 'The bot also has ready-made skills under bot.arena; prefer them to writing container logic yourself: `await bot.arena.sortChests({radius: 12})` sorts nearby chests and barrels by item category and returns {ok, moved, left, summary} (log the summary with log(bot, r.summary)); `bot.arena.categoryOf(itemName)` returns one of blocks, materials, ingredients, food, gear.'
const insert = (text, marker, note) => text.includes(marker) ? text.replace(marker, note + '\n' + marker) : text + ' ' + note
const profile = {
  name,
  model: { api: 'openai', model, url },
  embedding: { api: 'openai', model, url },
  conversing: insert(defaults.conversing, 'Summarized memory:', CONVERSING),
  coding: insert(defaults.coding, '$CODE_DOCS', CODING),
  modes: { self_preservation: true, unstuck: true, cowardice: false, self_defense: true, aggression: false, hunting: false, item_collecting: true, torch_placing: false, elbow_room: true, idle_staring: true, door_closing: true, cheat: false }
}
fs.writeFileSync(out, JSON.stringify(profile, null, 4))
console.log('wrote', out)
