'use strict'
// Joins a server and runs bot.arena.sortChests() once; prints the result.
//
// Start it from a directory whose node_modules has mineflayer and
// mineflayer-pathfinder (an application checkout). bot.arena comes from the
// preload, so NODE_OPTIONS is required; ARENA_MODCOMPAT only for a modded server:
//   NODE_OPTIONS=--require=<abs path>/modcompat/preload.cjs
//   ARENA_MODCOMPAT=fml3   ARENA_REGISTRY_FILE=<pack>.json
//
//   RADIUS    search radius, default 12
//   SETUP=1   first build a test stand next to the bot with server commands
//             (needs permission to run commands; changes the world; the items
//             are from the Undergarden mod and vanilla)
//   LIMIT     overall time limit in seconds, default 170
//   HOST, PORT, NAME, VERSION   see lib/join.js
// Exit code: 0 everything is in its place, 1 the sort was incomplete or failed
// (or the connection did), 2 the time limit ran out.
const { join, sleep, number, appRequire } = require('./lib/join')

const env = process.env
const STAND = [
  // [dx, dz, block, items]
  [3, -2, 'minecraft:chest[facing=west]', ['cobblestone 64', 'iron_ingot 20', 'bread 5', 'undergarden:depthrock 32', 'stick 10', 'diamond 3', 'iron_sword 1']],
  [3, 0, 'minecraft:chest[facing=west]', ['oak_planks 40', 'cooked_beef 7', 'gold_ingot 9', 'undergarden:cloggrum_ingot 6', 'stone_pickaxe 1', 'dirt 30', 'wheat_seeds 12']],
  [3, 2, 'minecraft:chest[facing=west]', ['apple 12', 'undergarden:wigglewood_planks 20', 'coal 16', 'string 8', 'stone 50', 'iron_helmet 1', 'poppy 4']],
  [3, -1, 'minecraft:barrel[facing=west]', ['glass 10', 'raw_iron 14', 'leather 4', 'iron_pickaxe 1', 'carrot 9', 'undergarden:underbeans 6', 'bone_meal 5']],
  [3, 1, 'minecraft:barrel[facing=west]', ['undergarden:raw_cloggrum 7', 'cobblestone 30', 'bow 1', 'torch 16', 'cooked_porkchop 3']]
]

// Builds the stand east of the bot with server commands.
async function buildStand (bot) {
  const run = async (command) => {
    bot.chat('/execute at @s run ' + command)
    await sleep(350)
  }
  await run('fill ~1 ~ ~-3 ~4 ~2 ~3 minecraft:air')
  await run('fill ~1 ~-1 ~-3 ~4 ~-1 ~3 minecraft:stone')
  for (const [dx, dz, block, items] of STAND) {
    await run(`setblock ~${dx} ~ ~${dz} ${block}`)
    for (const [index, item] of items.entries()) {
      const [name, count] = item.split(' ')
      await run(`item replace block ~${dx} ~ ~${dz} container.${index * 2} with ${name} ${count}`)
    }
  }
  await sleep(1500)
}

async function sortOnce (bot) {
  await sleep(2500)
  const { Movements } = appRequire('mineflayer-pathfinder')
  bot.pathfinder.setMovements(new Movements(bot))
  console.log('SPAWN at', bot.entity.position.floored().toString(), 'arena skills:', Boolean(bot.arena))
  if (!bot.arena) {
    console.log('FAILED bot.arena is missing: NODE_OPTIONS must load modcompat/preload.cjs (see the top of this file)')
    return false
  }
  if (env.SETUP === '1') await buildStand(bot)
  const started = Date.now()
  const result = await bot.arena.sortChests({
    radius: number(env.RADIUS, 12),
    log: (line) => console.log('  |', line)
  })
  const seconds = Math.round((Date.now() - started) / 1000)
  console.log(`RESULT ok=${result.ok} moved=${result.moved} left=${result.left} stranded=${result.stranded} ` +
    `truncated=${result.truncated} containers=${result.containers.length} seconds=${seconds}`)
  return result.ok
}

const bot = join({
  limitSeconds: number(env.LIMIT, 170),
  plugins: [(load) => load('mineflayer-pathfinder').pathfinder],
  task: sortOnce
})
bot.on('messagestr', (message, position) => {
  if (position !== 'game_info') console.log('MSG', String(message).slice(0, 200))
})
