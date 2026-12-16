'use strict'
// A listener that throws on modded data (missing item metadata, unknown
// entity fields) must not take the whole process down: node-minecraft-protocol
// rethrows it from the framing stream as an uncaught exception. The exception
// is logged (the first time and every hundredth) and the session lives.
const MAX_DISTINCT_ERRORS = 200

module.exports = function firewall (client, tag = '[modcompat]', maxDistinct = MAX_DISTINCT_ERRORS) {
  const seen = new Map()
  const emit = client.emit
  client.emit = function guardedEmit (name, ...args) {
    try {
      return emit.call(this, name, ...args)
    } catch (err) {
      if (name === 'error') throw err
      // messages can differ in every packet: past the limit they share one counter per event
      let key = `${String(name)}|${err?.message}`
      if (!seen.has(key) && seen.size >= maxDistinct) key = `${String(name)}|(other errors)`
      const n = (seen.get(key) || 0) + 1
      seen.set(key, n)
      if (n === 1 || n % 100 === 0) {
        const where = String(err?.stack).split('\n').slice(0, 4).join(' | ')
        console.error(`${tag} listener for '${String(name)}' threw (${n}x): ${where}`)
      }
      return true
    }
  }
  return seen
}
