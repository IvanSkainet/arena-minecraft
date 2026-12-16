'use strict'
// Mods add synced fields of their own to the entity classes (Abyssal Ascent:
// five or six to the base class, one more to living entities), so the vanilla
// fields behind them arrive at later indexes. Libraries read the vanilla index:
//   - the stack of a dropped item (and of an item frame) is at 14, not 8:
//     prismarine-entity's getDroppedItem throws on the hole at 8, once per
//     item picked up;
//   - index 14 of a living entity, vanilla's "sleeping position", carries its
//     health: mineflayer takes the number for a bed and decides that the
//     entity sleeps. For the bot itself that happens at login, bot.isSleeping
//     stays true and it can never use a bed.
//
// A full map of the moved fields is not available on the wire. These two are
// the ones the libraries act on, and each is the only field of its type that
// the entity has, so it can be recognised wherever it went:
//   - what arrives at the vanilla index with another type is not that field:
//     it is taken out of the packet (nothing could read it under that index);
//   - the field itself, found further on, is copied to the vanilla index.
// Everything else is passed on as it came. Needs a version whose data lists
// the metadata fields of an entity (1.19.4 and later).
const ANCHORS = { item: 'item_stack', sleeping_pos: 'optional_block_pos' }
const MAX_TRACKED = 4096

function correct (entries, index, type) {
  const typed = entries.filter(entry => entry?.type === type)
  if (typed.some(entry => entry.key === index)) return entries // the vanilla place: nothing moved
  const moved = typed.filter(entry => entry.key > index)
  const found = moved.length === 1 // two candidates: not guessed
  const kept = entries.filter(entry => entry?.key !== index)
  if (!found && kept.length === entries.length) return entries
  if (found) kept.push({ ...moved[0], key: index })
  return kept
}

// layout(kind): the vanilla field names of an entity type id, or of 'player',
// in index order; null for a modded entity or while the data is not loaded.
module.exports = function entityMetadata (client, layout) {
  const tracked = new Map() // entity id -> [[vanilla index, type], ...]
  const known = new Map() // kind -> the same list
  let self = null

  function anchorsOf (kind) {
    if (known.has(kind)) return known.get(kind)
    const names = layout(kind)
    if (!Array.isArray(names)) return null // asked again next time
    const anchors = Object.entries(ANCHORS).map(([name, type]) => [names.indexOf(name), type]).filter(([index]) => index >= 0)
    known.set(kind, anchors)
    return anchors
  }
  function track (id, kind) {
    tracked.delete(id) // an id can be reused after a change of dimension, with no destroy packet in between
    const anchors = anchorsOf(kind)
    if (!anchors?.length) return
    if (tracked.size >= MAX_TRACKED) tracked.clear() // destroy packets were lost (another dimension): start over
    tracked.set(id, anchors)
  }

  client.on('login', (packet) => { self = packet?.entityId ?? null })
  client.on('spawn_entity', (packet) => track(packet?.entityId, packet?.type))
  client.on('named_entity_spawn', (packet) => track(packet?.entityId, 'player'))
  client.on('entity_destroy', (packet) => {
    for (const id of packet?.entityIds || []) tracked.delete(id)
  })
  // Registered before mineflayer's own listener, which then reads the packet.
  client.on('entity_metadata', (packet) => {
    if (!Array.isArray(packet?.metadata)) return
    const anchors = packet.entityId === self ? anchorsOf('player') : tracked.get(packet.entityId)
    for (const [index, type] of anchors || []) packet.metadata = correct(packet.metadata, index, type)
  })
  return tracked
}
