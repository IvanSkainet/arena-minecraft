'use strict'
// The list of items the bot holds, kept from inventory packets.
// Run: node test_held_items.js
const assert = require('node:assert')
const { EventEmitter } = require('node:events')
const trackHeldItems = require('../modcompat/held-items')

const stack = (itemId, itemCount = 1) => ({ present: true, itemId, itemCount })
const empty = { present: false }
const client = new EventEmitter()
const held = trackHeldItems(client)
const ids = () => [...held()].sort((a, b) => a - b)

assert.deepStrictEqual(ids(), [])
// the whole inventory (window 0): 46 slots, stone in the first hotbar slot, a helmet on
const items = new Array(46).fill(empty)
items[36] = stack(1, 64)
items[5] = stack(800)
items[9] = stack(22, 3)
client.emit('window_items', { windowId: 0, items })
assert.deepStrictEqual(ids(), [1, 22, 800])
// another window's contents are not the bot's
client.emit('window_items', { windowId: 3, items: [stack(999)] })
client.emit('set_slot', { windowId: 3, slot: 0, item: stack(998) })
assert.deepStrictEqual(ids(), [1, 22, 800])

// window -2 numbers the same inventory differently: hotbar 0-8, armour 36-39, offhand 40
client.emit('set_slot', { windowId: -2, slot: 0, item: stack(2, 5) })
assert.deepStrictEqual(ids(), [2, 22, 800], 'the first hotbar slot now holds dirt, the stone is gone')
client.emit('set_slot', { windowId: -2, slot: 39, item: empty })
assert.deepStrictEqual(ids(), [2, 22], 'the helmet was taken off')
client.emit('set_slot', { windowId: -2, slot: 40, item: stack(50) })
client.emit('set_slot', { windowId: 0, slot: 45, item: empty })
assert.deepStrictEqual(ids(), [2, 22], 'the offhand is slot 40 there and 45 here')
client.emit('set_slot', { windowId: -2, slot: 9, item: empty })
assert.deepStrictEqual(ids(), [2], 'the main inventory has the same numbers in both')
for (const [inventory, windowSlot] of [[36, 8], [37, 7], [38, 6]]) {
  client.emit('set_slot', { windowId: -2, slot: inventory, item: stack(700 + inventory) })
  client.emit('set_slot', { windowId: 0, slot: windowSlot, item: empty })
}
assert.deepStrictEqual(ids(), [2], 'boots, leggings and chestplate')

// an empty or zero-count stack is nothing; a fresh window_items replaces everything
client.emit('set_slot', { windowId: 0, slot: 10, item: stack(3) })
client.emit('set_slot', { windowId: 0, slot: 11, item: stack(6) })
client.emit('set_slot', { windowId: 0, slot: 12, item: stack(7) })
assert.deepStrictEqual(ids(), [2, 3, 6, 7])
client.emit('set_slot', { windowId: 0, slot: 10, item: { present: true, itemId: 3, itemCount: 0 } })
client.emit('set_slot', { windowId: 0, slot: 11, item: null })
client.emit('set_slot', { windowId: 0, slot: 12, item: empty })
assert.deepStrictEqual(ids(), [2], 'each of the three ways to say "nothing" clears the slot')
client.emit('window_items', { windowId: 0, items: [empty, stack(4)] })
assert.deepStrictEqual(ids(), [4])
// damaged packets are ignored
client.emit('window_items', undefined)
client.emit('window_items', { windowId: 0 })
client.emit('set_slot', undefined)
assert.deepStrictEqual(ids(), [4])
console.log('RESULT PASS')
