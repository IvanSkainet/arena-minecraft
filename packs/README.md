Registry packs live here, one `<modpack>.json` per modpack.

The dump script (`modcompat/dump/arena_registry_dump.js`) runs inside the game
and writes `<instance>/kubejs/arena_registry.json`; copy that file here under
the modpack's name and pass it to the launcher with `-Pack` (or set
`ARENA_REGISTRY_FILE`). The steps are in `modcompat/README.md`.

A pack is several megabytes and belongs to one exact set of mods, so packs
are not committed.
