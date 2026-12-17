'use strict'
// Entity metadata on a server whose mods add fields to the entity classes:
// vanilla fields arrive at later indexes, and the unmodified libraries must
// still find a dropped item and must not take a health value for a bed.
// Mindcraft reads a villager's profession and "is a baby" by their vanilla index too.
// The stand-ins below do what mineflayer's entities plugin does with a packet.
// Run: node test_entity_metadata.js   (NM=<...>/node_modules/ to use another install)
const assert = require('node:assert')
const { EventEmitter } = require('node:events')
const NM = process.env.NM || ''
const registry = require(NM + 'prismarine-registry')('1.20.1')
const Entity = require(NM + 'prismarine-entity')(registry)
const entityMetadata = require('../modcompat/entity-metadata')

const ITEM = registry.entitiesByName.item.id
const ZOMBIE = registry.entitiesByName.zombie.id
const FRAME = registry.entitiesByName.item_frame.id
const PEARL = registry.entitiesByName.ender_pearl.id
const MODDED = 5000 // an entity type the vanilla data does not know
const stack = (itemId, itemCount) => ({ present: true, itemId, itemCount })
const fields = (kind) => (kind === 'player' ? registry.entitiesByName.player : registry.entities[kind])?.metadataKeys || null

function world (layout = fields) {
  const client = new EventEmitter()
  const tracked = layout === null ? null : entityMetadata(client, layout)
  const entities = new Map()
  const sleeping = []
  const add = (id, type) => {
    const entity = new Entity(id)
    entity.name = registry.entities[type]?.name || 'modded'
    entities.set(id, entity)
  }
  client.on('login', (packet) => packet && add(packet.entityId, registry.entitiesByName.player.id))
  client.on('spawn_entity', (packet) => packet && add(packet.entityId, packet.type))
  client.on('named_entity_spawn', (packet) => packet && add(packet.entityId, registry.entitiesByName.player.id))
  client.on('entity_metadata', (packet) => {
    const entity = packet?.metadata && entities.get(packet.entityId)
    if (!entity) return
    for (const { key, value } of packet.metadata) entity.metadata[key] = value
    // lib/plugins/entities.js: the fields are named by their vanilla index
    const names = registry.entitiesByName[entity.name]?.metadataKeys
    const metas = names ? Object.fromEntries(packet.metadata.map(e => [names[e.key], e.value])) : {}
    if (metas.sleeping_pos || metas.pose === 2) sleeping.push(packet.entityId)
  })
  const send = (entityId, ...metadata) => {
    const packet = { entityId, metadata }
    client.emit('entity_metadata', packet)
    return packet.metadata
  }
  return { client, tracked, entities, sleeping, send, dropped: (id) => entities.get(id).getDroppedItem() }
}

function droppedItems () {
  assert.strictEqual(fields(ITEM).indexOf('item'), 8, 'vanilla 1.20.1 keeps the stack at index 8')

  // the fault: without the correction the library throws
  let w = world(null)
  w.client.emit('spawn_entity', { entityId: 1, type: ITEM })
  w.send(1, { key: 14, type: 'item_stack', value: stack(22, 3) })
  assert.throws(() => w.dropped(1), TypeError)

  // the stack at index 14 (what Abyssal Ascent sends) is found again
  w = world()
  w.client.emit('spawn_entity', { entityId: 1, type: ITEM })
  w.send(1, { key: 14, type: 'item_stack', value: stack(22, 3) })
  assert.deepStrictEqual([w.dropped(1).type, w.dropped(1).count], [22, 3])
  assert.deepStrictEqual(w.entities.get(1).metadata[14], stack(22, 3), 'the original field stays where it was')

  // a mod's own field at the vanilla index, in the same packet or a later one, does not hide the stack
  w.client.emit('spawn_entity', { entityId: 2, type: ITEM })
  w.send(2, { key: 8, type: 'int', value: 7 }, { key: 14, type: 'item_stack', value: stack(30, 1) })
  assert.strictEqual(w.dropped(2).type, 30)
  assert.deepStrictEqual(w.send(2, { key: 8, type: 'int', value: 9 }, { key: 0, type: 'byte', value: 0 }), [{ key: 0, type: 'byte', value: 0 }])
  assert.strictEqual(w.dropped(2).type, 30, 'after a later update of the mod field')
  w.send(2, { key: 14, type: 'item_stack', value: stack(30, 5) }) // two drops merged
  assert.strictEqual(w.dropped(2).count, 5)

  // vanilla layout: the packet is passed on as it came, as the same array
  w.client.emit('spawn_entity', { entityId: 4, type: ITEM })
  const plain = { entityId: 4, metadata: [{ key: 8, type: 'item_stack', value: stack(22, 2) }, { key: 0, type: 'byte', value: 0 }] }
  const before = plain.metadata
  w.client.emit('entity_metadata', plain)
  assert.strictEqual(plain.metadata, before)
  assert.strictEqual(w.dropped(4).count, 2)

  // two stacks: no way to tell which one is the item, so nothing is guessed
  w.client.emit('spawn_entity', { entityId: 6, type: ITEM })
  assert.strictEqual(w.send(6, { key: 14, type: 'item_stack', value: stack(1, 1) }, { key: 15, type: 'item_stack', value: stack(2, 1) }).length, 2)
  // an item frame keeps its item in a field of the same name and index: corrected the same way
  w.client.emit('spawn_entity', { entityId: 7, type: FRAME })
  assert.deepStrictEqual(w.send(7, { key: 14, type: 'item_stack', value: stack(22, 1) }).map(e => e.key), [14, 8])
  // entities without such a field (a thrown pearl) and modded ones are not touched at all
  w.client.emit('spawn_entity', { entityId: 8, type: PEARL })
  w.client.emit('spawn_entity', { entityId: 9, type: MODDED })
  for (const id of [8, 9]) {
    assert.deepStrictEqual(w.send(id, { key: 8, type: 'int', value: 1 }, { key: 14, type: 'item_stack', value: stack(22, 1) }).map(e => e.key), [8, 14])
  }
  assert.ok(!w.tracked.has(8) && !w.tracked.has(9), 'only entities with a field to correct are remembered')
}

function sleepingPosition () {
  const health = { key: 14, type: 'float', value: 20 }
  const bed = { x: 1, y: 64, z: 2 }

  // the fault: health at index 14 reads as "asleep", for the bot itself at login
  let w = world(null)
  w.client.emit('login', { entityId: 10 })
  w.send(10, { ...health })
  assert.deepStrictEqual(w.sleeping, [10])

  w = world()
  w.client.emit('login', { entityId: 10 })
  w.client.emit('spawn_entity', { entityId: 11, type: ZOMBIE })
  w.client.emit('named_entity_spawn', { entityId: 12 })
  for (const id of [10, 11, 12]) assert.deepStrictEqual(w.send(id, { ...health }, { key: 0, type: 'byte', value: 0 }).map(e => e.key), [0])
  assert.deepStrictEqual(w.sleeping, [], 'a health value is not a bed')

  // a real sleeping position, moved to 19, is still seen; so is the pose, which did not move
  w.send(12, { key: 19, type: 'optional_block_pos', value: bed })
  assert.deepStrictEqual(w.sleeping, [12])
  assert.deepStrictEqual(w.entities.get(12).metadata[14], bed)
  w.send(11, { key: 6, type: 'pose', value: 2 })
  assert.deepStrictEqual(w.sleeping, [12, 11])
  // waking up: the position is cleared at both indexes
  w.send(12, { key: 19, type: 'optional_block_pos', value: undefined })
  assert.strictEqual(w.entities.get(12).metadata[14], undefined)
  assert.deepStrictEqual(w.sleeping, [12, 11])

  // a field of that type before the vanilla index is some other field, not a moved one
  assert.deepStrictEqual(w.send(11, { key: 5, type: 'optional_block_pos', value: bed }).map(e => e.key), [5])
  // a packet with nothing to correct is passed on as the same array
  const untouched = { entityId: 11, metadata: [{ key: 0, type: 'byte', value: 0 }] }
  const same = untouched.metadata
  w.client.emit('entity_metadata', untouched)
  assert.strictEqual(untouched.metadata, same)

  // vanilla layout: nothing changes
  const vanilla = w.send(11, { key: 9, type: 'float', value: 20 }, { key: 14, type: 'optional_block_pos', value: bed })
  assert.deepStrictEqual(vanilla.map(e => e.key), [9, 14])
  assert.deepStrictEqual(w.sleeping, [12, 11, 11])
}

function villagersAndBabies () {
  const VILLAGER = registry.entitiesByName.villager.id
  const ZOMBIE_VILLAGER = registry.entitiesByName.zombie_villager.id
  const COW = registry.entitiesByName.cow.id
  const PIGLIN = registry.entitiesByName.piglin.id
  assert.deepStrictEqual(['baby', 'villager_data'].map(name => fields(VILLAGER).indexOf(name)), [16, 18], 'vanilla 1.20.1')
  assert.deepStrictEqual([fields(ZOMBIE_VILLAGER).indexOf('villager_data'), fields(PIGLIN).indexOf('baby')], [20, 17])
  const farmer = { villagerType: 2, villagerProfession: 5, level: 1 }
  const data = (key, value = farmer) => ({ key, type: 'villager_data', value })
  const flag = (key, value = true) => ({ key, type: 'boolean', value })
  const meta = (w, id) => w.entities.get(id).metadata

  // Abyssal Ascent: the villager data arrives at 24, "is a baby" at 22; 16 and 18 carry fields of a living entity
  let w = world()
  w.client.emit('spawn_entity', { entityId: 1, type: ZOMBIE })
  const early = { entityId: 1, metadata: [flag(22)] }
  const asItCame = early.metadata
  w.client.emit('entity_metadata', early)
  assert.strictEqual(early.metadata, asItCame, 'no villager seen yet: how far the mob fields moved is not known')
  assert.strictEqual(meta(w, 1)[16], undefined)

  w.client.emit('spawn_entity', { entityId: 2, type: VILLAGER })
  assert.deepStrictEqual(w.send(2, { key: 18, type: 'int', value: 0 }, data(24)).map(e => [e.key, e.type]), [[24, 'villager_data'], [18, 'villager_data']])
  assert.deepStrictEqual(meta(w, 2)[18], farmer, 'the profession is where Mindcraft reads it')
  // a baby villager, in one packet with its data and in a packet of its own
  w.client.emit('spawn_entity', { entityId: 3, type: VILLAGER })
  w.send(3, flag(22), data(24))
  assert.deepStrictEqual([meta(w, 3)[16], meta(w, 3)[18]], [true, farmer])
  w.send(3, flag(22, false))
  assert.strictEqual(meta(w, 3)[16], false, 'grown up')

  // from the first villager on, every kind of mob: also one that was there before
  w.send(1, flag(22))
  assert.strictEqual(meta(w, 1)[16], true)
  w.client.emit('spawn_entity', { entityId: 4, type: COW })
  assert.deepStrictEqual(w.send(4, flag(16)), [], 'an adult under a beacon: the flag at 16 is "ambient effect", not "baby"')
  assert.strictEqual(meta(w, 4)[16], undefined)
  assert.deepStrictEqual(w.send(4, { key: 22, type: 'int', value: 1 }).map(e => e.key), [22], 'another type at that place is not copied')
  w.client.emit('spawn_entity', { entityId: 5, type: PIGLIN })
  w.send(5, flag(23))
  assert.strictEqual(meta(w, 5)[17], true, 'a piglin keeps it one place later, in vanilla too')
  w.client.emit('spawn_entity', { entityId: 6, type: ZOMBIE_VILLAGER })
  w.send(6, flag(22), data(26))
  assert.deepStrictEqual([meta(w, 6)[16], meta(w, 6)[20]], [true, farmer])
  // entities without these fields are passed on as before
  w.client.emit('spawn_entity', { entityId: 7, type: ITEM })
  assert.deepStrictEqual(w.send(7, flag(16), flag(22)).map(e => e.key), [16, 22])

  // two sightings that disagree: the distance is not trusted any more, "baby" is left as it came
  w.send(6, data(27))
  assert.deepStrictEqual(meta(w, 6)[20], farmer, 'the data itself is still found by its type')
  w.client.emit('spawn_entity', { entityId: 8, type: COW })
  assert.deepStrictEqual(w.send(8, flag(16), flag(22)).map(e => e.key), [16, 22])
  w.send(2, data(24))
  assert.deepStrictEqual(w.send(8, flag(22)).map(e => e.key), [22], 'and a later sighting does not bring the trust back')

  // a distance at which one field arrives where another is expected: with two places, "is a baby" comes at the
  // vanilla index of the villager data. Each field is taken from the packet as it came, not from one already changed
  w = world()
  w.client.emit('spawn_entity', { entityId: 1, type: VILLAGER })
  assert.deepStrictEqual(w.send(1, flag(18), data(20)).map(e => [e.key, e.type]), [[20, 'villager_data'], [18, 'villager_data'], [16, 'boolean']])
  assert.deepStrictEqual([meta(w, 1)[16], meta(w, 1)[18]], [true, farmer])
  assert.deepStrictEqual(w.send(1, flag(18, false)), [flag(16, false)], 'in a packet of its own too')
  w = world()
  w.client.emit('spawn_entity', { entityId: 1, type: ZOMBIE_VILLAGER })
  w.send(1, flag(20), data(24)) // four places: the same for a zombie villager, whose data is at 20
  assert.deepStrictEqual([meta(w, 1)[16], meta(w, 1)[20]], [true, farmer])

  // two fields of that type in one packet say nothing
  w = world()
  w.client.emit('spawn_entity', { entityId: 1, type: VILLAGER })
  w.client.emit('spawn_entity', { entityId: 2, type: COW })
  assert.strictEqual(w.send(1, data(24), data(25)).length, 2)
  assert.deepStrictEqual(w.send(2, flag(22)).map(e => e.key), [22])

  // vanilla layout: nothing moved, nothing changes, the packets are the same arrays
  w = world()
  w.client.emit('spawn_entity', { entityId: 1, type: VILLAGER })
  w.client.emit('spawn_entity', { entityId: 2, type: COW })
  for (const packet of [{ entityId: 1, metadata: [flag(16), data(18)] }, { entityId: 2, metadata: [flag(16), flag(22)] }]) {
    const before = packet.metadata
    w.client.emit('entity_metadata', packet)
    assert.strictEqual(packet.metadata, before)
  }
  assert.deepStrictEqual([meta(w, 1)[16], meta(w, 1)[18], meta(w, 2)[16]], [true, farmer, true])
  // a sighting in the vanilla place counts: one that moved, after it, is a disagreement like any other
  w.send(1, data(24))
  assert.deepStrictEqual(w.send(2, flag(22)).map(e => e.key), [22])
}

function housekeeping () {
  const w = world()
  w.client.emit('spawn_entity', { entityId: 1, type: ITEM })
  w.client.emit('spawn_entity', { entityId: 2, type: ZOMBIE })
  assert.ok(w.tracked.has(1) && w.tracked.has(2))
  w.client.emit('entity_destroy', { entityIds: [1, 2] })
  assert.strictEqual(w.tracked.size, 0, 'entities that left are forgotten')
  // an id that comes back as another kind of entity (no destroy packet after a change of dimension)
  // does not inherit the rules of the item that had it: an end crystal keeps its beam target at 8
  w.client.emit('spawn_entity', { entityId: 3, type: ITEM })
  w.client.emit('spawn_entity', { entityId: 3, type: registry.entitiesByName.end_crystal.id })
  assert.ok(!w.tracked.has(3))
  assert.deepStrictEqual(w.send(3, { key: 8, type: 'optional_block_pos', value: { x: 0, y: 0, z: 0 } }).map(e => e.key), [8])
  // damaged packets are ignored
  for (const name of ['login', 'spawn_entity', 'named_entity_spawn', 'entity_destroy', 'entity_metadata']) {
    w.client.emit(name, undefined)
    w.client.emit(name, {})
  }
  // the list of tracked entities cannot grow without limit
  for (let id = 100; id < 100 + 5000; id++) w.client.emit('spawn_entity', { entityId: id, type: ITEM })
  assert.ok(w.tracked.size <= 4096, String(w.tracked.size))

  // data that is not loaded yet: nothing is tracked, nothing throws, and it is asked for again
  let ready = false
  const late = world((kind) => (ready ? fields(kind) : null))
  late.client.emit('login', { entityId: 10 })
  late.client.emit('spawn_entity', { entityId: 1, type: ITEM })
  assert.strictEqual(late.tracked.size, 0)
  assert.strictEqual(late.send(10, { key: 14, type: 'float', value: 20 }).length, 1)
  ready = true
  late.client.emit('spawn_entity', { entityId: 2, type: ITEM })
  late.send(2, { key: 14, type: 'item_stack', value: stack(22, 1) })
  assert.strictEqual(late.dropped(2).type, 22)
  assert.strictEqual(late.send(10, { key: 14, type: 'float', value: 20 }).length, 0, 'the bot itself is corrected once the data is there')
}

droppedItems()
sleepingPosition()
villagersAndBabies()
housekeeping()
console.log('RESULT PASS')
