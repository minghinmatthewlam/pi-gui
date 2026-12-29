# PIGUI Agent Unity Stack

**Статус:** обязательный стек по умолчанию для всех новых Unity-проектов, которые создаются и ведутся через автоматизацию PIGUI (`unity-game-production` + `scripts/unity-game-pipeline/`).

**Источники:**

- оптимизированный базовый стек: `G:\Unity Projects\Noobik VS Monsters\.ai-memory\STACK.md` (снимок 2026-12-20);
- автоматизация PIGUI: `scripts/unity-game-pipeline/`, `.agents/skills/unity-game-production/`, `unity-mcp-skill`.

**Правила приоритета:**

1. Стек проекта `Noobik VS Monsters` не изменяется этим документом; там по-прежнему действует его собственный `.ai-memory/STACK.md`.
2. В существующем проекте локальный `AGENTS.md` / `.ai-memory/STACK.md` важнее этого документа.
3. Для всех новых проектов, созданных через `bootstrap-unity-project.mjs`, этот документ — default stack. Отступления фиксируются в `GameDesign/decisions.md` до реализации.
4. `AgentArenaSlice` и `LumenMemory` — legacy-доказательства автоматизации (new Input System, UI Toolkit, корутины, Windows capture). Их код нельзя копировать как образец стека для новых проектов.
5. Новые пакеты, изменения архитектуры, render pipeline, build-настроек или системы сейвов — только после явного разрешения пользователя. Пакеты, перечисленные ниже как «Стек (фиксировано)», уже согласованы; opt-in пакеты — нет.

**Приоритеты:** 1) производительность, 2) память, 3) надёжность, 4) простота, 5) скорость разработки. Удобство кода против производительности → производительность.

---

## 1. Стек (фиксировано)

| Слой            | Технология                                                                                                                                       |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Engine          | Unity 6000.x LTS pinned патч. Для автоматизации — `6000.3.24f1`; fallback `2022.3 LTS` только при блокере совместимости/памяти                   |
| Render          | URP `17.3.0`: Renderer2D для 2D-проектов, Forward + RenderGraph для 3D. Shader Graph + HLSL; Built-in `Standard` не использовать в новом коде    |
| Lighting        | baked lightmaps + 1 realtime directional light; каскады 1–2; realtime GI off                                                                     |
| Post-processing | URP Volume по минимуму (bloom/color adjust/vignette осторожно); по умолчанию off                                                                 |
| UI              | uGUI + TextMeshPro (в составе `com.unity.ugui 2.0.0`), статические атласы TMP; MVP: View → Presenter (VContainer) → Model                        |
| UI-частицы      | `com.coffee.ui-particle` `4.13.0`                                                                                                                |
| Tween           | LitMotion `v2.0.2` (LitMotion.Animation — opt-in)                                                                                                |
| Async           | UniTask `2.5.11`; корутины в runtime не используем                                                                                               |
| DI              | VContainer `1.19.0`, ровно 2 scope: `ProjectLifetimeScope` → `SceneLifetimeScope`; SourceGenerator обязателен                                    |
| Сейвы           | GamePush Player + Sync + MemoryPack `1.21.4` → Base64 в непубличном строковом поле `saveDataBase64`; Editor — изолированный файл, не PlayerPrefs |
| Строки          | ZString `2.6.0` для динамического текста; `TMP.SetText`                                                                                          |
| Камера          | своя MonoBehaviour (follow/look/collision); Cinemachine запрещён                                                                                 |
| Ввод            | old Input Manager (`Input.GetAxis/GetKey`), `activeInputHandler: 0`; new Input System запрещён                                                   |
| Аудио           | Unity Audio + AudioMixer (Master/Music/SFX/UI, snapshots, ducking при рекламе)                                                                   |
| Пулинг          | `UnityEngine.Pool.ObjectPool<T>` + обёртка `PoolService`                                                                                         |
| Платформа       | GamePush SDK `2.02.0`: GameReady/GameplayStart, Ads, Player/Sync/Login, Pause/Resume, Server.Time                                                |
| Моделинг        | ProBuilder                                                                                                                                       |
| Качество кода   | Microsoft.Unity.Analyzers `1.27.0` (Roslyn)                                                                                                      |
| Тесты           | Unity Test Framework `1.6.0` (EditMode + PlayMode)                                                                                               |
| MCP (dev)       | Coplay `com.coplaydev.unity-mcp` `v10.3.0`, live Editor через официальный CLI                                                                    |

### Точные UPM-пины

```json
{
  "com.annulusgames.lit-motion": "https://github.com/annulusgames/LitMotion.git?path=src/LitMotion/Assets/LitMotion#v2.0.2",
  "com.coffee.ui-particle": "https://github.com/mob-sakai/ParticleEffectForUGUI.git#4.13.0",
  "com.cysharp.unitask": "https://github.com/Cysharp/UniTask.git?path=src/UniTask/Assets/Plugins/UniTask#2.5.11",
  "com.cysharp.zstring": "https://github.com/Cysharp/ZString.git?path=src/ZString.Unity/Assets/Scripts/ZString#2.6.0",
  "com.cysharp.memorypack": "https://github.com/Cysharp/MemoryPack.git?path=src/MemoryPack.Unity/Assets/MemoryPack.Unity#1.21.4",
  "com.github-glitchenzo.nugetforunity": "https://github.com/GlitchEnzo/NuGetForUnity.git?path=/src/NuGetForUnity#v4.5.0",
  "jp.hadashikick.vcontainer": "https://github.com/hadashiA/VContainer.git?path=VContainer/Assets/VContainer#1.19.0",
  "com.unity.render-pipelines.universal": "17.3.0",
  "com.unity.ugui": "2.0.0",
  "com.unity.test-framework": "1.6.0"
}
```

**MemoryPack:** UPM-пакет + NuGet-пакеты `MemoryPack` (метапакет), `MemoryPack.Core` (netstandard2.1), `MemoryPack.Generator` и зависимости `System.Collections.Immutable` (`6.0.0`) / `System.Runtime.CompilerServices.Unsafe` (`6.0.0`) как DLL в `Assets/Packages/`. Порядок: сначала DLL, потом UPM-пакет. `.meta` для DLL не писать вручную — генерирует Unity, затем PluginImporter: runtime-DLL → Any Platform + Editor on; analyzer → всё off + label `RoslynAnalyzer`. `VContainer.SourceGenerator` — DLL с GitHub-релиза VContainer (не `.Roslyn3` для Unity 6) в `Assets/Plugins/` + label `RoslynAnalyzer`.

**GamePush:** SDK `2.02.0` лежит в `Assets/Plugins/GamePush` и переносится в новый проект как плагин (не через UPM). Для публикации/релиза поле `saveDataBase64` должно быть объявлено в кабинете GamePush.

**Bootstrap PIGUI** создаёт базовый каркас (`Unity 6000.3.24f1`, MCP, Test Framework, glTFast, URP/uGUI, `Tools/GamePipeline`, `GameDesign/`, `GameKit`, skill + этот документ + `AGENTS.md`). Он **не** заменяет stack activation checklist ниже: MemoryPack/GamePush/URP-assets/аудио-миксер/сцены настраиваются до начала gameplay.

---

## 2. Stack activation checklist для нового проекта

1. Прочитать `AGENTS.md`, `.agents/skills/unity-game-production/references/agent-stack.md`, `asset-policy.md`; создать/утвердить `GameDesign/style-bible.json`.
2. Зафиксировать тип проекта: 2D → URP Renderer2D; 3D → URP Forward RenderGraph. Создать/назначить URP pipeline asset; не использовать Built-in Standard.
3. Подключить точные UPM-пины из раздела 1; проверить `.meta` source generators (`RoslynAnalyzer`, Any Platform off, Editor/Standalone off). MemoryPack DLL и GamePush SDK `2.02.0` подключить до кода сейвов/платформы.
4. Ввод: `activeInputHandler: 0`, `com.unity.inputsystem` отсутствует; только `Input.GetAxis/GetKey`.
5. Настроить uGUI + TMP static atlas (Cyrillic + Latin + цифры + символы), Canvas static/dynamic, AudioMixer, пулы, `ProjectLifetimeScope` → `SceneLifetimeScope`.
6. Применить WebGL-настройки из раздела 4 (или `StackSetup`/аналог) и проверить release WebGL build до объявления фичи готовой.
7. Только после этого запускать asset pipeline/gameplay и писать runtime-код по правилам раздела 5.

---

## 3. Автоматизация PIGUI (обязательная часть стека)

### 3.1. Bootstrap и структура проекта

- Создание проекта: `node scripts/unity-game-pipeline/bootstrap-unity-project.mjs --target "<path>" --title "<Title>" --unity "<Unity.exe>" --git-init`.
- Обязательные артефакты проекта: `AGENTS.md`, `.agents/skills/unity-game-production/`, `Tools/GamePipeline/`, `GameDesign/style-bible.json`, `GameDesign/asset-manifest.json`, `GameDesign/asset-gaps.md`, `GameDesign/previews/`, `GameDesign/decisions.md`.
- Игровой код — в `Assets/Game/...` с отдельными asmdef в собственных папках (`GameKit` уже изолирован в `Assets/Game/GameKit/...`; не класть два asmdef в одну папку).
- `GameKit` starter — только базовая заготовка: `GameProgress`, `GameSettings` (storage-agnostic, без PlayerPrefs), `SceneQuality`, `GameBuild`. Для stack-проекта `GameSettings` подключается к адаптеру сохранения GamePush.

### 3.2. Ассеты: free-only + provenance

Пайплайн обязателен для всех новых проектов и не отменяется оптимизированным стеком:

1. `asset-broker.mjs`: Poly Haven (модели glTF + include, HDRI, материалы), ambientCG (материалы), Kenney (CC0 ZIP-паки), Sketchfab только token-gated; кэш `Library/AssetCache`; никаких платных провайдеров/Asset Store. Поиск обязателен до генерации: ≥2 источника и ≥3 кандидата/отказа через `;` на пробел в `GameDesign/asset-gaps.md`.
2. Детерминированные генераторы: `generate-sprites.mjs`, `generate-sfx.mjs` — только placeholder (`source.placeholder=true`), их нельзя оставлять финальными; Sculpta `sculta-3d@0.4.7` для hard-surface 3D; частицы — Unity prefab'ы из сгенерированных текстур. Финальные UI/SFX/визуал — из скачанных CC0/OFL/MIT/ISC/Apache/CC-BY ресурсов или restyle-производных.
3. Каждый ассет — в `GameDesign/asset-manifest.json`: SHA-256, bytes, license, author/attribution (обязательно для не-CC0), source URL или generator tool/version/script, budgets, `fit { style, theme, genre }` для каждого финального ассета.
4. `check-assets.mjs` (бюджеты размеров/треугольников/WAV/лицензий/путей), `check-production-assets.mjs` (реальные внешние ресурсы, запрет placeholder-генераторов, доказанный поиск, ≥4 реальных anchor, заполненные `theme`/`genre`/`mood`/`motifs.allowed`, fit и UI-контракт) и `check-ui-contract.mjs` (референсы, скачанный OFL-шрифт и иконки реально используются в коде, роли палитры, layout, `ui-menu.png`/`ui-hud.png`) — exit 0.
5. `check-visuals.mjs` (PNG decode, размер, яркость, палитра, magenta/missing-shader, уникальность) + `contact-sheet.mjs` → `GameDesign/previews/contact-sheet.png` для человеческого ревью.
6. `license-report.mjs` → `GameDesign/license-report.md`.
7. Импортные настройки под стек: текстуры ≤2048, ETC2, Read/Write off, mipmaps только для 3D; UI-спрайты в Sprite Atlas; mesh `isReadable` off, Mesh Compression High, BlendShapes off без нужды; аудио — моно SFX/стерео музыка, OGG/Vorbis-импорт, короткие SFX `DecompressOnLoad`, длинные streaming; WAV генератора — исходник, импорт/сжатие по правилам стека.
8. Внешние CC0-паки, выходящие за бюджеты WebGL (тяжёлые текстуры/модели/аудио), не импортировать без явного разрешения и записи в `decisions.md`.
9. Каталог бесплатных источников по всем аспектам (аудио/UI/шрифты/референсы/шейдеры/VFX/3D/2D/PBR/инструменты) — `sources-catalog.md`; озвучка/диалоги исключены; Audacity установлен на ПК; `sounds.spriters-resource.com` — только user-approved/manual. Каждый ассет подбирается по стилю + тематике + жанру одновременно; бесплатные ассеты из другого мира/жанра/настроения отклоняются. Если под стиль не хватает ассета — `style-continuity.md` (style-lock, `asset-gaps.md`, поиск → restyle → генерация → замена → явное исключение), без молчаливого смешивания стилей. Перед UI/audio/визуалом загрузить craft-скиллы `game-ui-ux`, `audio-design`, `game-visuals`, `create-game-assets`; финальный интерфейс не собирать из системного шрифта и самописных заглушек без референсов/UI-ресурсов.

### 3.3. QA и доказательства

- `SceneQuality.Validate()` в PlayMode: нет missing material, invalid/pink shader, non-finite transform.
- EditMode + PlayMode через живой Editor и `unity-mcp` CLI (см. skill). Не запускать `Unity.exe -batchmode -runTests` на открытом проекте.
- Console errors = 0 после прогона.
- После PlayMode сбросить `EditorSettings.enterPlayModeOptions` через `Tools/GamePipeline/reset-editor-settings.cs`; удалить временные `Assets/InitTestScene*`.
- **Release-доказательство для stack-проекта — WebGL build с High stripping** (Brotli, WebGL2/ETC2, `link.xml`, incremental GC) и запуск/скриншоты в браузере. Windows Standalone/capture driver — только dev-smoke и dev-скриншоты; он не доказывает готовность WebGL.
- Бюджеты из раздела 6 измеряются на release WebGL-билде на слабом устройстве, а не в Editor; результаты — в `.ai-memory/PERFORMANCE.md` или `GameDesign/decisions.md`.
- Скриншоты/contact sheet обязательны; unit-тесты без визуального/билд-доказательства не закрывают фичу.

### 3.4. MCP/Editor-гигиена

- **Запрещено** форсировать компиляцию скриптов (`RequestScriptCompilation` / `AssetDatabase.Refresh` с новыми `.cs`) в Play Mode при выключенном Reload Domain — крашит Unity (`ujob_execute_job`).
- В Play Mode через MCP только чтение/рантайм-эксперименты; write по сценам/префабам — вне Play Mode.
- `*.unity` / `*.prefab` — через Unity MCP.
- `DontDestroyOnLoad` — только на корневых GameObject.
- Сначала stop Play → правки/refresh → дождаться компиляции → тесты.
- Официальный CLI: `uvx --from mcpforunityserver==10.3.0 unity-mcp ...`; `editor menu`, `code execute -f`, `editor tests --mode ... --async`, `editor poll-test`, `build run/status`, `editor console --type error`, `code execute -f Tools/GamePipeline/reset-editor-settings.cs`.
- Docker/Linux/CI-прогоны — только на отдельном чистом клоне, не на живом Editor.

---

## 4. WebGL build-настройки (обязательные)

- Brotli · Decompression Fallback **off** · Data Caching **on**
- WebGL 2 only (`OpenGLES3`)
- High stripping + `Assets/link.xml` (сохранять GamePush, VContainer, MemoryPack, MemoryPack.Unity, VContainer generator и нужные типы)
- Incremental GC **on**
- Explicitly thrown exceptions
- `ShaderVariantCollection.Warmup()` на буте
- `Application.targetFrameRate = 60` (декоративно — браузер капает через rAF)
- Texture compression **ETC2** (ядро WebGL2; ASTC — только opt-in)
- Initial heap ~256 MB, growth **linear** + Max cap (для проекта-образца `StackSetup` ставит max 2048 MB; фиксировать значение в `decisions.md`)
- `.br` → `application/octet-stream` + `Content-Encoding: br`
- Fixed Timestep `0.02`
- YG2/GamePush loading template + кастомный loading screen; SDK `2.02.0`

---

## 5. Жёсткие правила runtime и кода

### Архитектура

- Mutable state — только в scope; статики для состояния запрещены.
- Синглтон один — `ApplicationEntryPoint` (bootstrap); сервисы не на UI-панелях и не на выключаемых GameObject; bootstrap — всегда-живой GO или `RuntimeInitializeOnLoadMethod`.
- VContainer: `ProjectLifetimeScope` → `SceneLifetimeScope`; третий scope — только при реальной нужде. Конфиги — ScriptableObjects через DI.
- `GetComponent`/`Find`/`FindObjectOfType` — только в `Awake`/`Start`, кешировать.
- Ноль GC-аллокаций в `Update`/`FixedUpdate`: без LINQ в hot paths, без string interpolation в HUD, без `Debug.Log` в release.
- Потоки запрещены: `Task.Run`/`Parallel`/`System.Threading` (WebGL однопоточный). Тяжёлая CPU-работа — chunk'ами по кадрам.
- Любой `UniTask` — с `CancellationToken` на lifetime объекта/сцены. Подписка на событие = обязательная отписка.
- Корутины в runtime запрещены (исключение: `IEnumerator` в `[UnityTest]` Unity Test Framework).
- Сцены грузятся асинхронно; при смене сцены отменять async-операции и чистить пулы.

### LitMotion

- `BindTo*` пишет стартовое значение в таргет немедленно → после `seq.Run()` восстанавливать исходное состояние (или собирать без bind).
- `TrackTo`/`KillMotions` — на GameObject bound-таргета; `KillMotions(go)` убивает все моушны объекта.
- `SetLink(go)` DOTween = `TrackTo(go, LinkBehavior.CancelOnDisable)`.
- `Punch`/`Shake`: `dampingRatio` ≠ DOTween `elasticity`; для затухания к концу dampingRatio заметно > 1.
- Твины — только визуал; логика/таймеры/награды — на timestamp'ах и UniTask.
- Короткие фазы ≤0.5 с — `ManualMotionDispatcher` с капом `dt ≤ 50 мс` или старт на спокойном кадре.

### Сейвы

- Один канал в релизе — GamePush Player/Sync; поле `saveDataBase64` должно быть объявлено в кабинете; в Editor — изолированный файл `gamepush-editor-save.base64`, не PlayerPrefs.
- `Apply` идемпотентен: `ClearAll` перед load, явный порядок зависимостей, `ResetAll` при missing save.
- Никогда не sync full-save в UI-хендлере: dirty flag + debounce/автосейв; force-save только на ценных событиях (IAP, редкая награда). Большой сейв — не в активном геймплее.
- Сложный `SaveData` → MemoryPack → Base64 (+33% объёма, бюджет ≤256 KB) → `GP_Player.Set`/`Sync`; время — `long unixMs`; `DateTimeOffset`/`ValueTuple` запрещены.

### UI и локализация

- Текст = ID → перевод при установке/смене языка; запрещено «код пишет сырой текст, компонент догоняет перевод».
- Динамический текст — ZString / `TMP.SetText`, не `string.Format`.
- Один писатель на анимируемое свойство.
- Canvas: static и dynamic раздельно; `Raycast Target` off у неинтерактивных Image/Text.
- Скрытие UI — `CanvasGroup.alpha` + `blocksRaycasts=false`, не хаотичный `SetActive`; нет SetActive/Layout-изменений каждый кадр.
- Большие ScrollRect — pooling/recycling.
- **Не использовать UI Toolkit для runtime HUD/меню в stack-проектах**; UXML/USS из legacy-доказательств не копировать.

### Ресурсы, рендер, память

- Текстуры ≤2048, ETC2; mipmaps только для 3D; Read/Write off; UI-спрайты в Sprite Atlas.
- Mesh importer: `isReadable` off, Mesh Compression High, BlendShapes off без нужды.
- Audio: короткие SFX — `DecompressOnLoad`, длинные — streaming; UI-звуки прогревать `LoadAudioData()` при открытии панели; звук только после первого жеста (autoplay policy); лимит одновременных AudioSource.
- Пулинг для всего спавнящегося; при Release сбрасывать состояние, стоп эффектам/звукам/таймерам, отписки. LOD ≥2 для 3D. SRP Batcher on.
- 1 realtime directional light; каскады 1–2; soft particles off; realtime GI off; URP: HDR off, Depth/Opaque Texture off без нужды, MSAA минимум, Render Scale 1.0, post-processing off по умолчанию.
- Fixed Timestep 0.02; collision matrix минимальна; без лишних MeshCollider/Rigidbody/Raycast.
- Wasm-heap не возвращается браузеру → бюджет определяется пиком; метрика — `wasmMemory.buffer.byteLength` в DevTools (`performance.memory` его не видит).
- `Resources/` грузится целиком на старте — только мелочь; тяжёлое — по прямым ссылкам на объекты сцены. DDOL-объекты — аудит; `Resources.UnloadUnusedAssets` только на переходах сцен.
- Memory Profiler-снимок до/после крупной фичи.

### GamePush

- SDK API — по событиям, не из Update/FixedUpdate.
- Серверное время якорится один раз и продвигается по realtime; один активный Sync и очередь только последнего payload.
- Модуль недоступен → игра не ломается: гость без auth, локальный кеш без облака, пропуск interstitial, скрытый магазин без payments, дефолтный язык без локализации, time-награды не выдавать без доверенного ServerTime.
- Ввод в браузере: pointer lock только по жесту, Esc выходит из lock, blur глушит ввод → guarded wrappers + восстановление lock.

### Код и репозиторий

- `.cs` в UTF-8 (`.editorconfig charset=utf-8`); без массовых rewrite-скриптов исходников без бэкапа.
- Сериализуемые enum-поля — осторожно при смене порядка значений.
- Баг анимации → сначала покадровый лог значений свойства, потом теории.
- `*.unity` / `*.prefab` — через Unity MCP.
- Editor работает ≠ билд работает: сервис/фича считается рабочей только после release WebGL-билда с High stripping.

---

## 6. Бюджеты (проверять на release WebGL, не в Editor)

| Метрика                | Бюджет                      |
| ---------------------- | --------------------------- |
| Main thread frame      | ≤ 12–14 мс (60 FPS)         |
| GC alloc в gameplay    | 0 B в Update/FixedUpdate    |
| Wasm-heap пик          | ≤ 512 MB                    |
| `.br` суммарно         | ≤ 40–50 MB                  |
| SetPass calls          | ≤ 100–150 (SRP Batcher)     |
| Треугольники на экране | ≤ 300–500k                  |
| Текстурная память      | ≤ 200–300 MB                |
| Time to interactive    | ≤ 15–20 с на среднем канале |

---

## 7. Opt-in (только при явной потребности)

R3, ObservableCollections, UniState, LitMotion.Animation, In-game Debug Console (dev-only, `#if DEVELOPMENT_BUILD || UNITY_EDITOR`), GamePush Analytics / Variables, Unity Profiler/Frame Debugger/Memory Profiler.

## 8. Запрещено

Newtonsoft JSON (конфликт с High stripping) · DOTween · Cinemachine · new Input System · Addressables · Entities/DOTS · Zenject/Extenject · FMOD · Odin · корутины в runtime · Unity Localization · `Task.Run`/`Parallel`/потоки · `GameObject.Find`/`FindObjectOfType` вне `Awake`/`Start` · `Debug.Log` в release-коде · PlayerPrefs для сейвов стека · UI Toolkit для runtime HUD/меню новых stack-проектов.

## 9. Связь с автоматизацией: что делать агенту

1. Прочитать `AGENTS.md`, этот документ и `asset-policy.md` до изменений.
2. Создать/проверить `GameDesign/style-bible.json`; зафиксировать бюджет и палитру.
3. Пройти stack activation checklist; при отсутствии пакета/плагина сначала сообщить пользователю стоимость/альтернативу, не тащить DLL/плагин самостоятельно без разрешения.
4. Найти/сгенерировать ассеты через `Tools/GamePipeline` (поиск до generate, placeholder-генераторы только для прототипа), проверить `check-assets` / `check-production-assets` / `check-ui-contract` / `check-visuals` / `contact-sheet` / `license-report`.
5. Написать код по правилам выше; тесты EditMode/PlayMode через живой Editor; `SceneQuality`.
6. Сделать release WebGL build с High stripping, запустить, снять доказательства, измерить бюджеты; только потом сообщать о готовности.
7. Обновить `GameDesign/decisions.md` при отклонениях; не менять `.ai-memory/STACK.md` проекта Noobik.

**Legacy-исключения автоматизации (не копировать в новые проекты):** `AgentArenaSlice` и `LumenMemory` показывают свободный ассет-пайплайн, live-MCP тесты и capture-драйвер, но используют устаревшие для нового стека `Unity.InputSystem`, UI Toolkit, `IEnumerator`-корутины, Built-in Standard и Windows-сборку как финальное доказательство.
