'use strict'
// A listener that throws on modded data (missing item metadata, unknown
// entity fields) must not take the whole process down: node-minecraft-protocol
// rethrows it from the framing stream as an uncaught exception. The exception
// is logged (the first time and every hundredth) and the session lives.
// Each listener is guarded on its own: the ones registered after the failing
// one still get the packet (the keep-alive answer, the cleanup).
const MAX_DISTINCT_ERRORS = 200

module.exports = function firewall (client, tag = '[modcompat]', maxDistinct = MAX_DISTINCT_ERRORS) {
  const seen = new Map()
  const emit = client.emit
  function report (name, err) {
    // messages can differ in every packet: past the limit they share one counter per event
    let key = `${String(name)}|${err?.message}`
    if (!seen.has(key) && seen.size >= maxDistinct) key = `${String(name)}|(other errors)`
    const n = (seen.get(key) || 0) + 1
    seen.set(key, n)
    if (n === 1 || n % 100 === 0) {
      const where = String(err?.stack).split('\n').slice(0, 4).join(' | ')
      console.error(`${tag} listener for '${String(name)}' threw (${n}x): ${where}`)
    }
  }
  client.emit = function guardedEmit (name, ...args) {
    // 'error' keeps Node's own rules: with no listener it must throw
    if (name === 'error') return emit.call(this, name, ...args)
    // a copy, as in Node: listeners added or removed during the dispatch do not change it;
    // the raw entries, so a once() listener removes itself when it is called
    const listeners = this.rawListeners(name)
    for (const listener of listeners) {
      try {
        Reflect.apply(listener, this, args)
      } catch (err) {
        report(name, err)
      }
    }
    return listeners.length > 0
  }
  return seen
}
