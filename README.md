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

1. Have Node 22+ (mineflayer needs it; the shim alone runs on Node 18+) and a Mindcraft checkout with its dependencies installed.
2. Export a registry pack for the modpack once (see `modcompat/README.md`) and copy it to `packs/<modpack>.json`.
3. If your model gateway only serves streaming `/v1/responses`, start the shim:
   `launch\run_shim.ps1 -Upstream https://gateway.example/v1 -KeyFile C:\path\key.txt`
4. Make a profile: `node launch\make_profile.js <mindcraft dir> sol.json Sol <model> http://127.0.0.1:8790/v1`
5. Open the world to LAN and start the bot:
   `launch\run_mindcraft.ps1 -Mindcraft <dir> -Profile sol.json -Port <LAN port> -Pack packs\<modpack>.json -Mods <instance>\mods -Insecure 1`

For a vanilla world pass `-Modded 0`; the skills still work. More Mindcraft
settings (`max_messages`, `num_examples`, `language`, ...) go into a JSON file
given as `-SettingsFile`. Relative paths are
resolved from the directory you call the launcher from, and a path that does
not exist stops the launch.

## The preload

```
NODE_OPTIONS=--require="<absolute path>/modcompat/preload.cjs"
ARENA_MODCOMPAT=fml3                 # modded Forge server; leave unset for vanilla
ARENA_REGISTRY_FILE=<pack>.json      # real blocks, items, recipes of the modpack
ARENA_MODS_DIR=<instance>/mods       # optional
ARENA_SKILLS=0                       # optional: do not add bot.arena
ARENA_ITEM_CATEGORIES=<file>.json    # optional: { "modid:item": "category" } corrections for sorting
```

Nothing in mineflayer or in the application is edited, and child Node
processes inherit the preload. On Windows write the path with forward slashes
(`C:/Users/me/arena-minecraft/modcompat/preload.cjs`): the quotes keep a path
with spaces together, and inside them Node reads a backslash as an escape
character.

## Skills

`bot.arena` appears on every bot created by `mineflayer.createBot`:

- `await bot.arena.sortChests({ radius: 12 })` looks into every chest and barrel
  nearby, gives each category a home container (the one that already holds
  most of it) and carries misplaced stacks there. The bot's own inventory is
  never deposited. Categories: `blocks`, `materials`, `ingredients`, `food`,
  `gear`. With fewer containers than categories the largest categories keep a
  container each and the rest move in together: with `ingredients` when it is
  among them (it then always keeps a container), otherwise with the smallest
  category that kept one.
  Returns `{ ok, moved, left, stranded, unopened, truncated, containers, summary }`:
  `left` is the number of stacks still out of place (a full container),
  `stranded` the number of items the bot took and could not put anywhere
  (they stay in its inventory), `unopened` the number of containers that could
  not be opened, `truncated` is true when there were more than 128 containers
  and only the nearest 128 were sorted. `ok` is true only when all four are
  clear and the work was not interrupted.
  Items are moved by type and count. A stack is therefore left where it is
  while the bot carries an item of the same type with other data (another
  enchantment or name): a deposit could not tell the two apart.
- `bot.arena.categoryOf('modid:item')` returns the category of an item
  (`'stone'` and `'minecraft:stone'` both work).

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
chat completions. It applies `stop` sequences itself, passes `temperature`
and `top_p` on (and repeats the call without one that the model refuses),
translates `response_format` and `reasoning_effort`, reports a refusal in
`message.refusal`, and reads the API key from a file without logging it.
A request body over the limit (`SHIM_MAX_BODY`, 32 MiB by default) is refused
with 413.

It does not translate tool (function) calling: a chat request with `tools` is
refused with 400 instead of being answered as if it had none. It does not
serve `/v1/embeddings`. Because it spends your key, it answers only requests
addressed to `127.0.0.1`, `localhost` or `[::1]` whose body is
`application/json`, which a web page in your browser cannot send to it.

Such gateways refuse requests when their queue is full. A refusal (429, or
"concurrency limit" reported inside the stream) comes back at once and is
retried up to eight times with short pauses; HTTP 500, 502, 503 and 504 are
retried three times; any other status goes back to the caller at once.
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
- The bot started with `launch/run_shim.ps1` and `launch/run_mindcraft.ps1` exactly
  as they are here.
- Picking up dropped items and the "asleep" state, wrong before `entity-metadata.js`:
  `getDroppedItem()` threw on every item collected and `bot.isSleeping` was true from
  login on; with it both are right.
- Earlier the same day, driven by hand: collecting modded logs, crafting from
  modded planks, placing blocks, mining with the right tool.

Mindcraft v0.2.0 (`a678dd2`), no game, 2026-12-17:

- `launch/make_profile.js` as it is here: Mindcraft's own `Prompter` loads the
  profile it writes. Both notes land before their markers in the default
  prompts, `hunting` and `torch_placing` are off and every other mode is as in
  the defaults. While the examples load, 33 embedding requests arrive at the
  profile's own base url and fail there, and Mindcraft falls back to word
  overlap.

## Not verified / known gaps

- Forge 1.20.2+, NeoForge, Fabric, other modpacks, modpacks without KubeJS.
- minecraft-agent-harness through the preload; furnaces; combat.
- Modded storage with its own window type (only chests and barrels, vanilla or tagged `forge:chests` / `forge:barrels`).
- The command tree (`declare_commands`) is dropped.
- Entity metadata. Mods add fields to the entity classes, which moves the vanilla
  fields behind them (in the modpack above: by five or six places). The layer puts
  back four that libraries and Mindcraft read by a fixed index: the stack of a
  dropped item, the sleeping position, the data of a villager (its profession) and
  "is a baby". The last one is found by the distance that the villager data moved,
  so it is corrected only in the metadata that arrives after the bot has seen a
  villager or a zombie villager in that session. A baby whose metadata came before
  that reads as an adult, as it did, until the server sends that field again. The
  distance is taken for every kind of mob: if a mod adds a field to one mob class
  only, "is a baby" of that class is somewhere else and what is read for it is wrong.
  Anything else read by a fixed index is wrong on such a server. Covered by tests
  with the indexes measured on the modpack above (22 and 24 for vanilla's 16 and
  18); not run against the live server since it was written.
- `sortChests` called by a language model from Mindcraft (the skill itself was run directly).
- A server that numbers vanilla blocks, items or entities differently from vanilla:
  the registry pack renumbers them and that is covered by tests, but the
  modpack above keeps vanilla ids, so it was never seen live.
- Tool tiers that a mod defines itself (its own `needs_*_tool` tag): such blocks
  are treated as needing no particular tier.
- Two bots on different modded servers in one process: the registry pack and
  the names from the handshake are applied to the libraries' shared data, so a
  process serves one modded server (Mindcraft starts a process per agent).
- A bot in a game started from a profile that `launch/make_profile.js` wrote as
  it is here: the live profile was written by an earlier copy of it.

## Tests

```
npm ci
npm test        # ten test files, no Minecraft server needed
npm run lint    # ESLint with the neostandard rules (JavaScript Standard Style)
```

To test against the packages of an installed application instead, point `NM`
at its `node_modules` (with a trailing slash): `NM=<path>/node_modules/ node test/run.js`.
CI runs lint and tests on Linux and Windows with Node 22 and 24 (mineflayer
needs Node 22+), and the shim test alone on Node 18 and 20.

## Licence

MIT. `modcompat/vendor/` holds third-party BSD-3-Clause code, see `modcompat/vendor/NOTICE.md`.
