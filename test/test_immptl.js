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
  client.deserializer = {
    parsePacketBuffer (buffer) {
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
    // three distinct messages are remembered; the other 247 share one counter
    assert.deepStrictEqual([...seen.keys()], ['packet|bad packet 0', 'packet|bad packet 1', 'packet|bad packet 2', 'packet|(other errors)'])
    assert.strictEqual(seen.get('packet|(other errors)'), 247)
    assert.strictEqual(errors.length, 6, 'each first time, then every hundredth: 3 + 1 + 2')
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
