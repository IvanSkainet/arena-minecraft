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
// A full map of the moved fields is not available on the wire. Three fields can
// be recognised wherever they went, because each is the only field of its type
// that the entity has: the two above, and the data of a villager (its
// profession, which Mindcraft reads at index 18):
//   - what arrives at the vanilla index with another type is not that field:
//     it is taken out of the packet (nothing could read it under that index);
//   - the field itself, found further on, is copied to the vanilla index.
//
// "Is a baby" is a boolean among other booleans and cannot be told by its type.
// It sits two or three places before the villager data, in the fields that the
// mob classes add after those of a living entity, so the distance that the
// villager data moved is taken for it too: once a villager or a zombie villager
// has been seen, the boolean that far behind the vanilla index of `baby` is
// copied to that index, for every kind of mob. Until then, and when two
// sightings disagree, `baby` is left as it came. A mod that adds a field to one
// mob class only is not covered by this: for that class the distance is another
// one, and the boolean that is copied is not `baby`. The wire does not say which
// class a field belongs to, so this cannot be checked beyond the type.
//
// Everything else is passed on as it came. Needs a version whose data lists
// the metadata fields of an entity (1.19.4 and later).
const ANCHORS = { item: 'item_stack', sleeping_pos: 'optional_block_pos', villager_data: 'villager_data' }
const FOLLOWERS = { baby: 'boolean' } // moved by as much as the villager data
const MAX_TRACKED = 4096

// Every question below is asked of the packet as it came. A field that moved
// can arrive at the vanilla index of another one ("is a baby" at the place of
// the villager data, when both moved by two), so nothing is looked up in a
// packet that was already changed.

// What belongs at the vanilla index: null when the packet is right as it is,
// else { entry }: the field found further on, or undefined when what is there
// is some other field and this one is not in the packet.
function moved (entries, index, type) {
  const typed = entries.filter(entry => entry?.type === type)
  if (typed.some(entry => entry.key === index)) return null // the vanilla place: nothing moved
  const further = typed.filter(entry => entry.key > index)
  return replacement(entries, index, further.length === 1 ? further[0] : undefined) // two candidates: not guessed
}

// The same for a field known to be `shift` places further on.
function shifted (entries, index, type, shift) {
  return replacement(entries, index, entries.find(entry => entry?.key === index + shift && entry.type === type))
}

function replacement (entries, index, entry) {
  return entry || entries.some(other => other?.key === index) ? { entry } : null
}

// How far the field of that type is from its vanilla index in this packet; null when the packet does not say.
function distance (entries, index, type) {
  const typed = entries.filter(entry => entry?.type === type && entry.key >= index)
  return typed.length === 1 ? typed[0].key - index : null
}

// fixes: vanilla index -> the entry that belongs there (undefined: only what is there now goes).
function apply (entries, fixes) {
  if (!fixes.size) return entries
  const kept = entries.filter(entry => !fixes.has(entry?.key))
  for (const [index, entry] of fixes) if (entry) kept.push({ ...entry, key: index })
  return kept
}

// layout(kind): the vanilla field names of an entity type id, or of 'player',
// in index order; null for a modded entity or while the data is not loaded.
module.exports = function entityMetadata (client, layout) {
  const tracked = new Map() // entity id -> [[vanilla index, type, 'anchor' or 'follower'], ...]
  const known = new Map() // kind -> the same list
  let self = null
  let mobShift = null // null: no villager data seen yet; NaN: two sightings disagreed

  function anchorsOf (kind) {
    if (known.has(kind)) return known.get(kind)
    const names = layout(kind)
    if (!Array.isArray(names)) return null // asked again next time
    const at = (table, how) => Object.entries(table).map(([name, type]) => [names.indexOf(name), type, how]).filter(([index]) => index >= 0)
    const anchors = [...at(ANCHORS, 'anchor'), ...at(FOLLOWERS, 'follower')]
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
    const fixes = new Map()
    for (const [index, type, how] of anchors || []) { // anchors first: a follower uses what they have just learnt
      if (how === 'anchor' && type === ANCHORS.villager_data) {
        const seen = distance(packet.metadata, index, type)
        if (seen !== null) mobShift = mobShift === null || mobShift === seen ? seen : NaN
      }
      const fix = how === 'anchor' ? moved(packet.metadata, index, type) : mobShift > 0 && shifted(packet.metadata, index, type, mobShift)
      if (fix) fixes.set(index, fix.entry)
    }
    packet.metadata = apply(packet.metadata, fixes)
  })
  return tracked
}
