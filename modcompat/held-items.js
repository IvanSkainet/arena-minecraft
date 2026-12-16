'use strict'
// What the bot holds, read off the wire: lets the registry pack offer recipe
// variants made of held items first.
//
// Two packets fill the same inventory with different slot numbers: window 0
// counts from the crafting grid (hotbar 36-44), window -2 is the player's
// inventory itself (hotbar 0-8). Everything is kept in window 0 numbers.
//
// Known limit: while a container is open the server reports the bot's slots
// under that container's window id, at an offset that depends on its size.
// Those updates are not followed, so the list can lag until the inventory is
// sent again. It only orders recipe variants; it is not used to decide what
// the bot has.
const ARMOR = { 36: 8, 37: 7, 38: 6, 39: 5 } // boots, leggings, chestplate, helmet
const OFFHAND = { inventory: 40, window: 45 }

function windowSlot (inventorySlot) {
  if (inventorySlot >= 0 && inventorySlot <= 8) return inventorySlot + 36
  if (inventorySlot === OFFHAND.inventory) return OFFHAND.window
  return ARMOR[inventorySlot] ?? inventorySlot
}

// Returns a function that gives the set of item ids held now.
module.exports = function trackHeldItems (client) {
  const slots = new Map()
  const put = (slot, item) => {
    const holds = item && item.present !== false && item.itemId !== undefined && item.itemCount > 0
    if (holds) slots.set(slot, item.itemId)
    else slots.delete(slot)
  }
  client.on('window_items', (p) => {
    if (p?.windowId !== 0 || !Array.isArray(p.items)) return
    slots.clear()
    p.items.forEach((item, slot) => put(slot, item))
  })
  client.on('set_slot', (p) => {
    if (p?.windowId === 0) put(p.slot, p.item)
    else if (p?.windowId === -2) put(windowSlot(p.slot), p.item)
  })
  return () => new Set(slots.values())
}
