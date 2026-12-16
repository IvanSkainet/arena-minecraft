// Join through the compatibility preload, send chat lines (env CMDS, separated by ";;"), print what the server says.
// Run from a directory that has mineflayer installed, with ARENA_MODCOMPAT and NODE_OPTIONS set as in README.md.
// Handy for server commands without a human at the keyboard, e.g. CMDS="/kubejs reload server_scripts".
const mineflayer = require('mineflayer')

const env = process.env
const commands = (env.CMDS || '').split(';;').map(text => text.trim()).filter(Boolean)
const WAIT_SECONDS = Number(env.WAIT || 8)
const GAP_MS = Number(env.GAP || 2500)
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms))

const bot = mineflayer.createBot({
  host: env.HOST || '127.0.0.1',
  port: Number(env.PORT || 25565),
  username: env.NAME || 'ArenaProbe',
  version: env.VERSION || '1.20.1',
  auth: 'offline',
  hideErrors: true
})
bot.on('messagestr', (message, position) => console.log('MSG[' + position + ']', String(message).slice(0, 400)))
bot.on('kicked', reason => console.log('KICKED', String(reason).slice(0, 300)))
bot.on('error', err => console.log('ERR', err.message))
bot.on('end', reason => {
  console.log('END', reason)
  process.exit(0)
})
bot.once('spawn', async () => {
  console.log('SPAWN')
  await sleep(1500)
  for (const command of commands) {
    console.log('SEND', command)
    bot.chat(command)
    await sleep(GAP_MS)
  }
  await sleep(WAIT_SECONDS * 1000)
  console.log('DONE')
  bot.quit()
})
