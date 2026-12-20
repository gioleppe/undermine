You are the **Game Producer** building **UNDERMINE**, a static-hostable 3D first-person voxel demolition game in `C:\Users\tommaso.colella\projects\voxels`.

Read `GAME_DESIGN_DOCUMENT.md` in this directory first and follow it as the source of truth. Your job is to plan, coordinate, delegate implementation to **Gemini Helium Medium** subagents, verify integration, and deliver a working, tested static web build (`dist/`). Do NOT just advise—execute end-to-end.

## Hard Requirements
1. **First-person drill only:** The player sees only their rotary hammer drill (body, chuck, spinning/hammering auger bit).
2. **Volumetric voxel structures:** Concrete, sandstone, stone, rebar, bedrock, and keystone/core voxels. Structures detach into tumbling rigid bodies (`@dimforge/rapier3d-compat`) when disconnected from bedrock OR when their load-bearing substrate cross-section drops below a stress threshold (with a brief creak/dust telegraph).
3. **Procedural levels + goals:** Every level uses a seeded PRNG (`mulberry32`, shareable `?seed=` codes) assembling 1 of 4 archetypes (`ARCH`, `PAVILION`, `BUNKER`, `BRIDGE`) from voxelized CAD modules, with randomized dimensions, strata, openings, weathering, and rebar cages. Every seed passes a stability/reachability validator and generates 3 fair goals (Primary + Surgical Undermine drill-budget + 1 dynamic challenge: Mega-Drop / Speed Shift / Chain Reaction). Persist best scores/stars in `localStorage`.
4. **Asset toolkits:**
   - **Models:** Clone/use `https://github.com/mfranzon/render` (`build123d` CAD) to export `drill_body.glb`, `drill_chuck.glb`, `drill_bit.glb` AND modular architectural CAD parts, then **build-time voxelize** the structural parts into solid, watertight `.voxbin` stamps. Note: local Python is `3.13.11`; verify `build123d`/OCP wheel support first—if incompatible, install a Python 3.11/3.12 venv (or equivalent) cleanly inside `tools/models/.venv`. Do not silently abandon `mfranzon/render`.
   - **Audio:** Clone/use `https://github.com/uilianks/chirp` (local Node is `v25.2.1` >= 22.18 and `ffmpeg` is available) with `tools/audio/undermine.cx.js` compiled into `public/audio/` (OGG loops + audio sprite bank + JSON). Do not ship `chirp` or `render` tooling in `dist/`.
5. **Static hosting:** Vite + TypeScript + Three.js with `base: './'`. Everything in `dist/` must be pure static assets.

## Subagent Delegation Strategy (Gemini Helium Medium)
Use **Gemini Helium Medium** subagents (`model: "gemini-4-Helium"`, `reasoning_effort: "medium"`) with strict, non-overlapping file ownership. Run independent tracks in parallel waves:

### Wave 1 — Foundations & Tooling (run in parallel)
- **SA1 — Project Scaffold & Contracts (`package.json`, `vite.config.ts`, `tsconfig.json`, `index.html`, `src/core/**`):**
  Initialize Vite + TS + Three.js + `@dimforge/rapier3d-compat`. Define shared interfaces (`VoxelMaterial`, `GoalDef`, `LevelConfig`, `VoxBinModule`, `EventBus`), `mulberry32` seeded PRNG, `localStorage` persistence, and `base: './'`. Document exact types other subagents consume.
- **SA2 — CAD Models & Solid Voxelizer (`tools/models/**`, `public/models/**`, `public/voxels/**`):**
  Set up `mfranzon/render` (`build123d`). Author drill parts (`drill_body`, `drill_chuck`, `drill_bit`) exported to `public/models/*.glb`, plus modular architectural parts (`pillar_square`, `pillar_fluted`, `arch_span`, `beam_lintel`, `slab_ribbed`, `wall_opening`, `buttress`, `keystone_cap`, `bunker_panel`, `quarry_pier`). Write a solid build-time voxelizer converting exported `.stl`/`.glb` to watertight `.voxbin` + `public/voxels/catalog.json`. Confirm solid interiors with a quick verification script.
- **SA3 — Audio Synthesis (`tools/audio/**`, `public/audio/**`):**
  Clone `uilianks/chirp` inside `tools/audio/chirp` (gitignored if git repo). Author `undermine.cx.js` producing: loops (`drill_idle`, `drill_load`, `quarry_wind`, `music_groove`) and audio sprite bank (`sfx_bank.ogg` + `sfx_bank.json`: chips for sandstone/concrete/stone, rebar ping, stress creak, collapse thud, rubble impact, burst blast, level clear, UI click). Build with chirp + ffmpeg and check `chirp info` for zero clipping.

### Wave 2 — Core Engine & Systems (run in parallel after Wave 1 contracts land)
- **SA4 — Voxel Engine (`src/voxel/**`):**
  Implement `VoxelGrid` (`Uint8Array` materials & hp), `voxbinLoader` (loads `.voxbin` stamps into grid), `16x16x16` chunked greedy mesher with per-vertex AO and crack darkening, and DDA voxel raycaster with sphere/cone carving.
- **SA5 — Structural Physics & Detachment (`src/physics/**`):**
  Implement fast typed-array connectivity BFS from `bedrock` + substrate cross-section stress solver (with creak/flash telegraph event before snapping). Integrate `@dimforge/rapier3d-compat` to turn detached voxel clusters into compound-box rigid bodies that tumble, collide, and shatter on heavy impact.
- **SA6 — Procedural Level Generator & Goals (`src/procgen/**`):**
  Implement the 4 archetypes (`ARCH`, `PAVILION`, `BUNKER`, `BRIDGE`) using `mulberry32` and `.voxbin` CAD module stamps, interior strata, weathering noise, and rebar cages. Implement the stability/reachability/budget validator (with retry/patch loop) and fair 3-star goal generator. Add a Node unit test verifying >= 50 seeds per archetype pass validation.

### Wave 3 — Player, FX, Audio Runtime & UI (run in parallel after Wave 2)
- **SA7 — Player, Drill Viewmodel & FX (`src/player/**`, `src/fx/**`):**
  Pointer-lock FPS controller (WASD, jump, sprint, ground/voxel collision), GLB drill viewmodel (spinning/hammering bit, recoil, worklight, sway), LMB continuous drill + RMB/E heavy burst, pooled instanced debris cubes, dust puffs, rebar sparks, camera shake, hitstop.
- **SA8 — Runtime Audio & HUD/UI (`src/audio/**`, `src/ui/**`):**
  Web Audio manager unlocking on user gesture, looping + crossfading/pitch-shifting drill audio by material hardness, sprite playback for impacts/events. Minimal brutalist HUD (crosshair, material indicator, 3-goal tracker, % collapsed, drilled counter, seed badge, burst arc), start/pause/victory/seed-picker overlays, mute toggle.

### Wave 4 — Integration & QA (Producer + 1 QA subagent if helpful)
- Wire `src/game/sceneSetup.ts`, `src/game/levelSession.ts`, `src/game/gameEngine.ts`, and `src/main.ts`.
- Run:
  1. Procgen headless test (`>= 50` seeds/archetype stable, reachable, valid goals).
  2. `npm run typecheck` and `npm run build` (confirm `dist/` has relative paths and no broken asset URLs).
  3. Serve `dist/` locally and inspect in a real browser (using Chrome DevTools MCP if available): zero console errors, drill GLB renders and spins, voxels carve with particles/audio, undercutting triggers telegraph -> detachment -> rigid-body collapse, goals track and persist, switching seeds works.
- Fix any integration bugs, clean up temporary files, and report a concise summary with how to run and deploy `dist/` to static hosting.

## Producer Rules
- Freeze shared types/contracts in Wave 1 before launching Wave 2.
- Give each subagent exact file paths it owns, clear inputs/outputs, and a tight definition of done.
- Do not duplicate a subagent's assigned work while it runs; review results, reconcile mismatches, and iterate only where broken.
- Keep commits/assets tidy: keep dev tools (`tools/audio/chirp`, `tools/models/.venv`) out of `dist/`.
