'use strict'
// Joins a server, sends chat lines and prints what the server says. Handy for
// server commands without a human at the keyboard, e.g. CMDS="/kubejs reload server_scripts".
//
// Start it from a directory whose node_modules has mineflayer (an application
// checkout). For a modded server set the layer up first, as in modcompat/README.md:
//   ARENA_MODCOMPAT=fml3  NODE_OPTIONS=--require=<abs path>/modcompat/preload.cjs
//
//   CMDS    chat lines separated by ";;"
//   GAP     milliseconds between lines, default 2500
//   WAIT    seconds to keep listening after the last line, default 8
//   LIMIT   overall time limit in seconds; by default enough for joining (60 s),
//           every line and the wait
//   HOST, PORT, NAME, VERSION   see lib/join.js; the exit codes are listed there too
const { join, sleep, number } = require('./lib/join')

const env = process.env
const commands = (env.CMDS || '').split(';;').map(text => text.trim()).filter(Boolean)
const gapMs = number(env.GAP, 2500)
const waitSeconds = number(env.WAIT, 8)
const JOIN_SECONDS = 60
const needed = JOIN_SECONDS + Math.ceil(commands.length * gapMs / 1000) + waitSeconds

const bot = join({
  limitSeconds: number(env.LIMIT, needed),
  task: async (bot) => {
    console.log('SPAWN')
    await sleep(1500)
    for (const command of commands) {
      console.log('SEND', command)
      bot.chat(command)
      await sleep(gapMs)
    }
    await sleep(waitSeconds * 1000)
    console.log('DONE')
  }
})
bot.on('messagestr', (message, position) => console.log('MSG[' + position + ']', String(message).slice(0, 400)))
