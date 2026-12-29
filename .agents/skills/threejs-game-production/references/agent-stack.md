# PIGUI Agent Three.js Stack — Universal Web

**Статус:** обязательный стек по умолчанию для всех новых универсальных веб-игр, создаваемых через PIGUI-автоматизацию (`threejs-game-production` + `scripts/web-game-pipeline/`).

**Приоритеты:** 1) производительность, 2) память, 3) надёжность, 4) простота, 5) скорость разработки. Удобство кода против производительности → производительность.

**Границы:**

- Это отдельный стек, не Unity WebGL. Unity MCP, URP, GamePush SDK, VContainer, UniTask, MemoryPack здесь не применяются.
- Универсальный веб: без привязки к площадке (Яндекс Игры/GamePush/VK Play и т.п. подключаются отдельным адаптером только по явному запросу).
- Стек `Noobik VS Monsters` не изменяется; его принципы производительности/памяти перенесены сюда, но runtime-технологии — веб-стек.
- Новые зависимости, смена рендерера/фреймворка/системы сохранений — только после явного разрешения. Пакеты из раздела 1 уже согласованы; opt-in пакеты — нет.

---

## 1. Стек (фиксировано)

| Слой           | Технология                                                                                                                                 |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Язык           | TypeScript `5.9.3`, `strict: true`, `noUncheckedIndexedAccess`, `noUnusedLocals/Parameters`, ES2022                                        |
| Сборка         | Vite `8.4.5`, `base: "./"`, production output `dist/`, Node `>=22.12`                                                                      |
| 3D             | Three.js `0.188.0` + `@types/three` `0.188.0`; baseline — `THREE.WebGLRenderer` (WebGL2), WebGPU/TSL — только opt-in                       |
| UI             | DOM + HTML/CSS overlay (лёгкий HUD/меню); React/Vue/Svelte — opt-in только при реальной потребности; UI не перерисовывает кадр каждый tick |
| State          | чистые TypeScript-модули состояния + явный composition root `GameApp`; без глобального mutable-состояния и статиков                        |
| Асинхронность  | `async/await` + `AbortController`/`AbortSignal` на lifetime; отмена загрузок при dispose/смене сцены; без `setInterval` в gameplay         |
| Цикл           | один `requestAnimationFrame` через `GameLoop`; `delta` кэпится (≤50 мс), пауза при `document.hidden`; один Update-путь                     |
| Ввод           | обёртки над Keyboard/Pointer/Touch/Gamepad; pointer lock только по жесту; blur/visibility сбрасывает нажатия                               |
| Аудио          | Web Audio API / HTMLAudio через сервис; разблокировка только после первого жеста; лимит одновременных голосов, пул SFX                     |
| Сохранения     | интерфейс `SaveStore`: localStorage для мелочи, IndexedDB для больших данных; версия схемы + миграции + `reset`; никаких секретов          |
| Ассеты         | GLB/glTF (Draco/meshopt при необходимости), WebP/KTX2 для текстур, OGG/Opus/WAV для аудио; через `public/assets/` или импорт Vite          |
| Тесты          | Vitest `5.1.2` (чистая логика) + Playwright `1.66.1` (browser smoke/скриншоты) + `check-web-build.mjs`                                     |
| Форматирование | Prettier `3.9.8`; ESLint — opt-in/по проекту                                                                                               |
| Платформа      | универсальный браузер: desktop Chromium/Firefox/Safari baseline, mobile touch — адаптив; без SDK площадок по умолчанию                     |

### Точные версии package.json

```json
{
  "dependencies": {
    "three": "0.188.0"
  },
  "devDependencies": {
    "@playwright/test": "1.66.1",
    "@types/three": "0.188.0",
    "prettier": "3.9.8",
    "typescript": "5.9.3",
    "vite": "8.4.5",
    "vitest": "5.1.2"
  }
}
```

---

## 2. Архитектура и правила runtime

### Composition и жизненный цикл

- Один composition root — `GameApp` (создаёт renderer, сцену, камеру, сервисы, HUD, loop); статики для mutable state запрещены.
- Сервисы (input, audio, save, assets, UI) — обычные классы с конструкторной инъекцией; без синглтон-локаторов и скрытых глобалов.
- Каждый сервис имеет `dispose()`/`AbortController`; подписки на события обязательно отписываются; `cancelAnimationFrame`, `ResizeObserver.disconnect()`, `renderer.dispose()`.
- Сцены/экраны переключаются явными методами; при переходе отменять async-загрузки, чистить пулы и освобождать GPU-ресурсы.
- `GameState` и правила игры — чистые функции/классы без Three.js и DOM; их можно тестировать в Vitest в Node.

### Рендер и производительность

- Baseline — WebGL2 (`WebGLRenderer`); проверять `renderer.capabilities.isWebGL2` и давать понятный fallback/ошибку. WebGPU/TSL — только opt-in после замера.
- `renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))` (для тяжёлых сцен — 1.5); `powerPreference: "high-performance"`; antialias по бюджету.
- Цвет: `renderer.outputColorSpace = THREE.SRGBColorSpace`, корректный tone mapping; не смешивать линейные/гамма-цвета вслепую.
- Тени: максимум 1 directional light с тенями и малым shadow map; на mobile/слабом железе тени выключаемы. Realtime GI/тяжёлый post-processing — opt-in.
- Ноль аллокаций в `requestAnimationFrame`: переиспользовать `Vector2/Vector3/Matrix4/Quaternion/Raycaster`, не создавать материалы/геометрии/массивы в кадре, не делать `JSON.stringify`, `Array.sort` и LINQ-аналоги в hot path.
- Геометрии/материалы/текстуры переиспользовать; для повторяющихся объектов — `InstancedMesh`/merge; пулинг для снарядов/частиц/попупов; при освобождении — `dispose()`.
- Не вызывать `renderer.render` несколько раз за кадр без нужды; не читать `renderer.info` каждый кадр в релизе (только dev-оверлей).
- DOM-обновления только при изменении значения (кешировать `lastText`), не в каждом кадре; HUD-элементы кешировать один раз.
- `GameLoop` кэпит `delta` ≤50 мс, чтобы hitch/возврат из фона не телепортировал физику; таймеры и кулдауны — на накопленном времени, не на количестве кадров.
- `document.hidden`/`blur` останавливают loop/ввод/звук; возврат — плавный рестарт с новым `lastMs`.
- Resize — через `ResizeObserver`, обновлять `camera.aspect` и `renderer.setSize(..., false)`; не читать layout каждый кадр.

### Ввод, звук, сохранения, UI

- Ввод — только через слой `InputState`/`InputService`; gameplay не читает DOM-события напрямую. Pointer lock — по жесту, Esc/blur снимает.
- Аудио — после первого пользовательского жеста; короткие SFX пулим/ограничиваем по голосам; громкость через общий сервис; `AudioContext` закрывается при dispose.
- Сохранения — только через `SaveStore`; версия схемы, миграции, идемпотентная загрузка, debounce автосейва; большие данные — IndexedDB, не localStorage; ошибки quota/private mode обрабатываются без падения игры.
- Локализация/строки — словарь ID → текст; HUD обновляется через `textContent`/`setText` только при смене значения; без `innerHTML` с пользовательскими данными.
- UI: DOM/CSS overlay, `pointer-events: none` у HUD; интерактивные кнопки — настоящие `button` с доступным именем; без тяжёлого фреймворка по умолчанию.
- Секреты/токены не попадают в клиентский бандл и репозиторий; `import.meta.env` только для публичных значений.

### Код и репозиторий

- `strict` TypeScript; без `any` в публичных контрактах; неизвестные данные валидировать/типизировать на границе.
- Никаких `eval`, `new Function`, произвольного `innerHTML`; no `console.log` в release-коде (dev-флаг/`import.meta.env.DEV`).
- Детерминированный seeded RNG для gameplay; `Math.random` вне косметики — запрещён.
- `.ts`/`.json` в UTF-8; форматирование Prettier; `*.unity`/`*.prefab` здесь не используются.
- Editor/dev server работает ≠ production build работает: фича считается рабочей после `npm run check` + Playwright smoke на production preview и замера бюджета.

---

## 3. Автоматизация PIGUI (обязательная часть стека)

### 3.1. Bootstrap

```powershell
node scripts/web-game-pipeline/bootstrap-web-game.mjs `
  --target "G:\Web Projects\MyGame" `
  --title "My Game" `
  --git-init
```

Создаёт: `package.json` с pinned-версиями выше, `tsconfig.json` strict, `vite.config.ts`, `index.html`, playable Three.js starter (`src/main.ts`, `src/game/GameApp.ts`, `GameLoop.ts`, `GameState.ts`), Vitest/Playwright тесты, `AGENTS.md`, `.agents/skills/threejs-game-production/`, `Tools/GamePipeline/`, `GameDesign/{style-bible.json,asset-manifest.json,previews/,decisions.md}`. Пакеты не устанавливаются автоматически (кроме явного `--install`); после bootstrap выполнить `npm install` и `npx playwright install chromium`.

### 3.2. Ассеты: free-only + provenance

Тот же общий пайплайн, что и в Unity-автоматизации, с web-путями:

1. `Tools/GamePipeline/asset-broker.mjs` — Poly Haven (модели glTF + include, HDRI, материалы), ambientCG (материалы), Kenney (CC0 ZIP-паки), Sketchfab только token-gated; скачивание в `public/assets/...` через `--dest-root public/assets`; локальный кэш `Library/AssetCache`.
2. Поиск обязателен до генерации: не менее 2 источников и 3 кандидатов/отказов на пробел в `GameDesign/asset-gaps.md` (через `;`). `generate-sprites.mjs` / `generate-sfx.mjs` — только placeholder (`source.placeholder=true`), их нельзя шиппить как финальные UI/SFX; для финала — скачанные CC0/OFL/MIT/ISC/Apache/CC-BY ресурсы, restyle-производные или style-aware инструменты (Aseprite/Sculpta/Blender/Audacity).
3. `GameDesign/asset-manifest.json`: SHA-256, bytes, license, author/attribution (обязательно для не-CC0), source URL или generator tool/version/script, бюджеты, `fit { style, theme, genre }` для каждого финального ассета.
4. `check-assets.mjs` (бюджеты/лицензии/пути/аудио) → `check-production-assets.mjs` (реальные скачанные ресурсы, запрет placeholder-генераторов, доказанный поиск, ≥4 реальных anchor, заполненные `theme`/`genre`/`mood`/`motifs.allowed`, fit и UI-контракт) → `check-ui-contract.mjs` (референсы, скачанный OFL-шрифт и иконки реально используются в коде, роли палитры, layout, `ui-menu.png`/`ui-hud.png`) → `check-visuals.mjs` (PNG-палитра/яркость/magenta/уникальность) → `contact-sheet.mjs` → `license-report.mjs`.
5. Web-подготовка: изображения/текстуры ≤2048 (ETC2-бюджет не нужен, но размер/память важны), WebP/KTX2 или PNG; GLB с разумным polycount и без лишних анимаций; аудио OGG/Opus или WAV по бюджету; никаких гигантских CC0-паков без явного разрешения и записи в `decisions.md`.
6. Арт-контроль обязателен: без «нейрослопа», placeholder-арта и контента вне style-bible. Каждый ассет подбирается по стилю + тематике + жанру одновременно; бесплатные ассеты из другого мира/жанра/настроения отклоняются. Перед UI/audio/визуалом загрузить craft-скиллы `game-ui-ux`, `audio-design`, `game-visuals`, `create-game-assets`; финальный интерфейс не собирать из системного шрифта и самописных заглушек без референсов/UI-ресурсов.
7. Каталог бесплатных источников по всем аспектам (аудио/UI/шрифты/референсы/шейдеры/VFX/3D/2D/PBR/инструменты) — `sources-catalog.md`; озвучка/диалоги исключены; Audacity установлен на ПК; `sounds.spriters-resource.com` — только user-approved/manual. Если под стиль не хватает ассета — `style-continuity.md` (style-lock, `asset-gaps.md`, поиск → restyle → генерация → замена → явное исключение), без молчаливого смешивания стилей.

### 3.3. QA и доказательства

- `npm run check` = `tsc --noEmit` + `vitest run` + `vite build` + `node Tools/GamePipeline/check-web-build.mjs --dist dist`.
- `check-web-build.mjs` проверяет наличие `dist/index.html`, JS/CSS initial bundle в бюджете (по умолчанию 5 MB raw) и общий размер `dist` (25 MB), пустые файлы; бюджеты можно переопределить флагами и зафиксировать в `decisions.md`.
- `npm run test:e2e` (Playwright) поднимает `vite preview`, проверяет рендер WebGL-канваса, отсутствие console/page errors, реальный клик по канвасу меняет счёт, сохраняет `GameDesign/previews/web-start.png` и `web-collected.png`.
- Performance-бюджеты измеряются в production preview в реальном браузере (Chrome Performance/DevTools): frame time, JS heap, draw calls/triangles, bundle size. Editor/dev numbers не являются доказательством.
- Скриншоты и contact sheet обязательны для визуальных изменений; unit-тесты без браузерного/билд-доказательства не закрывают фичу.
- **Граница проверки шаблона:** PIGUI self-тесты не устанавливают npm-пакеты; ими проверены scaffold-контракт, TS-семантика/синтаксис чистых модулей, shared asset tools и `check-web-build`. `npm install`, `vite build` и Playwright Chromium-run остаются runtime-unverified до запуска `npm run check` и `npm run test:e2e` в созданном проекте.

### 3.4. Команды

```powershell
# в проекте
npm install
npx playwright install chromium
npm run dev
npm run check
npm run test:e2e
npm run check:final   # check + check:assets + check:production-assets

# ассеты (из корня web-проекта; сначала поиск, генераторы — только placeholder)
node Tools/GamePipeline/asset-broker.mjs search --source kenney --kind packs --query "UI" --project . --limit 5
node Tools/GamePipeline/asset-broker.mjs search --source polyhaven --kind models --query "crate" --project . --limit 5
node Tools/GamePipeline/asset-broker.mjs fetch --source polyhaven --kind model --id <id> --dest public/assets/models/<Name> --dest-root public/assets --manifest GameDesign/asset-manifest.json --project .
node Tools/GamePipeline/generate-sprites.mjs --project . --out public/assets/sprites --manifest GameDesign/asset-manifest.json
node Tools/GamePipeline/check-assets.mjs --project . --manifest GameDesign/asset-manifest.json --style GameDesign/style-bible.json
node Tools/GamePipeline/check-production-assets.mjs --project .
node Tools/GamePipeline/check-ui-contract.mjs --project .
node Tools/GamePipeline/contact-sheet.mjs --dir GameDesign/previews --names web-start.png,web-collected.png --out GameDesign/previews/contact-sheet.png
```

---

## 4. Бюджеты universal web

| Метрика                           | Бюджет                                                            |
| --------------------------------- | ----------------------------------------------------------------- |
| Frame time (desktop)              | ≤ 12–14 мс, цель 60 FPS                                           |
| Frame time (mobile/слабое железо) | ≤ 20–33 мс, адаптивное качество/DPR                               |
| GC-аллокации в rAF/Update         | 0 B в hot path (по возможности; замерять)                         |
| JS heap peak                      | ≤ 256 MB desktop, ≤ 128–192 MB mobile                             |
| Initial JS+CSS bundle             | ≤ 5 MB raw (gzip/brotli меньше; контролировать `check-web-build`) |
| Total `dist` с ассетами           | ≤ 25 MB без явного разрешения                                     |
| Draw calls                        | ≤ 100–150 (instancing/batching)                                   |
| Треугольники в кадре              | ≤ 300–500k                                                        |
| Текстуры                          | ≤ 2048, переиспользование, без лишних копий                       |
| TTI (средний канал)               | ≤ 15–20 с                                                         |

Примечание: это универсальный веб, поэтому конкретные лимиты площадки (например, Яндекс Игр) не действуют, но бюджеты должны быть зафиксированы в `GameDesign/decisions.md` и проверены на production-сборке.

---

## 5. Opt-in

React/Vue/Svelte, физический движок (Rapier/cannon-es), WebGPU/TSL-рендер, post-processing (bloom/SSAO), сервис-воркер/PWA, SDK площадки (Яндекс Игры/GamePush), аналитика, локализация-фреймворк, ESLint. Подключать только при реальной потребности и с явным согласованием.

## 6. Запрещено

- Unity/Unity MCP/URP/GamePush SDK в этом стеке по умолчанию.
- Тяжёлый UI-фреймворк без необходимости; React-портал в three.js-сцену без замера.
- Новые объекты/материалы/массивы в `requestAnimationFrame`; LINQ-подобные цепочки и `string.Format` в hot path.
- Глобальное mutable-состояние и синглтон-локаторы; скрытые глобалы.
- Падение при `AudioContext`/save quota/WebGL context loss; необработанные promise rejections.
- Платные ассеты, Asset Store scraping, токены в бандле/репозитории/логах.
- `eval`/`new Function`/небезопасный `innerHTML`; `console.log` в release.
- Заявлять о готовности по dev-серверу или unit-тестам без production build и Playwright smoke.

## 7. Связь с автоматизацией: что делать агенту

1. Прочитать `AGENTS.md`, этот документ и `references/asset-policy.md`.
2. Создать/утвердить `GameDesign/style-bible.json`; зафиксировать бюджеты.
3. Собрать/сгенерировать ассеты через `Tools/GamePipeline/`; пройти `check-assets`/`check-visuals`/`contact-sheet`/`license-report`.
4. Писать код по правилам выше; чистые тесты в Vitest; браузерный smoke в Playwright.
5. Прогнать `npm run check`, `npm run test:e2e`, проверить скриншоты; обновить `decisions.md` при отклонениях.
6. Не менять стек `Noobik VS Monsters` и не смешивать Unity-пайплайн с web-проектом.
