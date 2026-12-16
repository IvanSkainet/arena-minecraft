'use strict'
// Small parts of the layer against fakes: dimension tracking of the Immersive
// Portals adapter, and the listener firewall. (The adapter against a fake
// server is in test_preload.js.)
// Run: node test_immptl.js   (NM=<...>/node_modules/ to use another install)
const assert = require('node:assert')
const { EventEmitter } = require('node:events')
const NM = process.env.NM || ''
const nbt = require(NM + 'prismarine-nbt')
const installImmPtl = require('../modcompat/immptl-compat')
const firewall = require('../modcompat/firewall')

const CUSTOM_PAYLOAD = 0x17 // clientbound, 1.20.1
const KEEP_ALIVE = 0x23
const POSITION = 0x3c
const string = (text) => Buffer.concat([Buffer.from([Buffer.byteLength(text)]), Buffer.from(text)])
function int32 (value) {
  const buffer = Buffer.alloc(4)
  buffer.writeInt32BE(value)
  return buffer
}
const payload = (channel, body) => Buffer.concat([Buffer.from([CUSTOM_PAYLOAD]), string(channel), body])
const redirected = (dimension, packetId, body) => payload('imm_ptl:rd', Buffer.concat([int32(dimension), int32(packetId), body]))

function dimensions () {
  // a client that is in the play state, with a parser that records what it is given
  const client = new EventEmitter()
  client.version = '1.20.1'
  client.state = 'play'
  const parsed = []
  let unreadable = false
  client.deserializer = {
    parsePacketBuffer (buffer) {
      if (unreadable) throw new Error('Read error')
      parsed.push(buffer)
      return { data: { name: 'parsed', params: {} } }
    }
  }
  client.write = () => {}
  const st = installImmPtl(client)
  const feed = (buffer) => client.deserializer.parsePacketBuffer(buffer)

  client.emit('login', { worldName: 'minecraft:overworld' })
  assert.deepStrictEqual([st.active, st.dimName, st.dimId], [false, 'minecraft:overworld', null], 'no table yet')
  const table = nbt.writeUncompressed(nbt.comp({ intids: nbt.comp({ 'minecraft:overworld': nbt.int(5), 'minecraft:the_nether': nbt.int(7) }) }), 'big')
  feed(payload('imm_ptl:dim_sync', table))
  assert.deepStrictEqual([st.active, st.dimId], [true, 5], 'the table names the dimension the bot is already in')

  client.emit('respawn', { worldName: 'minecraft:the_nether' })
  assert.strictEqual(st.dimId, 7)
  feed(redirected(5, KEEP_ALIVE, Buffer.alloc(8)))
  assert.strictEqual(st.stats.rdOther, 1, 'a packet for the dimension the bot has left is set aside')

  // a dimension the table does not know: its id is unknown, not "the previous one"
  client.emit('respawn', { worldName: 'testmod:pocket' })
  assert.deepStrictEqual([st.dimName, st.dimId], ['testmod:pocket', null])
  parsed.length = 0
  const answer = feed(redirected(9, KEEP_ALIVE, Buffer.alloc(8)))
  assert.strictEqual(answer.data.name, 'parsed', 'until the id is known, redirected packets are delivered')
  assert.deepStrictEqual([...parsed.at(-1)], [KEEP_ALIVE, 0, 0, 0, 0, 0, 0, 0, 0], 'unwrapped: packet id, then the body')
  assert.deepStrictEqual([st.stats.rdSame, st.stats.rdOther], [1, 1])

  // the table arrives again and now knows the name
  const wider = nbt.writeUncompressed(nbt.comp({ intids: nbt.comp({ 'minecraft:overworld': nbt.int(5), 'testmod:pocket': nbt.int(9) }) }), 'big')
  feed(payload('imm_ptl:dim_sync', wider))
  assert.strictEqual(st.dimId, 9)
  assert.strictEqual(installImmPtl(client), st, 'installed once per client')

  // a position packet carries the dimension id in its last four bytes
  parsed.length = 0
  feed(Buffer.concat([Buffer.from([POSITION]), Buffer.alloc(34), int32(5)]))
  assert.deepStrictEqual([st.dimId, parsed.at(-1).length], [5, 35], 'the id is cut off before the packet is read')
  // a damaged one must not move the bot to another dimension
  const posIn = st.stats.posIn
  unreadable = true
  assert.throws(() => feed(Buffer.concat([Buffer.from([POSITION]), Buffer.alloc(1), int32(7)])), /Read error/)
  unreadable = false
  assert.deepStrictEqual([st.dimId, st.stats.posIn], [5, posIn], 'the dimension is kept when the packet could not be read')
}

function listenerFirewall () {
  const errors = []
  const consoleError = console.error
  console.error = (...args) => errors.push(args.join(' '))
  try {
    const client = new EventEmitter()
    const seen = firewall(client, '[test]', 3)
    let calls = 0
    client.on('packet', (n) => {
      calls++
      throw new Error('bad packet ' + n)
    })
    client.on('fine', () => { calls++ })
    for (let n = 0; n < 250; n++) assert.strictEqual(client.emit('packet', n), true, 'the exception does not reach the caller')
    assert.strictEqual(client.emit('fine'), true)
    assert.strictEqual(calls, 251)
    assert.strictEqual(client.emit('nobody listens'), false)

    // the listeners after a failing one still get the event, in order, with the client as `this`
    const order = []
    client.on('keep_alive', () => { throw new Error('an early listener fails') })
    client.on('keep_alive', function (id) { order.push(['answer', id, this === client]) })
    client.once('keep_alive', () => order.push(['once']))
    client.on('keep_alive', () => client.on('keep_alive', () => order.push(['added during dispatch'])))
    client.emit('keep_alive', 7)
    assert.deepStrictEqual(order, [['answer', 7, true], ['once']], 'a listener added during the dispatch waits for the next event')
    order.length = 0
    client.removeAllListeners('keep_alive')
    client.once('keep_alive', () => order.push('once'))
    client.emit('keep_alive', 8)
    client.emit('keep_alive', 9)
    assert.deepStrictEqual(order, ['once'], 'once() still means once')
    // three distinct messages are remembered; the other 247 share one counter
    assert.deepStrictEqual([...seen.keys()], ['packet|bad packet 0', 'packet|bad packet 1', 'packet|bad packet 2', 'packet|(other errors)', 'keep_alive|(other errors)'])
    assert.strictEqual(seen.get('packet|(other errors)'), 247)
    assert.strictEqual(errors.length, 7, 'each first time, then every hundredth: 3 + 1 + 2, and the keep_alive one')
    assert.match(errors[0], /^\[test\] listener for 'packet' threw \(1x\): Error: bad packet 0/)
    assert.match(errors[5], /threw \(200x\)/)

    // an exception from an 'error' listener is the application's own business
    client.on('error', () => { throw new Error('from the error listener') })
    assert.throws(() => client.emit('error', new Error('x')), /from the error listener/)
  } finally {
    console.error = consoleError
  }
}

dimensions()
listenerFirewall()
console.log('RESULT PASS')
