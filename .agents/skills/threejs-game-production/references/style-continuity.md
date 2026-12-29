# Style Continuity & Missing Asset Rescue

Протокол для обоих стеков (`unity-game-production` и `threejs-game-production`): что делать, если игра уже идёт в выбранной стилистике (например, пиксельной), но подходящего бесплатного ассета в этом стиле не нашлось.

## 1. Style-lock (до поиска ассетов)

В `GameDesign/style-bible.json` уже есть `palette`, `camera`, `budgets`, `licenseAllowlist`. Для новых проектов добавить/зафиксировать (валидатор допускает дополнительные поля):

```json
{
  "styleId": "pixel-dungeon-16",
  "theme": "dark-fantasy crypt crawl around a dying lantern",
  "genre": "top-down roguelike shooter",
  "mood": "tense, moody, hopeful",
  "motifs": { "allowed": ["lantern", "rune", "stone"], "forbidden": ["sci-fi", "modern UI"] },
  "traits": {
    "medium": "pixel-art",
    "grid": { "tile": 16, "sprite": 32, "pixelSnap": true },
    "palette": ["#0e161b", "#243642", "#2a9d8f", "#e9c46a", "#e76f51"],
    "outline": "1px-dark",
    "shading": "2-3-bands",
    "antiAliasing": false,
    "animationFps": 8,
    "proportions": "chibi-3-head",
    "material": "flat-color",
    "ui": { "cornerRadius": 0, "border": 2, "font": "press-start-2p" },
    "vfx": { "shapeLanguage": "chunky", "frames": 6 },
    "audio": { "timbre": "chiptune", "maxSeconds": 0.5 }
  },
  "gapPolicy": {
    "allowedResolutions": ["search", "restyle", "generate", "substitute", "explicit-exception"],
    "requirePreview": true,
    "requireApprovalFor": ["explicit-exception", "new-style"]
  }
}
```

- Хранить 4–8 **approved anchors** в `GameDesign/previews/style-anchors/` — только реальные ассеты/кадры целевого стиля (не legacy-иконки шаблона). Любой новый ассет сравнивается с ними; `check-production-assets.mjs` требует минимум 4 anchors и отклоняет `legacy-template-anchors/`.
- Для 3D-стиля фиксировать дополнительные признаки: low-poly budget, flat/smooth shading, palette/атлас, outline (inverted hull), масштаб тайла, плотность текстур.
- Для 3D/2D-анимаций фиксировать fps, число кадров и цикл.

### 1.1. Критерий соответствия: стиль + тематика + жанр

Каждый ассет (UI, шрифт, иконка, модель, текстура, звук, эффект) обязан одновременно подходить игре по **стилю, тематике и жанру**. Бесплатный или лицензионно чистый ассет из другого мира/жанра/настроения отклоняется.

- До поиска заполнить в `style-bible.json`: `styleId`, `traits`, `theme`, `genre`, `mood`, `motifs.allowed` и `motifs.forbidden`. Пустые значения = production-гейт не пройден.
- Искать по ключевым словам стиля + тематики + жанра (например `dark fantasy lantern arena roguelike pixel UI`), а не только по общему названию ассета.
- Каждого кандидата оценивать по трём критериям; в `asset-gaps.md` писать конкретную причину отказа (не тот стиль / тематика / жанр).
- В `asset-manifest.json` у каждого финального ассета обязательно поле `fit: { "style": "...", "theme": "...", "genre": "..." }` с объяснением соответствия.
- `check-production-assets.mjs` проверяет заполненность `theme`/`genre`/`mood`/`motifs.allowed`, `fit` у каждого ассета, колонку ограничений и доказательства поиска. Исключения — только через `assetPolicy.approvedFitExceptions` после явного одобрения пользователя и записи в `decisions.md`.

### 1.2. UI-контракт (анти-слоп интерфейса)

Интерфейс — такая же часть стиля, как модели и звук. Не писать UI «по памяти» из системного шрифта, эмодзи-иконок и типовых тёмных панелей.

- До кода UI загрузить `game-ui-ux`, `create-game-assets`, `game-visuals`; собрать 2–3 референса из **Game UI Database** / **Interface In Game** / Dribbble (только reference, не шиппить) в `GameDesign/references/` и записать в `style-bible.json -> uiContract.references` минимум 2 объекта `{ source, title, takeaway }`. Референсы никогда не кладутся в `style-anchors/`.
- Заполнить `uiContract`: `fontAsset` (id скачанного OFL-шрифта в манифесте), `iconPack`, `paletteRoles` (background/surface/text/primary/accent/danger — цвета только из `style.palette`), `layout.menu/hud/cards` (конкретная композиция), `forbidden` (например `system-font`, `emoji-icons`, `generic-dark-panels`).
- В манифест добавить скачанные `font`, `icon`/`ui` ассеты с `fit`; подключить шрифт через `@font-face`/`font-family` и использовать реальные файлы иконок в `src/`/`index.html`.
- Снять `GameDesign/previews/ui-menu.png` и `ui-hud.png` только через `game-capture.mjs`/`npm run game:capture`: он пишет `GameDesign/captures.json` (sha256 скриншотов, buildHash, fontLoaded/iconLoaded, console/network). Ручные/Pillow-PNG без валидного sidecar отклоняются.
- `check-ui-contract.mjs` (в web: `npm run check:ui`, входит в `check:final`) падает на пустом/слабом `uiContract`, неиспользуемом шрифте/иконках, неверных ролях палитры или отсутствии UI-скриншотов.

## 2. Asset gap register (`GameDesign/asset-gaps.md`)

Как только нужного ассета нет в стиле — завести строку в `GameDesign/asset-gaps.md` (шаблон):

```md
# Asset Gaps

| ID      | Нужный ассет              | Ограничения стиля / тематики / жанра                                                      | Что искали (источники/запросы) | Кандидаты/отказы                                                            | Решение                                           | Лицензия/происхождение | Превью                    | Статус   |
| ------- | ------------------------- | ----------------------------------------------------------------------------------------- | ------------------------------ | --------------------------------------------------------------------------- | ------------------------------------------------- | ---------------------- | ------------------------- | -------- |
| GAP-001 | Boss idle, 32×32, 4 кадра | pixel 16px, 5 цветов, 1px outline, 8 fps; theme: dungeon crypt; genre: top-down roguelike | Kenney/OpenGameArt/itch CC0    | Kenney knight — не тот силуэт; OGA — 64×64; itch mage — не та тематика/жанр | restyle: Kenney knight → palette + 32px + outline | CC0, derivedFrom URL   | previews/gaps/gap-001.png | approved |
```

Правила:

- Не смешивать стили «молча» и не тащить первый попавшийся ассет только потому, что он бесплатный.
- Статус: `found`, `restyle`, `generated`, `substituted`, `exception-requested`, `approved`, `rejected`.
- Каждая строка содержит источник/лицензию/происхождение или `generated` + generator/version.
- Для строки `generated` обязательны доказательства поиска: не менее 2 реальных источников в колонке «Что искали» и не менее 3 кандидатов/отказов в «Кандидаты/отказы» (элементы через `;`). Нельзя писать туда имя генератора или «внешние паки не требуются» — `check-production-assets.mjs` отклонит такую строку.
- `generate-sprites.mjs`/`generate-sfx.mjs` дают только placeholder (`source.placeholder=true`); их результат нельзя оставлять финальным — после прототипа заменить скачанными CC0/OFL/MIT/CC-BY ассетами или restyle-производными.
- При исчерпании разумного лимита поиска (например, 10–15 кандидатов/2–3 источника) переходить к следующему шагу лестницы, а не тратить часы.

## 3. Лестница решений при нехватке ассета

### Шаг 1. Поиск в каталоге источников (обязателен до generate)

Искать в `references/sources-catalog.md` по всем подходящим бесплатным каталогам (Kenney, OpenGameArt, itch.io CC0/CC-BY, Quaternius/KayKit, Game-icons, Lucide/Tabler, Fontsource/Google Fonts, Freesound, Poly Haven/ambientCG и т.д.) по ключевым словам стиля/силуэта/жанра; использовать `asset-broker.mjs` там, где есть API. Проверять лицензию и разрешение на изменение (**ND/SA** не подходят без отдельного решения). Результат поиска (≥2 источника, ≥3 кандидата/отказа через `;`) записать в `GameDesign/asset-gaps.md` до перехода к generate.

### Шаг 2. Restyle / derive из совместимого бесплатного ассета

Если стиль не совпадает, но лицензия разрешает производные (CC0, CC-BY, MIT, ISC, Apache, OFL для шрифтов):

**2D / pixel-art**

- привести к сетке: nearest-neighbor до 16/32/64px, pixel snap;
- ограничить палитру палитрой style-bible (palette swap / quantization), убрать сглаживание/полупрозрачность (alpha threshold);
- нормализовать outline (1px dark) и shading bands (2–3), размер/пропорции под chibi/anchor;
- собрать нужные кадры анимации (idle/attack/hurt) из базового спрайта процедурно/в Aseprite/LibreSprite/Pixelorama/Krita; проверить цикл при 8 fps;
- для UI/иконок: перекрасить в палитру, выровнять толщину штриха/радиус, сделать 9-slice border, pixel-snap; иконки Lucide/Game-icons можно перерисовать в пиксель/line-стиль (проверить лицензию производной);
- сохранить `derivedFrom` (URL/лицензия/автор), описание изменений, превью до/после.

**3D**

- low-poly: decimate/remesh под budget style-bible, flat shading/toon, palette-атлас/перекраска текстуры, nearest-текстура и ограничение 256–512px;
- при необходимости — inverted-hull outline, масштаб под общий tile/камеру, LOD, коллизия;
- анимации: procedural bob/rotate/scale, либо риг/клип из CC0-пака (Quaternius/KayKit/Kenney) после ретаргета; зафиксировать fps/длительность;
- генерировать/обрабатывать через Sculpta/Blender-скрипт; превью-рендер в стиле anchors.

**Аудио**

- взять CC0/CC-BY SFX/музыку и привести к стилю через **Audacity** (установлен на ПК): trim/fade, нормализация, loop-стык, pitch/speed, bitcrush/лоу-пас/ревер для chiptune/lo-fi;
- либо синтезировать в jsfxr/Bfxr/ChipTone/LMMS; проверить длительность, пик и отсутствие клиппинга;
- для UI-звуков — короткие 50–150 мс, единая громкость; для эмбиента — бесшовный loop.

**Шейдеры/VFX**

- переиспользовать палитру/ramp и масштаб пикселя/шума style-bible;
- адаптировать MIT-пример Three.js/URP-шаблон, заменить цвета/текстуры на style anchors;
- ограничить overdraw/fillrate; сделать превью-скриншот/видео.

### Шаг 3. Сгенерировать в стиле (только после шагов 1–2)

Если поиск и restyle недостаточны — сгенерировать детерминированно под параметры style-bible:

- `generate-sprites`/`generate-sfx` — только placeholder для прототипа (`source.placeholder=true`); для финала использовать style-aware генератор/инструмент (Aseprite/LibreSprite, Sculpta/Blender, Audacity/jsfxr) и не оставлять шаблонные ассеты;
- если финальный ассет всё же генерируется, в `asset-gaps.md` должны быть заполнены реальные источники и кандидаты поиска, иначе `check-production-assets.mjs` завершится ошибкой;
- Sculpta/Blender для low-poly моделей и анимаций;
- процедурные частицы/шейдеры/текстуры (noise/gradient/flipbook);
- записать generator tool/version/script и превью; проверить `check-assets`/`check-visuals`.

### Шаг 4. Замена/сокращение объёма (design substitution)

Если стилевой ассет всё ещё недоступен:

- заменить на **вариант уже утверждённого ассета** (цвет/размер/2–3 кадра/другой силуэт из того же семейства);
- уменьшить разнообразие (например, 2 типа врагов вместо 4, один босс с фазами вместо новых моделей);
- перестроить механику так, чтобы не требовался новый ассет (препятствие вместо NPC, эффект вместо модели);
- сохранить читаемость и не ломать core loop; решение записать в `asset-gaps.md` + `decisions.md`.

### Шаг 5. Явное исключение стиля

Только если шаги 1–4 невозможны:

- остановиться и запросить решение пользователя (не добавлять стилевой outlier молча);
- приложить side-by-side превью с anchors и объяснить, почему без исключения не обойтись;
- после approval — `status: exception-approved`, запись в `decisions.md` и `asset-gaps.md`; в UI/игре явно не смешивать два стиля в одном экране без причины.

## 4. QA-гейт перед интеграцией

- Side-by-side contact sheet: новый ассет рядом с 2–4 anchors **в целевом игровом размере** (не в 4× увеличении).
- `check-visuals.mjs`: палитра/яркость/magenta/уникальность; дополнительно глазами: silhouette readability, контраст на фоне, толщина outline, плотность пикселей, отсутствие «мыла»/сглаживания.
- `check-production-assets.mjs --project .`: минимум 3 скачанных внешних ассета (включая audio и visual/UI), никаких placeholder-генераторов, ≥4 реальных anchors, доказанный поиск в `asset-gaps.md`, заполненные `theme`/`genre`/`mood`/`motifs.allowed` и `fit { style, theme, genre }` у каждого ассета. Дополнительно глазами: каждый ассет подходит по стилю, тематике и жанру. Запускать до заявления о готовности (в web: `npm run check:final`).
- Для анимаций — превью последовательности кадров/loop; для звука — прослушать/проверить loop и громкость; для шейдера/VFX — скриншот в сцене и замер overdraw.
- Не интегрировать, пока превью не одобрено; после интеграции обновить `contact-sheet.png`, `asset-manifest.json`, `asset-gaps.md`, `ATTRIBUTION.md`.

## 5. Платформенные заметки

**Unity**

- 2D: Point (no filter), Compression none (или без потерь для пиксель-арта), PPU под сетку, Sprite Atlas, 9-slice borders; TMP static atlas.
- 3D: URP Lit/Toon/Shader Graph, flat shading, palette-атлас; `Read/Write off`, High mesh compression; outline через inverted hull/URP Renderer Feature.
- Аудио: AudioMixer/импорт по стеку (короткие SFX DecompressOnLoad, длинные streaming), Audacity-экспорт в проект.

**Three.js**

- 2D/пиксель: `texture.magFilter = THREE.NearestFilter`, `minFilter = NearestFilter`, integer pixelRatio/масштаб, CSS `image-rendering: pixelated`, атлас/`InstancedMesh`.
- 3D: flat shading / MeshToonMaterial / ShaderMaterial, `GLTFLoader` + KTX2/DRACO, ограничение DPR.
- Аудио: Web Audio, OGG/Opus/WAV, loop-стык, разблокировка после первого жеста.
- UI: DOM/CSS в едином стиле, шрифты через `@font-face`/Fontsource; иконки SVG с единым stroke/palette.

## 6. Пример

Пиксельная игра, нужен новый враг «маг», но в Kenney/OpenGameArt нет подходящего мага 32×32 в palette-стиле:

1. Ищем в каталоге → берём CC0-спрайт `knight/mage` из Kenney/OpenGameArt (или base-силуэт из утверждённого набора).
2. Restyle: 32×32, палитра 5 цветов из style-bible, 1px outline, 2–3 band shading, 4 кадра idle (лёгкое покачивание + свечение посоха), 8 fps; превью рядом с anchors.
3. Если подходящего силуэта нет — генерируем 32×32 мага процедурно/в LibreSprite/Pixelorama, используя палитру и anchor-пропорции.
4. Если и это не выходит — заменяем мага на palette-swapped вариант существующего enemy с новым снарядом; записываем `substituted` в `asset-gaps.md`.
5. В исключительных случаях — `exception-requested` и вопрос пользователю; не тащим 128×128 painted-спрайт в пиксельную игру.
