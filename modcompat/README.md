# Minecraft mod compatibility layer (`modcompat`)

Lets an unmodified mineflayer application (Mindcraft, minecraft-agent-harness,
a plain script) join and play in a modded Minecraft world. How it came to be,
with the live findings, is in issue IvanSkainet/arena-agent#871 (the code was
first proposed there as pull request #873 and then moved to this repository).

It is a Node preload: nothing in mineflayer, minecraft-protocol or the
application is edited, and child processes inherit it.

```
ARENA_MODCOMPAT=fml3
NODE_OPTIONS=--require="<absolute path>/modcompat/preload.cjs"   # forward slashes on Windows too
ARENA_MODS_DIR=<the instance's mods folder>            # optional, improves the mod list sent in the handshake
ARENA_REGISTRY_FILE=<path>/arena_registry.json         # optional, see "Registry pack"
ARENA_MODCOMPAT_LOG=1                                  # optional diagnostics
```

Without `ARENA_MODCOMPAT` the mod-compatibility hooks are off; the `bot.arena`
skills are still attached unless `ARENA_SKILLS=0`.

## What each part does

| File | Purpose |
| --- | --- |
| `preload.cjs` | Hooks `require('minecraft-protocol').createClient` and `require('minecraft-data')`; installs everything below. |
| `entity-metadata.js` | Puts four entity fields that mods push to later indexes back where libraries and Mindcraft look: the stack of a dropped item or an item frame, the sleeping position of a living entity, the data of a villager and, once a villager or a zombie villager has been seen, "is a baby". |
| `held-items.js` | Keeps the list of items the bot holds from inventory packets, for the recipe choice of the registry pack. |
| `firewall.js` | Guards `client.emit` so an exception in one packet listener is logged and cannot kill the process. |
| `vendor/forgeHandshake3.js` | Forge FML3 login handshake (1.18 – 1.20.1), including Forge + Sinytra Connector hybrids. Third-party, see `vendor/NOTICE.md`. |
| `vendor/tolerantPlayParser.js` | Drops a play packet the vanilla protocol cannot read instead of losing the connection; fails loudly for session-critical packets. Third-party. |
| `immptl-compat.js` | Immersive Portals 3.3.7 wire changes: dimension id appended to movement packets, `imm_ptl:rd` redirected packets, `imm_ptl:dim_sync`. Inactive when the server does not announce the mod. |
| `registry-pack.js` | Applies a registry pack to minecraft-data in place: block state ranges (vanilla ones too, mods shift them), properties, collision shapes, hardness, tools and tags; item stack sizes, durability, tool tiers, armor slots, food and tags; entity sizes; all recipes. |
| `registry-fallback.js` | Whatever is still unknown resolves to a placeholder (`modded_block`, `modded_biome_<id>`) instead of throwing. Item and entity names come from the FML3 handshake. Name tables also answer `minecraft:stone` for `stone`. |
| `dump/arena_registry_dump.js` | KubeJS 6 server script that writes the registry pack from inside the game. |
| `../tools/chat_probe.js` | Joins through the layer and sends chat lines or server commands. |

## Registry pack

A 1.20.1 server sends block **names** in the FML3 handshake but not how many
states each block has, and no shapes, hardness or tools. Recipes arrive in a
packet that stops being parseable as soon as one mod adds its own recipe
serializer. So that data is exported once per modpack from inside the game:

1. Copy `dump/arena_registry_dump.js` to `<instance>/kubejs/server_scripts/`.
2. Load the world, or run `/kubejs reload server_scripts` in a running one.
3. Take `<instance>/kubejs/arena_registry.json` (copy it to `packs/<modpack>.json`) and point `ARENA_REGISTRY_FILE` at it.
4. Remove the script (it is read-only for the world, but rewrites the file on every reload).

The pack belongs to one exact mod set: regenerate it when mods are added,
removed or updated. A pack for another Minecraft version is refused.

Numeric ids follow the server. Block state ids always do (mods add properties
to vanilla blocks, which shifts everything registered after them). If the
server also numbers vanilla blocks, items or entities differently from the
static tables, they are renumbered, and so is everything that names an item by
id: drops, harvest tools, tool speeds, foods and the static recipes. Forge
keeps vanilla ids, so on the modpack below nothing moved; this path is covered
by `test/test_registry_renumber.js` only.

Harvest tiers come from the block tags (`minecraft:needs_stone_tool`,
`needs_iron_tool`, `needs_diamond_tool` and the `forge:` forms, including
`forge:needs_netherite_tool`). A tier that a mod defines with its own tag is
not known and counts as "any tier".

Without a pack the bot still joins, moves, chats and sees entities and items
by name, but every modded block is a solid `modded_block` and there are no
modded recipes. Packs without KubeJS need another exporter (not written yet).

Recipe ingredients are often tags with dozens of items (84 kinds of planks in
the test pack). `data.recipes[id]` is therefore computed on read: combinations
of the acceptable items the bot currently holds first, then one variant per
alternative for planning. Non-crafting recipes are in `data.recipesByType`.

## Verified

Abyssal Ascent 0.3.0.1 (Forge 47.4.10, Minecraft 1.20.1, 234 mods, Sinytra
Connector, Immersive Portals 3.3.7), LAN world, 2026-12-16, Mindcraft with no
source changes: joined, stayed connected in a modded dimension, named the
modded blocks around it, collected `undergarden:wigglewood_log`, crafted
modded planks, a crafting table, sticks and a wooden pickaxe, placed the
table, mined `undergarden:depthrock`; chests and barrels open and items move
(`skills/sort-chests.js`, 5 containers, 334 items).

Pack contents for that modpack: 5439 blocks (4436 modded, 133 809 modded
states), 10 006 items, 1138 entity types, 8076 recipes of 15 types. 901
vanilla blocks have state ids different from vanilla 1.20.1 because six
vanilla blocks gained properties from mods.

## Not verified / known gaps

- minecraft-agent-harness through the layer; furnaces, combat, sessions longer than a quarter of an hour.
- Forge 1.20.2+ (a different handshake), NeoForge, Fabric, other modpacks.
- `declare_commands` is still dropped (no command tree for tab completion).
- Entity metadata: only the stack of a dropped item or of an item frame, the sleeping position, the data of a villager and "is a baby" are put back on their vanilla index, the last one only after a villager or a zombie villager has been seen (see the repository README).
- Block entities and modded GUIs are not interpreted.
- One modded server per process: the pack and the handshake names patch data that all bots of a process share.
- Immersive Portals: until the dimension table has arrived (or when it does not name the current dimension), redirected packets of every dimension are delivered as if they were for the bot's own.

## Tests

See the repository README: `NM=<...>/node_modules/ node test/run.js`.
