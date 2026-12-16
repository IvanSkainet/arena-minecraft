# arena-minecraft

Optional Minecraft module for [Arena Agent](https://github.com/IvanSkainet/arena-agent).
It is not part of the bridge and the bridge does not need it: install it only
if you want bots in Minecraft.

What is here:

| Directory | What it is | Tied to |
| --- | --- | --- |
| `modcompat/` | Node preload that lets an **unmodified** mineflayer application (Mindcraft, minecraft-agent-harness, a plain script) join and play on a modded server | Forge 1.18 – 1.20.1 (FML3); Immersive Portals 3.3.7; the exporter needs KubeJS |
| `skills/` | Bot skills offered as `bot.arena` on every mineflayer bot: item categories, chest sorting | nothing: vanilla or modded, any application |
| `tools/responses_shim.js` | Local OpenAI-compatibility shim for gateways that only serve the streaming Responses API | nothing Minecraft-specific |
| `tools/chat_probe.js`, `tools/sort_probe.js` | Small bots for checks: send server commands, run the sorter once | mineflayer |
| `launch/` | PowerShell launchers and a Mindcraft profile generator | Windows, Mindcraft |
| `test/` | Tests, no server needed | a `node_modules` with mineflayer |

## Quick start (Windows, Mindcraft, modded Forge 1.20.1 world)

1. Have Node 18+ and a Mindcraft checkout with its dependencies installed.
2. Export a registry pack for the modpack once (see `modcompat/README.md`) and put it in `packs/`.
3. If your model gateway only serves streaming `/v1/responses`, start the shim:
   `launch\run_shim.ps1 -Upstream https://gateway.example/v1 -KeyFile C:\path\key.txt`
4. Make a profile: `node launch\make_profile.js <mindcraft dir> sol.json Sol <model> http://127.0.0.1:8790/v1`
5. Open the world to LAN and start the bot:
   `launch\run_mindcraft.ps1 -Mindcraft <dir> -Profile sol.json -Port <LAN port> -Pack packs\<modpack>.json -Mods <instance>\mods -Insecure 1`

For a vanilla world pass `-Modded 0`; the skills still work.

## The preload

```
NODE_OPTIONS=--require=<absolute path>/modcompat/preload.cjs
ARENA_MODCOMPAT=fml3                 # modded Forge server; leave unset for vanilla
ARENA_REGISTRY_FILE=<pack>.json      # real blocks, items, recipes of the modpack
ARENA_MODS_DIR=<instance>/mods       # optional
ARENA_SKILLS=0                       # optional: do not add bot.arena
ARENA_ITEM_CATEGORIES=<file>.json    # optional: { "modid:item": "category" } corrections for sorting
```

Nothing in mineflayer or in the application is edited, and child Node
processes inherit the preload.

## Skills

`bot.arena` appears on every bot created by `mineflayer.createBot`:

- `await bot.arena.sortChests({ radius: 12 })` looks into every chest and barrel
  nearby, gives each category a home container (the one that already holds
  most of it) and carries misplaced stacks there. Returns
  `{ ok, moved, left, containers, summary }`. The bot's own inventory is never
  deposited. Categories: `blocks`, `materials`, `ingredients`, `food`, `gear`;
  with fewer containers than categories the small ones share with `ingredients`.
- `bot.arena.categoryOf('modid:item')` returns the category of an item.

With a registry pack the categories come from item tags, tool kinds, armor
slots and block shapes; without one they come from the static tables and from
names. A language model reaches the skills through code it writes
(Mindcraft: `!newAction`, needs `allow_insecure_coding`, `-Insecure 1` in the
launcher). That setting lets the model run JavaScript it wrote itself on your
machine, inside Mindcraft's SES compartment; switch it on only if you accept
that.

## The shim

`tools/responses_shim.js` listens on `127.0.0.1:8790` and serves
`POST /v1/chat/completions`, `POST /v1/responses` and `GET /v1/models`, each
answered from one **streaming** Responses call upstream. It exists because
some gateways disable `/v1/chat/completions` and fail non-streaming
`/v1/responses`, while most tools (Mindcraft with a custom URL) only speak
chat completions. It applies `stop` sequences itself and reads the API key
from a file without logging it.

Such gateways refuse requests when their queue is full. A refusal (429, or
"concurrency limit" reported inside the stream) comes back at once and is
retried up to eight times with short pauses; a 5xx is retried three times.
Each answered request leaves one line in the log:

```
chat 9120 ms wait=6400 gen=2100 lost=620 retries=1 in=10387 cached=4096 out=116 reasoning=61 status=completed
```

`wait` is the time until the gateway began to answer (its queue and the
model's time to first token), `gen` the time the answer took to arrive,
`lost` the time spent on refused attempts.

## Verified live

Abyssal Ascent 0.3.0.1 (Forge 47.4.10, Minecraft 1.20.1, 234 mods, Sinytra
Connector, Immersive Portals 3.3.7), LAN world, 2026-12-16:

- Mindcraft, unmodified, driven by a model through the shim: on a player's
  request in chat it mined modded stone and crafted a stone pickaxe, axe,
  shovel and sword without help.
- `sortChests` on three chests and two barrels with 31 stacks of vanilla and
  modded items: 334 items moved, nothing misplaced, 19 seconds.
- Earlier the same day, driven by hand: collecting modded logs, crafting from
  modded planks, placing blocks, mining with the right tool.

## Not verified / known gaps

- Forge 1.20.2+, NeoForge, Fabric, other modpacks, modpacks without KubeJS.
- minecraft-agent-harness through the preload; furnaces; combat.
- Modded storage with its own window type (only chests and barrels, vanilla or tagged `forge:chests` / `forge:barrels`).
- The command tree (`declare_commands`) is dropped; picking up dropped items is unreliable.
- `sortChests` called by a language model from Mindcraft (the skill itself was run directly).

## Tests

```
npm ci
npm test        # five test files, no Minecraft server needed
npm run lint    # JavaScript Standard Style
```

To test against the packages of an installed application instead, point `NM`
at its `node_modules` (with a trailing slash): `NM=<path>/node_modules/ node test/run.js`.
CI runs lint and tests on Linux and Windows with Node 22 and 24 (mineflayer
needs Node 22+), and the shim test alone on Node 18 and 20.

## Licence

MIT. `modcompat/vendor/` holds third-party BSD-3-Clause code, see `modcompat/vendor/NOTICE.md`.
