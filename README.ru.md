# arena-minecraft

Необязательный модуль Minecraft для [Arena Agent](https://github.com/IvanSkainet/arena-agent).
Мосту он не нужен и в мост не встроен: ставится отдельно, по желанию.

| Каталог | Что это | К чему привязано |
| --- | --- | --- |
| `modcompat/` | Прослойка для Node: бот на mineflayer (Mindcraft, harness, свой скрипт) без правок кода заходит и играет на модовом сервере | Forge 1.18–1.20.1; Immersive Portals 3.3.7; выгрузке нужен KubeJS |
| `skills/` | Навыки бота `bot.arena`: категории предметов, сортировка сундуков | ни к чему: ванилла и моды, любое приложение |
| `tools/responses_shim.js` | Локальный переходник для шлюзов, которые отдают только потоковый Responses API | к Minecraft не привязан |
| `tools/chat_probe.js`, `tools/sort_probe.js` | Боты-пробы: отправить команды серверу, один раз запустить сортировку | mineflayer |
| `launch/` | Скрипты запуска и генератор профиля Mindcraft | Windows, Mindcraft |
| `test/` | Тесты без сервера | `node_modules` с mineflayer |

## Быстрый запуск

1. Нужны Node 18+ и Mindcraft с установленными зависимостями.
2. Один раз выгрузить данные сборки (см. `modcompat/README.md`) и положить файл в `packs/`.
3. Если шлюз модели отдаёт только потоковый `/v1/responses`, запустить переходник:
   `launch\run_shim.ps1 -Upstream https://шлюз/v1 -KeyFile C:\путь\key.txt`
4. Сделать профиль: `node launch\make_profile.js <папка mindcraft> sol.json Sol <модель> http://127.0.0.1:8790/v1`
5. Открыть мир в LAN и запустить бота:
   `launch\run_mindcraft.ps1 -Mindcraft <папка> -Profile sol.json -Port <порт LAN> -Pack packs\<сборка>.json -Mods <сборка>\mods -Insecure 1`

Для ванильного мира: `-Modded 0`, навыки работают и там.

## Сортировка сундуков

`await bot.arena.sortChests({ radius: 12 })` осматривает сундуки и бочки рядом,
назначает каждой категории свой контейнер и переносит туда лишнее. Категории:
`blocks` (блоки), `materials` (материалы), `ingredients` (ингредиенты), `food`
(еда), `gear` (снаряжение). Если контейнеров меньше, чем категорий, мелкие
категории делят контейнер с ингредиентами. Вещи самого бота не трогаются.
Исправить категорию предмета можно файлом `ARENA_ITEM_CATEGORIES`
(`{ "modid:item": "category" }`).

Модель вызывает навык через код, который пишет сама (в Mindcraft это
`!newAction`, нужен `-Insecure 1`). Эта настройка разрешает модели выполнять
собственный JavaScript на вашем компьютере, в песочнице Mindcraft: включайте,
только если это вас устраивает.

## Тесты

`npm ci`, затем `npm test` и `npm run lint`. Сервер Minecraft не нужен.

Подробности, проверенное и непроверенное: [README.md](README.md).
