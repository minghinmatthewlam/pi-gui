# Free Asset Sources Catalog

Единый каталог бесплатных источников для `unity-game-production` и `threejs-game-production`.
**Озвучка и диалоги исключены** — источники под голос/диалоги не выбирать и не добавлять.

Обозначения доступа/лицензий:

- **[AUTO]** — можно подключать к нашему broker/скриптам (Poly Haven/ambientCG/Kenney/Sketchfab уже есть; остальное — по мере добавления адаптеров).
- **[MANUAL]** — скачивать вручную, затем регистрировать в `GameDesign/asset-manifest.json` с SHA-256 и лицензией.
- **[LICENSE-REVIEW]** — бесплатно, но лицензия не CC0/CC-BY или требует проверки условий; использовать только после явного решения и записи в `GameDesign/decisions.md`.
- **[REF]** — только референс/вдохновение, в билд и в `public/assets`/`Assets` не попадает.
- **[CC0]**, **[CC-BY 4.0]**, **[CC-BY 3.0]**, **[OFL-1.1]**, **[MIT]**, **[ISC]**, **[Apache-2.0]**, **[PD]** — атрибуция по лицензии.
- **[User-Approved]** — сайт разрешён пользователем явно, но не является CC0/CC-BY; см. предупреждение в разделе аудио.

> Текущий `asset-manifest.mjs`/`check-assets.mjs` разрешает downloaded-ассеты только из `style.licenseAllowlist` (по умолчанию `CC0-1.0`, `CC-BY-4.0`). Для новых классов лицензий (CC-BY-3.0, OFL-1.1, MIT, ISC, Apache-2.0, User-Approved) нужно сначала расширить allowlist/политику и `ATTRIBUTION.md`, а не обходить валидатор. Ссылки и лицензии перед автоматическим fetch проверять на актуальность.

## 1. Аудио: SFX, UI-звуки, окружение, музыка

| Источник                                                                                          | Что брать                                                                                         | Лицензия                                                                                                     | Доступ                                                                                                                             |
| ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| [Kenney Audio Packs](https://kenney.nl/assets/category:Audio)                                     | UI Audio, Interface Sounds, Impact Sounds, RPG Audio, Music Jingles, Digital Audio, Sci-Fi Sounds | **[CC0]**                                                                                                    | **[AUTO]** через существующий Kenney-адаптер (нужна индексация паков по категориям)                                                |
| [OpenGameArt → Music/Sound](https://opengameart.org/)                                             | музыка, эмбиент, UI, фэнтези/Sci-Fi SFX, окружение                                                | **[CC0]/[CC-BY — фильтровать]**                                                                              | **[MANUAL]**                                                                                                                       |
| [Freesound](https://freesound.org/) + [API](https://freesound.org/docs/api/)                      | полевые записи, шаги, удары, природа, UI, эмбиент                                                 | **[CC0]/[CC-BY — фильтр; NC/ND/SA отбрасывать]**                                                             | **[MANUAL/API с токеном]** `FREESOUND_API_KEY` только из env                                                                       |
| [FreePD](https://freepd.com/)                                                                     | фоновая музыка                                                                                    | **[CC0/PD — проверить страницу]**                                                                            | **[MANUAL]**                                                                                                                       |
| [Incompetech](https://incompetech.com/music/royalty-free/)                                        | музыка Kevin MacLeod                                                                              | **[CC-BY 4.0]** с обязательной атрибуцией                                                                    | **[MANUAL]**                                                                                                                       |
| [Wikimedia Commons Audio](https://commons.wikimedia.org/wiki/Category:Audio_files)                | PD/CC0/CC-BY записи, природа, техника, окружение                                                  | **[PD]/[CC0]/[CC-BY — проверять файл]**                                                                      | **[MANUAL]**                                                                                                                       |
| [Musopen](https://musopen.org/)                                                                   | классическая/фоновая музыка в PD/CC                                                               | **[PD]/[CC — проверять запись]**                                                                             | **[MANUAL]**                                                                                                                       |
| [Pixabay Music](https://pixabay.com/music/) / [Sound Effects](https://pixabay.com/sound-effects/) | музыка, UI, окружение                                                                             | **[Free/custom Pixabay License]**                                                                            | **[LICENSE-REVIEW]** — не CC, нужно решение по allowlist                                                                           |
| [Sonniss GDC Game Audio Bundles](https://sonniss.com/gameaudiogdc)                                | большие SFX/эмбиент-библиотеки                                                                    | **[Free/custom royalty-free]**; запрет перепродажи/распространения как standalone                            | **[LICENSE-REVIEW]**                                                                                                               |
| [itch.io Free Audio](https://itch.io/game-assets/free/tag-audio)                                  | инди-паки музыки/SFX                                                                              | у каждого пака своя; брать только явные **[CC0]/[CC-BY]**                                                    | **[MANUAL]**                                                                                                                       |
| [The Sounds Resource](https://sounds.spriters-resource.com/)                                      | звуковые эффекты/аудио из игр (UI, удары, окружение; **не озвучка/диалоги**)                      | **[User-Approved]** — пользователь разрешил сайт; это фанатские рипы, права у правообладателей, не CC0/CC-BY | **[MANUAL]** только по решению пользователя; сохранять source URL, не выдавать за CC0, не автоматизировать; голос/диалоги не брать |

**Инструменты для аудио:**

- **Audacity** — установлен на рабочем ПК пользователя (бесплатный open-source, GPL): обрезка, нормализация громкости, loop-стыки, fade, экспорт; использовать для ручной подготовки звуков/музыки, результат складывать в проект с provenance.
- **jsfxr / Bfxr / ChipTone / sfxr** — процедурные ретро-SFX (бесплатные/open-source).
- **LMMS** — бесплатная музыкальная студия (GPL) для черновиков/лупов.
- `ffmpeg`/`sox` — полезны для пакетной конвертации и анализа, но на текущем хосте не установлены (проверять перед командами).

## 2. UI-киты, иконки, курсоры, рамки, панели

| Источник                                                                         | Что брать                                                                                              | Лицензия                                                    | Доступ                                               |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------- | ---------------------------------------------------- |
| [Kenney UI Packs](https://kenney.nl/assets/category:UI)                          | UI Pack, UI Pack Adventure/Pixel Adventure, Fantasy UI Borders, Input Prompts, Cursor Pack, Icon Packs | **[CC0]**                                                   | **[AUTO]** через Kenney `pack`                       |
| [OpenGameArt → UI/GUI/Icons](https://opengameart.org/)                           | панели, кнопки, рамки, HUD-киты, курсоры                                                               | **[CC0]/[CC-BY]**                                           | **[MANUAL]**                                         |
| [Game-icons.net](https://game-icons.net/)                                        | 4000+ SVG-иконок: оружие, магия, предметы, статусы, способности                                        | **[CC-BY 3.0]** (нужна атрибуция)                           | **[MANUAL]**; CC-BY-3.0 в allowlist, нужна атрибуция |
| [Lucide](https://lucide.dev/) / [GitHub](https://github.com/lucide-icons/lucide) | SVG-иконки интерфейса                                                                                  | **[ISC]**                                                   | **[MANUAL/AUTO через npm/GitHub]**                   |
| [Tabler Icons](https://tabler.io/icons)                                          | SVG-иконки UI/настроек/управления                                                                      | **[MIT]**                                                   | **[MANUAL/AUTO через npm/GitHub]**                   |
| [Heroicons](https://heroicons.com/)                                              | SVG-иконки меню/кнопок/статусов                                                                        | **[MIT]**                                                   | **[MANUAL/AUTO через npm/GitHub]**                   |
| [Material Symbols](https://fonts.google.com/icons)                               | большая библиотека иконок                                                                              | **[Apache-2.0]**                                            | **[MANUAL/AUTO]**                                    |
| [Font Awesome Free](https://fontawesome.com/license/free)                        | иконки/шрифты                                                                                          | иконки **[CC-BY 4.0]**, шрифты **[OFL-1.1]**, код **[MIT]** | **[LICENSE-REVIEW/MANUAL]** — смешанные лицензии     |
| [itch.io Free UI](https://itch.io/game-assets/free/tag-interface)                | рамки, панели, кнопки, HUD-киты                                                                        | лицензия пака; только явные **[CC0]/[CC-BY]**               | **[MANUAL]**                                         |

Бесплатные инструменты UI: Penpot (open-source), Figma free tier, Inkscape (GPL), Krita/GIMP. В пайплайне есть kind `font`/`icon`/`ui`, UI-контракт в `style-bible.json` и гейт `check-ui-contract.mjs`; проверка 9-slice/контраста остаётся в ручном visual QA.

## 3. Шрифты

| Источник                                                                             | Что брать                                     | Лицензия                                 | Доступ                                        |
| ------------------------------------------------------------------------------------ | --------------------------------------------- | ---------------------------------------- | --------------------------------------------- |
| [Google Fonts](https://fonts.google.com/)                                            | латиница/кириллица/дисплейные шрифты          | **[OFL-1.1]/[Apache-2.0]**               | **[MANUAL/AUTO через GitHub `google/fonts`]** |
| [Fontsource](https://fontsource.org/)                                                | npm-пакеты открытых шрифтов для Vite/Three.js | **[OFL/Apache по шрифту]**               | **[AUTO через npm]**                          |
| [Noto Fonts](https://fonts.google.com/noto) / [GitHub](https://github.com/notofonts) | кириллица, латиница, CJK, символы             | **[OFL-1.1]**                            | **[MANUAL/AUTO]**                             |
| [Open Font Library](https://openfontlibrary.org/)                                    | открытые шрифты                               | **[OFL/CC — проверять шрифт]**           | **[MANUAL]**                                  |
| [Font Squirrel](https://www.fontsquirrel.com/)                                       | бесплатные шрифты                             | разные (OFL/Freeware) — проверять каждый | **[LICENSE-REVIEW/MANUAL]**                   |

Для Unity — TMP static atlas (Cyrillic + Latin + цифры + символы); для Three.js — WOFF2/`@font-face` или Fontsource. В `ATTRIBUTION.md` включать OFL-текст и copyright авторов.

## 4. Референсы, мудборды, палитры, арт-дирекшн

Все источники этого раздела — **[REF]**: только вдохновение/анализ, не копировать в билд и не загружать в manifest как игровые ассеты.

| Источник                                               | Для чего                                  | Доступ                                                                        |
| ------------------------------------------------------ | ----------------------------------------- | ----------------------------------------------------------------------------- |
| [ArtStation](https://www.artstation.com/)              | концепты, персонажи, окружение, UI-кейсы  | **[REF]**                                                                     |
| [Behance](https://www.behance.net/)                    | концепт-арт, брендинг, UI                 | **[REF]**                                                                     |
| [Dribbble](https://dribbble.com/)                      | UI-паттерны, иконки, цвет                 | **[REF]**                                                                     |
| [Game UI Database](https://www.gameuidatabase.com/)    | HUD, инвентари, меню, экраны реальных игр | **[REF]**                                                                     |
| [Interface In Game](https://interfaceingame.com/)      | игровые UI/UX-решения                     | **[REF]**                                                                     |
| [Mobbin](https://mobbin.com/)                          | веб/мобильные UI-паттерны                 | **[REF]**                                                                     |
| [Pinterest](https://www.pinterest.com/)                | мудборды                                  | **[REF]**                                                                     |
| [Lospec Palette List](https://lospec.com/palette-list) | пиксельные палитры                        | **[Free/по палитре]**                                                         |
| [Coolors](https://coolors.co/palettes/trending)        | подбор палитр                             | **[Free]**                                                                    |
| [Adobe Color](https://color.adobe.com/)                | цветовые схемы/контраст                   | **[Free]**                                                                    |
| [OpenGameArt Concept Art](https://opengameart.org/)    | бесплатные концепты                       | **[CC0]/[CC-BY]** — можно и как референс, и как ассет при соблюдении лицензии |

Public domain / CC0-коллекции для референсов и иллюстраций (проверять лицензию конкретного объекта):

- [The Met Open Access](https://www.metmuseum.org/art/collection/search?showOpenAccessOnly=true) — **[CC0]**
- [Smithsonian Open Access](https://www.si.edu/openaccess) — **[CC0]**
- [Rijksmuseum](https://www.rijksmuseum.nl/en) — public domain коллекции
- [Wikimedia Commons](https://commons.wikimedia.org/) — **[PD]/[CC0]/[CC-BY]**
- [NASA Image Library](https://images.nasa.gov/) — **[PD]** (проверять кредиты)
- [Biodiversity Heritage Library](https://www.biodiversitylibrary.org/) — старинные иллюстрации/гравюры
- [NYPL Digital Collections](https://digitalcollections.nypl.org/) — public domain материалы

## 5. Шейдеры

| Источник                                                                                                   | Что брать                                                                                      | Лицензия                                                                  | Доступ                                                   |
| ---------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | -------------------------------------------------------- |
| [Three.js Examples](https://threejs.org/examples/) / [GitHub](https://github.com/mrdoob/three.js)          | `examples/jsm`: post-processing, Water/Sky, particles, environment; материал/шейдерные примеры | **[MIT]**                                                                 | **[AUTO/MANUAL]** — код с атрибуцией                     |
| Unity URP / Shader Graph Samples / [Unity Graphics GitHub](https://github.com/Unity-Technologies/Graphics) | URP RenderGraph, Renderer Features, Shader Graph/HLSL примеры                                  | **[Unity Companion License / условия Unity]** — бесплатно, не open-source | **[LICENSE-REVIEW]** — проверить условия распространения |
| [Godot Shaders](https://godotshaders.com/)                                                                 | toon, water, dissolve, outline, glow, dissolve                                                 | у каждого шейдера своя; брать явные **[CC0]/[MIT]/[CC-BY]**               | **[MANUAL/LICENSE-REVIEW]**                              |
| [OpenGameArt → Shaders](https://opengameart.org/)                                                          | шейдеры/эффекты                                                                                | **[CC0]/[CC-BY]**                                                         | **[MANUAL]**                                             |
| [Shadertoy](https://www.shadertoy.com/)                                                                    | идеи и изучение процедурных эффектов                                                           | у шейдеров часто **NC/SA**, не считать ассетом                            | **[REF]**; брать код только при явном разрешении автора  |
| [The Book of Shaders](https://thebookofshaders.com/)                                                       | учебник/паттерны процедурных шейдеров                                                          | лицензия сайта/материалов                                                 | **[REF]**                                                |

Нужные шаблоны для обоих стеков: toon, outline, dissolve, hit-flash, hologram, water, glow, trail, skybox, noise/градиенты. Для Unity — URP Shader Graph/HLSL; для Three.js — `ShaderMaterial`/TSL.

## 6. VFX, частицы, flipbook-текстуры

| Источник                                                         | Что брать                                            | Лицензия                               | Доступ                       |
| ---------------------------------------------------------------- | ---------------------------------------------------- | -------------------------------------- | ---------------------------- |
| [Kenney Particle Pack](https://kenney.nl/assets/particle-pack)   | дым, искры, огонь, пыль, вспышки, звёзды             | **[CC0]**                              | **[AUTO]** через Kenney pack |
| [OpenGameArt → Effects/VFX](https://opengameart.org/)            | flipbook-листы, взрывы, магия, дым, искры            | **[CC0]/[CC-BY]**                      | **[MANUAL]**                 |
| [Three.js Examples textures](https://threejs.org/examples/)      | шум, спрайты, environment maps                       | **[MIT]**                              | **[AUTO/MANUAL]**            |
| [itch.io Free VFX](https://itch.io/game-assets/free/tag-effects) | паки эффектов                                        | лицензия пака; явные **[CC0]/[CC-BY]** | **[MANUAL]**                 |
| Unity VFX Samples / URP Samples                                  | примеры частиц и эффектов                            | **[Unity license/условия]**            | **[LICENSE-REVIEW]**         |
| [Poly Haven Textures](https://polyhaven.com/textures)            | дым/огонь/шум как исходники для процедурных эффектов | **[CC0]**                              | **[AUTO]**                   |

## 7. 3D-модели: пропсы, персонажи, риги, анимации

| Источник                                                                         | Что брать                                                      | Лицензия                                      | Доступ                                                 |
| -------------------------------------------------------------------------------- | -------------------------------------------------------------- | --------------------------------------------- | ------------------------------------------------------ |
| [Poly Haven Models](https://polyhaven.com/models)                                | пропсы, мебель, окружение, природа                             | **[CC0]**                                     | **[AUTO]** — уже в broker                              |
| [Kenney 3D Packs](https://kenney.nl/assets/category:3D)                          | модульные персонажи, здания, транспорт, mini/blocky characters | **[CC0]**                                     | **[AUTO]** через Kenney `pack`                         |
| [Quaternius](https://quaternius.com/)                                            | стилизованные персонажи, монстры, окружение, анимации          | **[CC0]**                                     | **[MANUAL]**                                           |
| [KayKit / Kay Lousberg](https://kaylousberg.itch.io/)                            | фэнтези-персонажи, подземелья, анимированные паки              | **[CC0 — проверить каждый пак]**              | **[MANUAL]**                                           |
| [OpenGameArt → 3D](https://opengameart.org/)                                     | персонажи, монстры, окружение, анимации                        | **[CC0]/[CC-BY]**                             | **[MANUAL]**                                           |
| [Sketchfab CC0 Downloadable](https://sketchfab.com/)                             | модели/сканы с фильтром CC0                                    | **[CC0]**                                     | **[AUTO]** — уже в broker, нужен `SKETCHFAB_API_TOKEN` |
| [Poly Pizza](https://poly.pizza/)                                                | low-poly модели                                                | у каждой модели **[CC0]/[CC-BY]** — проверять | **[MANUAL]**                                           |
| [Khronos glTF Sample Assets](https://github.com/KhronosGroup/glTF-Sample-Assets) | тестовые/демо-модели и сцены                                   | смешанные **[CC0]/[CC-BY]**                   | **[MANUAL]**                                           |
| [Smithsonian 3D](https://3d.si.edu/)                                             | CC0-сканы объектов                                             | **[CC0]**                                     | **[MANUAL]**                                           |
| [NASA 3D Resources](https://nasa3d.arc.nasa.gov/)                                | космос/техника                                                 | **[PD]**                                      | **[MANUAL]**                                           |
| [Blender Studio](https://studio.blender.org/) / demo files                       | примеры/ассеты                                                 | разные, часто **[CC-BY]/[CC0]** — проверять   | **[LICENSE-REVIEW/MANUAL]**                            |

Не использовать как default: Mixamo/Adobe (аккаунт/EULA), Sketchfab без CC0-фильтра, случайные модели с itch.io. Для персонажей нужны проверки GLB/рига/анимаций — см. `style-continuity.md`.

## 8. 2D: спрайты, анимации, тайлсеты, фоны

| Источник                                                         | Что брать                                          | Лицензия                                                                                            | Доступ                         |
| ---------------------------------------------------------------- | -------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ------------------------------ |
| [Kenney 2D Packs](https://kenney.nl/assets/category:2D)          | платформеры, top-down, RPG, персонажи, тайлы, фоны | **[CC0]**                                                                                           | **[AUTO]** через Kenney `pack` |
| [OpenGameArt → 2D Art](https://opengameart.org/)                 | пиксель-арт, тайлсеты, персонажи, анимации, фоны   | **[CC0]/[CC-BY]**                                                                                   | **[MANUAL]**                   |
| [itch.io Free 2D](https://itch.io/game-assets/free/tag-2d)       | спрайты, тайлсеты, фоны, анимации                  | лицензия пака; явные **[CC0]/[CC-BY]**                                                              | **[MANUAL]**                   |
| [Quaternius](https://quaternius.com/)                            | стилизованные 2D/3D-наборы                         | **[CC0]**                                                                                           | **[MANUAL]**                   |
| [Lospec](https://lospec.com/)                                    | палитры и пиксельные референсы                     | **[Free/REF]**                                                                                      | **[REF/MANUAL]**               |
| [Game-icons.net](https://game-icons.net/)                        | SVG-иконки предметов/способностей                  | **[CC-BY 3.0]**                                                                                     | **[MANUAL]**                   |
| [The Spriters Resource](https://www.spriters-resource.com/)      | спрайты/UI из игр (если понадобится)               | **[User-Approved/License-Review]** — рипы, права у правообладателей; только по решению пользователя | **[MANUAL]**                   |
| [LPC Collection](https://opengameart.org/content/lpc-collection) | тайлсеты/персонажи                                 | **[CC-BY-SA]/[GPL]** — несовместимо с текущим allowlist                                             | **[LICENSE-REVIEW]**           |

**Бесплатные инструменты:** LibreSprite (open-source), Pixelorama (open-source), Piskel (open-source), Krita, GIMP, Inkscape, Penpot. Платный Aseprite — опционален, есть fallback на процедурные спрайты.

## 9. PBR-текстуры, материалы, окружение, деколи

| Источник                                            | Что брать                          | Лицензия                       | Доступ                      |
| --------------------------------------------------- | ---------------------------------- | ------------------------------ | --------------------------- |
| [Poly Haven](https://polyhaven.com/)                | текстуры/материалы/HDRI/модели     | **[CC0]**                      | **[AUTO]** — уже в broker   |
| [ambientCG](https://ambientcg.com/)                 | PBR-материалы                      | **[CC0]**                      | **[AUTO]** — уже в broker   |
| [Kenney](https://kenney.nl/)                        | тайлы/текстуры в паках             | **[CC0]**                      | **[AUTO]**                  |
| [cgbookcase](https://www.cgbookcase.com/)           | PBR-текстуры                       | **[CC0 — проверить страницу]** | **[MANUAL/LICENSE-REVIEW]** |
| [ShareTextures](https://www.sharetextures.com/)     | PBR-текстуры                       | **[CC0 — проверить условия]**  | **[MANUAL/LICENSE-REVIEW]** |
| [3DTextures.me](https://3dtextures.me/)             | PBR-текстуры                       | **[CC0 — проверить условия]**  | **[MANUAL/LICENSE-REVIEW]** |
| [OpenGameArt → Textures](https://opengameart.org/)  | тайлы, фоны, текстуры              | **[CC0]/[CC-BY]**              | **[MANUAL]**                |
| [Wikimedia Commons](https://commons.wikimedia.org/) | public domain/CC текстуры/паттерны | проверять файл                 | **[MANUAL]**                |
| [NASA Image Library](https://images.nasa.gov/)      | космос, планеты, облака            | **[PD]**                       | **[MANUAL]**                |

Процедурные текстуры (noise, gradient, decals, particle sprites) генерировать локально — отдельный будущий `generate-textures` пайплайн.

## 10. Бесплатные инструменты (не ассеты)

- **Аудио:** Audacity (установлен на ПК), jsfxr/Bfxr/ChipTone, LMMS; `ffmpeg`/`sox` — опционально, проверить установку.
- **3D/шейдеры:** Blender (GPL), Sculpta (GPL-3.0), Khronos glTF-Transform/Validator, Draco/meshopt, Basis Universal/KTX2.
- **2D/UI:** Krita, GIMP, Inkscape, LibreSprite/Pixelorama/Piskel, Penpot, Figma free tier.
- **Изображения:** ImageMagick/libvips, pngquant, oxipng.
- **Unity-специфика:** URP Shader Graph, ProBuilder, Aseprite Importer (если подключен), TMP Font Asset Creator.
- **Three.js-специфика:** Three.js Editor/examples, `@font-face`/Fontsource, Vite asset pipeline.

## Что уже автоматизировано, а что пока вручную

- **Уже есть:** Poly Haven (models/HDRI/textures), ambientCG (materials), Kenney (search + signed ZIP + `pack`), Sketchfab (token-gated CC0), общий manifest/license/visual QA, генераторы спрайтов и SFX, kind `font`/`icon`/`ui`, production-гейт и UI-контракт `check-ui-contract.mjs`.
- **Можно быстро подключить:** Kenney Audio/UI/2D/3D pack индексацию; GitHub raw/npm для Lucide/Tabler/Heroicons/Google Fonts; Freesound API (отдельный токен); glTF Sample Assets/Quaternius/KayKit при появлении API/архивов.
- **Пока вручную:** OpenGameArt, itch.io, Wikimedia, музеи, Game-icons, Godot Shaders, Shadertoy-референсы, The Sounds Resource (только с разрешения пользователя).
- **Озвучка/диалоги:** не покрываются и не добавляются.
