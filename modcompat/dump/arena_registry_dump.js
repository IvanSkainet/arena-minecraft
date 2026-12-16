// KubeJS server script (Forge/Fabric 1.20.1, KubeJS 6): writes the data a protocol
// bot cannot learn from the wire to kubejs/arena_registry.json:
// block state ranges, properties, collision shapes, hardness and tool tags;
// item stack sizes, tool tiers, armor slots and tags; entity sizes and categories; recipes.
// Runs once per script load (world load, /reload). Read-only for the world.
//
// Rhino (the KubeJS script engine) pitfalls this script works around:
//   - Block, Item and similar names are KubeJS bindings: `const Block = ...` fails
//     with "redeclaration of var"; everything here is named arDump... and lives
//     inside one function, so nothing is added to the scope scripts share.
//   - a `function f () {}` declared inside try {} is not hoisted; the functions
//     are declared directly in the wrapping function and the try is in arDumpMain.
//   - overloaded Java methods (state.is(TagKey)) fail as "ambiguous"; tags are read
//     from block.builtInRegistryHolder().tags() instead.
//   - methods of private JDK classes cannot be called (List.copyOf(), Stream.toList()
//     results throw IllegalAccessException): use toArray() or copy into a java.util.ArrayList.
//   - Java lists and arrays are walked by index or iterator, not with for...of.
//   - KubeJS replaces Ingredient.getItems() with getItemIds() and Recipe.getType()
//     with a string; recipe types are taken from the registry we iterate.
//   - JsonIO.write() does not create directories: write to kubejs/, not kubejs/exported/.

(function () {
  function arDumpRound (value) {
    return Math.round(value * 1000) / 1000
  }

  // Calls fn(element, index) for every element of a Java array or a JS array.
  function arDumpEach (array, fn) {
    for (let i = 0; i < array.length; i++) fn(array[i], i)
  }

  // Calls fn(element) for everything a Java Iterable holds.
  function arDumpWalk (iterable, fn) {
    let it = iterable.iterator()
    while (it.hasNext()) fn(it.next())
  }

  // Strings stored once: add(name) answers the index of the name in `names`.
  function arDumpTable () {
    let table = { names: [], index: {} }
    table.add = function (name) {
      if (table.index[name] === undefined) {
        table.index[name] = table.names.length
        table.names.push(name)
      }
      return table.index[name]
    }
    return table
  }

  function arDumpClasses () {
    let world = 'net.minecraft.world.'
    return {
      Block: Java.loadClass(world + 'level.block.Block'),
      Reg: Java.loadClass('net.minecraft.core.registries.BuiltInRegistries'),
      Empty: Java.loadClass(world + 'level.EmptyBlockGetter').INSTANCE,
      ZERO: Java.loadClass('net.minecraft.core.BlockPos').ZERO,
      TieredItem: Java.loadClass(world + 'item.TieredItem'),
      ArmorItem: Java.loadClass(world + 'item.ArmorItem'),
      ShapedRecipe: Java.loadClass(world + 'item.crafting.ShapedRecipe'),
      ArrayList: Java.loadClass('java.util.ArrayList'),
      // a later kind wins: a sword that is also an axe is a sword
      toolKinds: [
        ['pickaxe', Java.loadClass(world + 'item.PickaxeItem')],
        ['axe', Java.loadClass(world + 'item.AxeItem')],
        ['shovel', Java.loadClass(world + 'item.ShovelItem')],
        ['hoe', Java.loadClass(world + 'item.HoeItem')],
        ['sword', Java.loadClass(world + 'item.SwordItem')],
        ['shears', Java.loadClass(world + 'item.ShearsItem')]
      ]
    }
  }

  // ----------------------------------------------------------------- blocks
  // Collision boxes of one block state, as text (the key of the shape table).
  function arDumpShapeKey (c, state, shapes) {
    try {
      let boxes = state.getCollisionShape(c.Empty, c.ZERO).toAabbs()
      let out = []
      for (let i = 0; i < boxes.size(); i++) {
        let b = boxes.get(i)
        out.push([b.minX, b.minY, b.minZ, b.maxX, b.maxY, b.maxZ].map(arDumpRound))
      }
      return JSON.stringify(out)
    } catch (err) {
      // some modded shapes need a real world around them: fall back to "solid or not"
      shapes.errors++
      if (shapes.firstError === '') shapes.firstError = String(err)
      return state.blocksMotion() ? '[[0,0,0,1,1,1]]' : '[]'
    }
  }

  // One shape index when every state has the same shape, else a list with one index per state.
  function arDumpStateShapes (c, states, shapes) {
    let single = -1
    let list = null
    for (let i = 0; i < states.size(); i++) {
      let key = arDumpShapeKey(c, states.get(i), shapes)
      if (shapes.table.index[key] === undefined) shapes.boxes.push(JSON.parse(key))
      let shape = shapes.table.add(key)
      if (i === 0) single = shape
      else if (list === null && shape !== single) {
        list = []
        for (let j = 0; j < i; j++) list.push(single)
      }
      if (list !== null) list.push(shape)
    }
    return list === null ? single : list
  }

  function arDumpProperties (block) {
    let props = []
    arDumpWalk(block.getStateDefinition().getProperties(), function (property) {
      let values = []
      arDumpWalk(property.getPossibleValues(), function (value) {
        values.push(String(property.getName(value)))
      })
      props.push([String(property.getName()), values])
    })
    return props
  }

  let arDumpTiers = {
    'minecraft:needs_stone_tool': 1,
    'forge:needs_stone_tool': 1,
    'minecraft:needs_iron_tool': 2,
    'forge:needs_iron_tool': 2,
    'minecraft:needs_diamond_tool': 3,
    'forge:needs_diamond_tool': 3,
    'forge:needs_netherite_tool': 4
  }
  let arDumpMineable = 'minecraft:mineable/'

  // Tag indexes of a block, plus the tool and the tier that its tags name.
  function arDumpBlockTags (block, tags) {
    let found = { tool: '', tier: 0, tags: [] }
    arDumpEach(block.builtInRegistryHolder().tags().toArray(), function (tag) {
      let name = String(tag.location())
      found.tags.push(tags.add(name))
      if (found.tool === '' && name.startsWith(arDumpMineable)) found.tool = name.substring(arDumpMineable.length)
      found.tier = Math.max(found.tier, arDumpTiers[name] || 0)
    })
    return found
  }

  // A getter that a modded block may answer with an exception.
  function arDumpTry (read, fallback) {
    try {
      return read()
    } catch (err) {
      // expected for some modded classes (they want a world or a player): the fallback is the answer
      return fallback
    }
  }

  function arDumpBlock (c, block, tags, shapes) {
    let states = block.getStateDefinition().getPossibleStates()
    let def = block.defaultBlockState()
    let found = arDumpBlockTags(block, tags)
    return {
      n: String(c.Reg.BLOCK.getKey(block)),
      id: c.Reg.BLOCK.getId(block),
      min: c.Block.getId(states.get(0)),
      cnt: states.size(),
      def: c.Block.getId(def),
      props: arDumpProperties(block),
      hard: arDumpTry(function () { return arDumpRound(def.getDestroySpeed(c.Empty, c.ZERO)) }, -2),
      res: arDumpRound(block.getExplosionResistance()),
      light: def.getLightEmission(),
      filter: arDumpTry(function () { return def.getLightBlock(c.Empty, c.ZERO) }, 15),
      occl: def.canOcclude(),
      air: def.isAir(),
      liquid: def.liquid(),
      repl: def.canBeReplaced(),
      need: def.requiresCorrectToolForDrops(),
      tool: found.tool,
      tier: found.tier,
      tags: found.tags,
      item: c.Reg.ITEM.getId(block.asItem()),
      shape: arDumpStateShapes(c, states, shapes)
    }
  }

  // ------------------------------------------------------------------ items
  function arDumpItemTags (item, tags) {
    let list = item.builtInRegistryHolder().tags().toArray()
    if (!list.length) return null
    let out = []
    arDumpEach(list, function (tag) {
      out.push(tags.add(String(tag.location())))
    })
    return out
  }

  function arDumpItem (c, item, tags) {
    let e = { n: String(c.Reg.ITEM.getKey(item)), id: c.Reg.ITEM.getId(item), stack: item.getMaxStackSize(), dur: item.getMaxDamage() }
    arDumpEach(c.toolKinds, function (kind) {
      if (item instanceof kind[1]) e.tool = kind[0]
    })
    if (item instanceof c.TieredItem) {
      let tier = arDumpTry(function () {
        let t = item.getTier()
        return { level: t.getLevel(), speed: arDumpRound(t.getSpeed()) }
      }, null)
      if (tier) {
        e.tier = tier.level
        e.speed = tier.speed
      }
    }
    if (item.isEdible()) e.food = arDumpTry(function () { return item.getFoodProperties().getNutrition() }, 0)
    if (item instanceof c.ArmorItem) e.armor = arDumpTry(function () { return String(item.getEquipmentSlot().getName()) }, 'unknown')
    let itemTags = arDumpTry(function () { return arDumpItemTags(item, tags) }, null)
    if (itemTags) e.tags = itemTags
    return e
  }

  function arDumpEntity (c, type) {
    return {
      n: String(c.Reg.ENTITY_TYPE.getKey(type)),
      id: c.Reg.ENTITY_TYPE.getId(type),
      w: arDumpRound(type.getWidth()),
      h: arDumpRound(type.getHeight()),
      cat: String(type.getCategory().getName())
    }
  }

  // ---------------------------------------------------------------- recipes
  // Recipes of every type (crafting, smelting, modded machines): the play packet
  // that carries them cannot be parsed once a mod adds its own serializer, so
  // the bot gets them from here. Needs a running server.

  // The item ids one ingredient accepts.
  function arDumpAlternatives (c, ingredient, itemIdByName) {
    let ids = []
    if (typeof ingredient.getItemIds === 'function') { // KubeJS hides Ingredient.getItems() behind its own wrapper
      arDumpWalk(ingredient.getItemIds(), function (name) {
        let id = itemIdByName[String(name)]
        if (id !== undefined) ids.push(id)
      })
    } else {
      arDumpEach(ingredient.getItems(), function (stack) {
        ids.push(c.Reg.ITEM.getId(stack.getItem()))
      })
    }
    return ids
  }

  // The slots of a recipe as indexes into the ingredient table (-1: empty slot),
  // or null when no slot accepts anything.
  function arDumpSlots (c, recipe, itemIdByName, out) {
    let ingredients = recipe.getIngredients()
    let slots = []
    let any = false
    for (let k = 0; k < ingredients.size(); k++) {
      let ids = arDumpAlternatives(c, ingredients.get(k), itemIdByName)
      if (!ids.length) {
        slots.push(-1)
        continue
      }
      any = true
      let key = ids.join(',')
      if (out.ingredientTable.index[key] === undefined) out.ingredients.push(ids)
      slots.push(out.ingredientTable.add(key))
    }
    return any ? slots : null
  }

  function arDumpRecipe (c, recipe, type, access, itemIdByName, out) {
    let result = recipe.getResultItem(access)
    if (result == null || result.isEmpty()) return
    let slots = arDumpSlots(c, recipe, itemIdByName, out)
    if (slots === null) return
    out.types[type] = (out.types[type] || 0) + 1
    let e = { id: String(recipe.getId()), t: type, in: slots, out: c.Reg.ITEM.getId(result.getItem()), n: result.getCount() }
    if (recipe instanceof c.ShapedRecipe) {
      e.w = recipe.getWidth()
      e.h = recipe.getHeight()
    }
    out.recipes.push(e)
  }

  // Every recipe of the server with the name of its type, in two parallel lists.
  function arDumpAllRecipes (c, server) {
    let manager = server.getRecipeManager()
    let all = new c.ArrayList()
    let typeOf = []
    arDumpWalk(c.Reg.RECIPE_TYPE, function (recipeType) {
      let found = manager.getAllRecipesFor(recipeType)
      if (found == null) return
      let before = all.size()
      all.addAll(found)
      let name = String(c.Reg.RECIPE_TYPE.getKey(recipeType))
      for (let i = before; i < all.size(); i++) typeOf.push(name)
    })
    return { all: all, typeOf: typeOf }
  }

  function arDumpRecipes (c, items) {
    // an ingredient is a list of acceptable item ids; recipes point into `ingredients`
    let out = { recipes: [], errors: 0, types: {}, ingredients: [], ingredientTable: arDumpTable() }
    let server = Utils.server
    if (!server) return out
    let itemIdByName = {}
    arDumpEach(items, function (item) {
      itemIdByName[item.n] = item.id
    })
    let access = server.registryAccess()
    let found = arDumpAllRecipes(c, server)
    for (let i = 0; i < found.all.size(); i++) {
      try {
        arDumpRecipe(c, found.all.get(i), found.typeOf[i], access, itemIdByName, out)
      } catch (err) {
        if (out.errors++ < 3) console.error('[arena-dump] recipe ' + i + ': ' + err)
      }
    }
    return out
  }

  // -------------------------------------------------------------------- run
  function arDumpRun () {
    let started = Date.now()
    let c = arDumpClasses()
    let blockTags = arDumpTable()
    let itemTags = arDumpTable()
    let shapes = { table: arDumpTable(), boxes: [], errors: 0, firstError: '' }
    let blocks = []
    arDumpWalk(c.Reg.BLOCK, function (block) {
      blocks.push(arDumpBlock(c, block, blockTags, shapes))
    })
    let items = []
    arDumpWalk(c.Reg.ITEM, function (item) {
      items.push(arDumpItem(c, item, itemTags))
    })
    let entities = []
    arDumpWalk(c.Reg.ENTITY_TYPE, function (type) {
      entities.push(arDumpEntity(c, type))
    })
    let recipes = { recipes: [], errors: 0, types: {}, ingredients: [] }
    try {
      recipes = arDumpRecipes(c, items)
    } catch (err) {
      console.error('[arena-dump] recipes failed: ' + err)
    }
    let version = String(Java.loadClass('net.minecraft.SharedConstants').getCurrentVersion().getName())
    JsonIO.write('kubejs/arena_registry.json', {
      format: 1,
      minecraftVersion: version,
      generatedAt: new Date().toISOString(),
      blocks: blocks,
      blockTags: blockTags.names,
      shapes: shapes.boxes,
      items: items,
      itemTags: itemTags.names,
      entities: entities,
      ingredients: recipes.ingredients,
      recipes: recipes.recipes
    })
    console.log('[arena-dump] wrote kubejs/arena_registry.json: ' + blocks.length + ' blocks, ' + shapes.boxes.length + ' shapes (' + shapes.errors +
      ' shape errors' + (shapes.firstError === '' ? '' : ', the first: ' + shapes.firstError) + '), ' + items.length + ' items, ' + entities.length + ' entity types, ' + recipes.recipes.length + ' recipes (' + recipes.errors +
      ' errors; ' + JSON.stringify(recipes.types) + '), ' + (Date.now() - started) + ' ms')
  }

  function arDumpMain () {
    try {
      arDumpRun()
    } catch (err) {
      console.error('[arena-dump] failed: ' + err)
    }
  }

  arDumpMain()
})()
