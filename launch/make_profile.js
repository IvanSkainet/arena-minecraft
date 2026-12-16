'use strict'
// Writes a Mindcraft profile that talks to an OpenAI-compatible endpoint and
// knows about the bot.arena skills. Mindcraft's own default prompts and modes
// are kept (one paragraph is added to each prompt, two modes are switched
// off), so the profile follows whatever Mindcraft version is installed.
//   node make_profile.js <mindcraft dir> <out.json> [name] [model] [base url] [embedding url]
//
// Embeddings: Mindcraft uses them to pick examples for its prompts and falls
// back to word overlap when the request fails. A gateway behind
// tools/responses_shim.js has no embeddings, so by default they are asked from
// the same base url and fail locally; without this entry Mindcraft would send
// its example texts to api.openai.com with whatever key it was given. Pass an
// embedding url to use a real embedding service (model text-embedding-3-small).
const fs = require('node:fs')
const path = require('node:path')

const [mindcraft, out, name = 'Sol', model = 'gpt-6.1-sol', url = 'http://127.0.0.1:8790/v1', embeddingUrl = ''] = process.argv.slice(2)
if (!mindcraft || !out) {
  console.error('usage: node make_profile.js <mindcraft dir> <out.json> [name] [model] [base url] [embedding url]')
  process.exit(2)
}

const CONVERSING = 'You also have extra skills that are not in the command list; they are run through !newAction. ' +
  'To sort the chests and barrels around you by category (blocks, materials, ingredients, food, gear), call !newAction with exactly this prompt: ' +
  '"Run this code: const r = await bot.arena.sortChests({radius: 12}); log(bot, r.summary);" and then tell the player the result briefly.'
const CODING = 'The bot also has ready-made skills under bot.arena; prefer them to writing container logic yourself: ' +
  '`await bot.arena.sortChests({radius: 12})` sorts nearby chests and barrels by item category and returns ' +
  '{ok, moved, left, stranded, truncated, summary} (log the summary with log(bot, r.summary)); ' +
  '`bot.arena.categoryOf(itemName)` returns one of blocks, materials, ingredients, food, gear.'
// Pinned whatever the defaults say: a teammate that kills the players' animals
// or covers a base with torches is not wanted. Everything else is inherited.
const MODES = { hunting: false, torch_placing: false }

// The note goes right before `marker`; a prompt without the marker gets it at the end.
function insert (text, marker, note) {
  return text.includes(marker) ? text.replace(marker, note + '\n' + marker) : text + ' ' + note
}

const defaults = JSON.parse(fs.readFileSync(path.join(mindcraft, 'profiles', 'defaults', '_default.json'), 'utf8'))
const profile = {
  name,
  model: { api: 'openai', model, url },
  embedding: embeddingUrl
    ? { api: 'openai', model: 'text-embedding-3-small', url: embeddingUrl }
    : { api: 'openai', model, url },
  conversing: insert(defaults.conversing, 'Summarized memory:', CONVERSING),
  coding: insert(defaults.coding, '$CODE_DOCS', CODING),
  modes: { ...defaults.modes, ...MODES }
}
fs.writeFileSync(out, JSON.stringify(profile, null, 4))
console.log('wrote', out)
