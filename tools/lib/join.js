'use strict'
// What the probes share: join a server as a mineflayer bot, print what happens,
// and leave with an exit code that tells a script how it went:
//   0  the task finished and the bot left on its own
//   1  kicked, disconnected early, a connection error, or the task failed
//   2  the time limit ran out
// mineflayer is taken from the directory the probe is started in (an
// application checkout such as Mindcraft), not from this repository.
//   HOST, PORT, NAME, VERSION   where and as whom to join
const { createRequire } = require('node:module')
const path = require('node:path')

const appRequire = createRequire(path.join(process.cwd(), 'probe.js'))
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms))

function number (value, fallback) {
  const parsed = Number(value)
  return value !== undefined && value !== '' && Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback
}

// task(bot) runs once after spawn; its return value false, or an exception, means failure.
function join ({ env = process.env, limitSeconds, plugins = [], task }) {
  let mineflayer
  try {
    mineflayer = appRequire('mineflayer')
  } catch (err) {
    console.log(`FAILED mineflayer is not installed in ${process.cwd()} (start the probe from the application's directory): ${err.message}`)
    process.exit(1)
  }
  let code = null
  const finish = (value) => {
    if (code === null) code = value
  }
  const bot = mineflayer.createBot({
    host: env.HOST || '127.0.0.1',
    port: number(env.PORT, 25565),
    username: env.NAME || 'ArenaProbe',
    version: env.VERSION || '1.20.1',
    auth: 'offline',
    hideErrors: true
  })
  for (const plugin of plugins) bot.loadPlugin(plugin(appRequire))
  bot.on('kicked', reason => {
    console.log('KICKED', String(typeof reason === 'string' ? reason : JSON.stringify(reason)).slice(0, 300))
    finish(1)
  })
  bot.on('error', err => {
    console.log('ERR', err.message)
    finish(1)
  })
  bot.on('end', reason => {
    console.log('END', reason)
    // an end that nobody asked for is a failure too
    process.exit(code === null ? 1 : code)
  })
  bot.once('spawn', async () => {
    try {
      const result = await task(bot)
      finish(result === false ? 1 : 0)
    } catch (err) {
      console.log('FAILED', err?.stack)
      finish(1)
    }
    bot.quit()
  })
  const timer = setTimeout(() => {
    console.log(`TIMEOUT after ${limitSeconds} s`)
    process.exit(2)
  }, limitSeconds * 1000)
  timer.unref()
  return bot
}

module.exports = { join, sleep, number, appRequire }
