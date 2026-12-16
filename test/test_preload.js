'use strict'
// The preload against a fake minecraft-protocol 1.20.1 server that speaks the
// Immersive Portals wire changes as read from the mod sources. This proves the
// adapter matches that reading; it does NOT prove the reading matches a real
// server (that was checked live, see README).
// Run: ARENA_MODCOMPAT=fml3 NODE_OPTIONS=--require=<abs path>/preload.cjs node test_preload.js
// NM: optional node_modules directory with mineflayer (with its trailing slash).
const assert = require('node:assert')
const NM = process.env.NM || ''
const mc = require(NM + 'minecraft-protocol')
const mineflayer = require(NM + 'mineflayer')
const mcData = require(NM + 'minecraft-data')('1.20.1')
const nbt = require(NM + 'prismarine-nbt')
const Chunk = require(NM + 'prismarine-chunk')('1.20.1')
const Item = require(NM + 'prismarine-item')('1.20.1')
const { Vec3 } = require(NM + 'vec3')

const OVERWORLD = 5 // integer ids the fake server gives to dimensions
const NETHER = 7
const UNKNOWN_STATE = 33283 // beyond every vanilla block state id
const CUSTOM_PAYLOAD = 0x17
const MOVE_SIZES = { position: 30, position_look: 38, look: 14, flying: 6 } // vanilla size + int32
const TOP = new Vec3(8, 63, 8)

function varInt (value) {
  const out = []
  let rest = value >>> 0
  do {
    let byte = rest & 127
    rest >>>= 7
    if (rest) byte |= 128
    out.push(byte)
  } while (rest)
  return Buffer.from(out)
}
function int32 (value) {
  const buffer = Buffer.alloc(4)
  buffer.writeInt32BE(value)
  return buffer
}
const string = (text) => Buffer.concat([varInt(Buffer.byteLength(text)), Buffer.from(text)])

// A chunk filled up to y = 63; `topState` replaces the top layer.
function chunkPacket (blockName, topState) {
  const chunk = new Chunk({ minY: -64, worldHeight: 384 })
  const state = mcData.blocksByName[blockName].defaultState
  for (let x = 0; x < 16; x++) {
    for (let z = 0; z < 16; z++) {
      for (let y = 0; y < 64; y++) chunk.setBlockStateId(new Vec3(x, y, z), y === 63 && topState ? topState : state)
    }
  }
  const light = chunk.dumpLight()
  return {
    x: 0,
    z: 0,
    heightmaps: nbt.comp({ MOTION_BLOCKING: nbt.longArray(Array.from({ length: 37 }, () => [0, 0])) }),
    chunkData: chunk.dump(),
    blockEntities: [],
    skyLightMask: light.skyLightMask,
    blockLightMask: light.blockLightMask,
    emptySkyLightMask: light.emptySkyLightMask,
    emptyBlockLightMask: light.emptyBlockLightMask,
    skyLight: light.skyLight,
    blockLight: light.blockLight,
    trustEdges: true
  }
}

const moves = [] // movement packets the server received
let botError = null
const server = mc.createServer({ 'online-mode': false, port: 0, version: '1.20.1', host: '127.0.0.1' })

server.on('playerJoin', (client) => {
  const raw = (name, params) => server.serializer.createPacketBuffer({ name, params })
  const payload = (channel, body) => client.writeRaw(Buffer.concat([varInt(CUSTOM_PAYLOAD), string(channel), body]))
  // a packet that belongs to a dimension, wrapped the way the mod does it
  const redirected = (dimension, name, params) => {
    const packet = raw(name, params)
    payload('imm_ptl:rd', Buffer.concat([int32(dimension), int32(packet[0]), packet.subarray(1)]))
  }
  const dimensions = nbt.comp({ intids: nbt.comp({ 'minecraft:overworld': nbt.int(OVERWORLD), 'minecraft:the_nether': nbt.int(NETHER) }) })
  payload('imm_ptl:dim_sync', nbt.writeUncompressed(dimensions, 'big'))
  client.write('login', { ...mcData.loginPacket, entityId: 1, worldName: 'minecraft:overworld', worldType: 'minecraft:overworld', gameMode: 0, previousGameMode: -1 })
  redirected(NETHER, 'map_chunk', chunkPacket('diamond_block')) // another dimension: must be ignored
  redirected(OVERWORLD, 'map_chunk', chunkPacket('stone', UNKNOWN_STATE))
  client.writeRaw(Buffer.concat([raw('position', { x: 8, y: 64, z: 8, yaw: 0, pitch: 0, flags: 0, teleportId: 1 }), int32(OVERWORLD)]))
  client.write('update_health', { health: 20, food: 20, foodSaturation: 5 })
  client.on('packet', (data, meta, buffer, full) => {
    if (meta.name in MOVE_SIZES) moves.push({ name: meta.name, size: full.length, dimension: full.readInt32BE(full.length - 4) })
  })
})

function check (bot) {
  // skills are attached to every bot
  assert.strictEqual(typeof bot.arena?.sortChests, 'function', 'bot.arena is missing')
  assert.strictEqual(bot.arena.categoryOf('minecraft:stone'), 'blocks')

  // the chunk of the bot's dimension arrived, the other one did not replace it
  assert.strictEqual(bot.blockAt(new Vec3(8, 60, 8))?.name, 'stone')
  // an unknown block state is a solid placeholder, and the bot stands on it
  assert.strictEqual(bot.blockAt(TOP)?.name, 'modded_block')
  assert.strictEqual(bot.world.getBlockType(TOP), 100000)
  assert.ok(bot.entity.onGround, 'the bot is not on the ground')
  assert.ok(Math.abs(bot.entity.position.y - 64) < 0.01, 'bot y is ' + bot.entity.position.y)

  // lookups that used to throw
  assert.strictEqual(new Item(5000, 2).name, 'modded_item_5000')
  assert.strictEqual(mcData.biomes[999]?.name, 'modded_biome_999')
  assert.strictEqual(mcData.blocksByStateId[1].name, 'stone', 'vanilla entries are untouched')
  assert.strictEqual(mcData.itemsByName['minecraft:stone_pickaxe'], mcData.itemsByName.stone_pickaxe)
  assert.strictEqual(mcData.itemsByName['minecraft:no_such_item'], undefined)

  // every movement packet carries the dimension id
  assert.ok(moves.length > 0, 'the server saw no movement packets')
  const bad = moves.filter(move => move.size !== MOVE_SIZES[move.name] || move.dimension !== OVERWORLD)
  assert.deepStrictEqual(bad, [])
  const stats = bot._client._immPtl.stats
  assert.ok(stats.rdSame >= 1 && stats.rdOther >= 1 && stats.posIn >= 1 && stats.moveOut >= 1, JSON.stringify(stats))
  assert.strictEqual(botError, null)
}

server.on('listening', () => {
  const bot = mineflayer.createBot({ host: '127.0.0.1', port: server.socketServer.address().port, username: 'T', version: '1.20.1', auth: 'offline' })
  bot.on('error', (err) => { botError = err.message })
  const finish = (code) => {
    bot.quit()
    server.close()
    setTimeout(() => process.exit(code), 100)
  }
  const timer = setTimeout(() => {
    console.log('RESULT FAIL no spawn in 8 s;', botError, '| moves', JSON.stringify(moves.slice(0, 2)))
    finish(1)
  }, 8000)
  bot.once('spawn', () => setTimeout(() => {
    clearTimeout(timer)
    try {
      check(bot)
      console.log('RESULT PASS')
      finish(0)
    } catch (err) {
      console.error(err)
      console.log('RESULT FAIL')
      finish(1)
    }
  }, 1500))
})
