'use strict'
// Joins through the preload and runs bot.arena.sortChests() once; prints the result.
// Run from a directory whose node_modules has mineflayer and mineflayer-pathfinder.
//   HOST, PORT, NAME, VERSION   where and as whom to join
//   RADIUS                      search radius, default 12
//   SETUP=1                     first build a test stand next to the bot with server commands
//                               (needs permission to run commands; changes the world)
const appRequire = require('module').createRequire(process.cwd() + '/')
const mineflayer = appRequire('mineflayer')
const { pathfinder, Movements } = appRequire('mineflayer-pathfinder')
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms))

const STAND = [
  // [dx, dz, block, items]
  [3, -2, 'minecraft:chest[facing=west]', ['cobblestone 64', 'iron_ingot 20', 'bread 5', 'undergarden:depthrock 32', 'stick 10', 'diamond 3', 'iron_sword 1']],
  [3, 0, 'minecraft:chest[facing=west]', ['oak_planks 40', 'cooked_beef 7', 'gold_ingot 9', 'undergarden:cloggrum_ingot 6', 'stone_pickaxe 1', 'dirt 30', 'wheat_seeds 12']],
  [3, 2, 'minecraft:chest[facing=west]', ['apple 12', 'undergarden:wigglewood_planks 20', 'coal 16', 'string 8', 'stone 50', 'iron_helmet 1', 'poppy 4']],
  [3, -1, 'minecraft:barrel[facing=west]', ['glass 10', 'raw_iron 14', 'leather 4', 'iron_pickaxe 1', 'carrot 9', 'undergarden:underbeans 6', 'bone_meal 5']],
  [3, 1, 'minecraft:barrel[facing=west]', ['undergarden:raw_cloggrum 7', 'cobblestone 30', 'bow 1', 'torch 16', 'cooked_porkchop 3']]
]

const bot = mineflayer.createBot({ host: process.env.HOST || '127.0.0.1', port: Number(process.env.PORT || 25565), username: process.env.NAME || 'ArenaProbe', version: process.env.VERSION || '1.20.1', auth: 'offline', hideErrors: true })
bot.loadPlugin(pathfinder)
bot.on('messagestr', (m, pos) => { if (pos !== 'game_info') console.log('MSG', String(m).slice(0, 200)) })
bot.on('kicked', r => console.log('KICKED', String(r).slice(0, 300)))
bot.on('error', e => console.log('ERR', e.message))
bot.on('end', r => { console.log('END', r); process.exit(0) })
bot.once('spawn', async () => {
  try {
    await sleep(2500)
    bot.pathfinder.setMovements(new Movements(bot))
    console.log('SPAWN at', bot.entity.position.floored().toString(), 'arena skills:', !!bot.arena)
    if (process.env.SETUP === '1') {
      const run = async (cmd) => { bot.chat('/execute at @s run ' + cmd); await sleep(350) }
      await run('fill ~1 ~ ~-3 ~4 ~2 ~3 minecraft:air')
      await run('fill ~1 ~-1 ~-3 ~4 ~-1 ~3 minecraft:stone')
      for (const [dx, dz, block, items] of STAND) {
        await run(`setblock ~${dx} ~ ~${dz} ${block}`)
        for (let i = 0; i < items.length; i++) { const [name, count] = items[i].split(' '); await run(`item replace block ~${dx} ~ ~${dz} container.${i * 2} with ${name} ${count}`) }
      }
      await sleep(1500)
    }
    const started = Date.now()
    const result = await bot.arena.sortChests({ radius: Number(process.env.RADIUS || 12), log: (line) => console.log('  |', line) })
    console.log('RESULT ok=' + result.ok, 'moved=' + result.moved, 'left=' + result.left, 'containers=' + result.containers.length, 'seconds=' + Math.round((Date.now() - started) / 1000))
  } catch (err) { console.log('FAILED', err && err.stack) }
  bot.quit()
})
setTimeout(() => { console.log('TIMEOUT'); process.exit(2) }, Number(process.env.LIMIT || 170) * 1000)
