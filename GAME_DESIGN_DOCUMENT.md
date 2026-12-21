# Game Design Document: **UNDERMINE**

## 1. Overview
- **Genre:** First-person 3D structural demolition / physics puzzle-sandbox
- **Platform:** Static web app (Vite + TypeScript + Three.js + Rapier3D-compat WASM). Zero backend; deployable to GitHub Pages, Netlify, or Cloudflare Pages (`base: './'`).
- **Player Fantasy:** You are a demolition operator (only your rotary hammer drill is visible). You carve into concrete, sandstone, stone, and rebar-reinforced structures until load-bearing substrate fails—watching massive arches, slabs, and towers crack, detach, and crash down.
- **Core Loop:** Inspect structure & goals → read load paths → bore into weak substrate/bases → hear/see stress telegraph → trigger cascading detachment → collect goal medals → launch a new seed or retry for a higher score.

## 2. Visuals, Audio & Tooling Integration
- **Models (`https://github.com/mfranzon/render` — `build123d` CAD):**
  - **First-person Drill (non-destructible CAD GLBs):** `drill_body.glb`, `drill_chuck.glb`, `drill_bit.glb` — animated with spin, axial hammer reciprocation, recoil, LED worklight, and material-reactive spark/dust emitter.
  - **Modular Structural Kitbash Library (build-time voxelized):** Author parametric CAD modules (`pillar_square`, `pillar_fluted`, `arch_span`, `beam_lintel`, `slab_ribbed`, `wall_opening`, `buttress`, `keystone_cap`, `bunker_panel`, `quarry_pier`). Export as `.stl`/`.glb` and **voxelize at build time** into solid, watertight `.voxbin` voxel stamps with interior material hints.
- **Audio (`https://github.com/uilianks/chirp` — build-time synthesis):**
  - Author `tools/audio/undermine.cx.js` and compile via Node (`>=22.18`) + `ffmpeg` to `public/audio/`.
  - **Loops:** drill idle motor, drill load grind (pitch/filter modulated in Web Audio by material hardness), quarry wind ambience, low industrial groove music.
  - **Audio sprite + JSON:** chip/crumble impacts (concrete, sandstone, stone), metallic rebar *ting*/sparks, structural stress creak/crack warning, heavy collapse thud, rubble cascade hits, burst blast, goal-complete chime, UI clicks.
- **Lighting & Palette:** Crisp sunlit brutalist quarry sky, warm directional sun with soft shadows, subtle atmospheric haze, and **baked per-vertex voxel ambient occlusion** so deep bore holes and overhangs read clearly.

## 3. Volumetric Voxel Engine & Materials
- **Scale & Grid:** `0.15 m` voxel size; world grid up to `96 × 72 × 96` (per-level cropped to fit generated structure). Data stored in flat typed arrays: `material: Uint8Array` and `hp: Uint8Array` (for crack darkening/chipping feedback).
- **Meshing:** `16×16×16` chunked **greedy mesher** with per-vertex AO, face-normal shading, and dirty-chunk-only rebuilds.
- **Materials:**

| ID | Material | Drill Speed / HP | Visual / Audio Behavior |
|---|---|---|---|
| `0` | Air | — | Empty |
| `1` | Bedrock | Indestructible | Dark basalt anchor layer at `y = 0..1` |
| `2` | Sandstone | Fast (low HP) | Warm tan, heavy dust puffs, crumbly low audio |
| `3` | Concrete | Medium | Brutalist gray, angular chips, gritty grind |
| `4` | Stone | Slow (high HP) | Slate blue-gray, sharp flakes, heavy crunch |
| `5` | Rebar | Very slow (very high HP) | Exposed metallic rod inside concrete; bright sparks + high metallic ping |
| `6` | Keystone / Core | Medium | Hazard amber/orange marker blocks used for target goals |

## 4. Structural Detachment & Physics
- **Connectivity Solver:** Runs whenever a voxel breaks (BFS/flood-fill seeded from grounded `bedrock` voxels using typed-array queue — target `< 2 ms`).
- **Substrate Stress / Bottleneck Rule (avoids 1-voxel pixel hunting):**
  - For each connected region above a minimum height, compute its **minimum horizontal support cross-section** relative to supported mass (weighted by material density).
  - If support ratio drops below threshold (`SUPPORT_RATIO_MIN`), trigger a **0.4 s stress telegraph**: creaking audio, localized dust fall, amber crack flash → automatically fracture the weakest neck voxels and detach the upper cluster.
- **Dynamic Rigid Bodies (`@dimforge/rapier3d-compat`):**
  - Detached clusters are greedily boxed into compound colliders (capped for performance) with mass derived from voxel count/density.
  - Clusters tumble, collide with terrain and other debris, and **shatter into smaller chunks / instanced rubble** when impact impulse exceeds material strength.
  - Count detached mass toward level progress once it drops below height threshold or leaves its anchored volume (with a settle timer to avoid double counting).

## 5. Procedural Level Generation & Replayability
Every level combines an **Archetype Blueprint** + **Seeded PRNG (`mulberry32`)** + **Voxelized CAD Modules**. Seeds are human-readable (e.g., `ARCH-4821`) and shareable via `?seed=...` URL query parameter.

### Archetypes (4 Stages, Infinite Seeds)
1. **Concrete Archway (`ARCH`):** 1–2 stacked/paired spans; randomized bay width, arch height, pier thickness, sandstone vs. concrete strata, optional buttresses, and a highlighted **Keystone Core** at the apex.
2. **Pillared Pavilion (`PAVILION`):** `2×2` to `3×3` grid of columns carrying 1–2 heavy ribbed slabs; randomized column heights, missing/offset bays, weathered base notches, and optional rooftop core blocks.
3. **Reinforced Bunker (`BUNKER`):** Box/L-shaped brutalist shell with randomized doorway/window cutouts, interior partitions, **procedural rebar rib cages** embedded inside concrete walls (encouraging bypass drilling), and a sloped roof slab.
4. **Quarry Bridge (`BRIDGE`):** Elevated multi-pier stone viaduct with 2–4 spans; randomized pier depths, stone/concrete layering, diagonal cross-braces, and asymmetrical weak-stone strata seams.

### Procedural Variation Knobs (per seed)
- Geometry: bay count, height, span width, pier taper, slab thickness, offset/asymmetry, cutout placement.
- Material layering: interior strata bands (soft sandstone seams inside hard stone/concrete), weathering/erosion noise on exterior faces, rebar cage frequency and orientation.
- Anchor layout: bedrock foundation plinths + optional buried rubble mounds around the base.

### Generation Invariants (Mandatory Validator)
Before starting a generated level, run a deterministic validation check (re-roll/patch up to 10× if failed):
1. **Initial Stability:** 100% of structural voxels are connected to `bedrock` and exceed `SUPPORT_RATIO_MIN` at `t = 0` (no accidental instant collapse).
2. **Reachability:** Every critical load-bearing zone has reachable drillable voxels within player jump/stand reach from the yard floor.
3. **No Softlock:** Destructible path exists around or through rebar to disconnect the target mass.
4. **Performance Cap:** Active voxel count stays within budget (e.g., ≤ 80,000 solid voxels).

## 6. Per-Level Goals & Progression
Each generated seed derives **3 fair, measurable stars** from its actual generated voxel metrics:
- **★ Primary Goal (Required to Clear):**
  - *Either* **Collapse ≥ X%** of structural mass (typically 60–75%), *or* **Drop the Core(s)** (all amber Keystone/Core blocks detached and brought below `y = 2.5 m`).
- **★★ Bonus Goal — Surgical Undermine (Efficiency):**
  - Clear the primary goal while **directly drilling ≤ Y voxels** (computed as ~8–18% of total target mass, calibrated per archetype) — rewards smart substrate removal over brute-force chewing.
- **★★★ Bonus Goal — Dynamic Challenge (1 picked by seed):**
  - **Mega-Drop:** Detach ≥ K voxels in a single fracture event.
  - **Speed Shift:** Clear the primary goal within T seconds.
  - **Chain Reaction:** Trigger ≥ 2 detachments within 3 seconds.

### Replayability & Persistence (`localStorage`)
- **Seed Controls:** `Next Seed`, `Retry Seed`, manual seed input, and archetype selector.
- **Best Records:** Best time, fewest drilled voxels, largest single drop, and stars earned stored per `archetype:seed` (plus total stars across all runs).
- **No fail-state frustration:** Pure demolition flow; optional toggle for "Rubble Knockback" (falling chunks gently push the player if standing right underneath).

## 7. Controls, HUD & Game Feel
- **Controls:** `WASD` move, `Mouse` look (pointer lock), `Space` jump, `Shift` sprint, `LMB` (hold) continuous hammer drill, `RMB` / `E` heavy wide-bore burst (short cooldown, great for snapping stressed necks), `R` reset current seed, `N` new seed, `M` mute.
- **Minimal HUD:** Dynamic crosshair (material ring color + hit pulse), current material badge, 3-goal tracker (compact top-right checklist with live counters), `% Collapsed` bar, `Drilled` budget counter, seed code, burst cooldown arc, and crisp pause/stage-select/victory overlay.
- **Juice:** Micro camera shake on drilling + big rumble shake + 40 ms hitstop on major detachments, instanced debris cubes, rising dust clouds, rebar spark streaks, dynamic stress crack flash.

## 8. Architecture & File Layout
```text
/
├── index.html
├── vite.config.ts                 # base: './' for static hosting
├── package.json
├── public/
│   ├── models/                    # drill_*.glb + manifest
│   ├── voxels/                    # pre-voxelized CAD module .voxbin + catalog.json
│   └── audio/                     # sprite.ogg, sprite.json, loops (.ogg)
├── tools/
│   ├── models/                    # build123d scripts using mfranzon/render + stl_to_voxbin.py
│   └── audio/                     # undermine.cx.js + build script calling uilianks/chirp
└── src/
    ├── main.ts
    ├── core/                      # rng.ts, constants.ts, materials.ts, storage.ts, events.ts
    ├── voxel/                     # voxelGrid.ts, greedyMesher.ts, voxbinLoader.ts, voxelRaycast.ts
    ├── physics/                   # connectivity.ts, detachment.ts, rapierWorld.ts, debrisBody.ts
    ├── procgen/                   # archetypes/*.ts, assembler.ts, validator.ts, goals.ts
    ├── player/                    # fpsController.ts, drillViewmodel.ts, drillActions.ts
    ├── fx/                        # particles.ts, sparks.ts, cameraShake.ts
    ├── audio/                     # audioManager.ts (Web Audio loops + sprite + material modulation)
    ├── ui/                        # hud.ts, overlay.ts, seedControls.ts
    └── game/                      # gameEngine.ts, sceneSetup.ts, levelSession.ts
```

## 9. Acceptance Criteria
1. `npm run build` outputs a pure static `dist/` folder with relative asset paths (`base: './'`).
2. Drill GLBs generated via `mfranzon/render` (`build123d`) load cleanly with independently spinning/hammering bit.
3. Structural modules generated via `mfranzon/render` are voxelized into solid `.voxbin` stamps (no hollow shells) and assembled into playable levels by the seeded generator.
4. All audio loops and SFX are compiled from `.cx.js` via `uilianks/chirp` and play cleanly after first user gesture with dynamic material pitch/filter changes.
5. Undercutting any generated structure triggers stress telegraph → detachment → Rapier3D rigid-body tumble & impact shatter.
6. Validation guarantees every tested seed (test ≥ 50 seeds per archetype in headless Node unit tests) is initially stable, reachable, and within voxel budget.
7. Zero console errors or uncaught exceptions in browser playthrough; playable FPS in a desktop browser.

---

# Campaign Update (v2)

## 10. Structures v2 — Blueprints, Variants & Armor
Every structure is built from a **blueprint** = `archetype` + `variant` + `armor` + `seed`.
Free play rolls variant/armor from the seed; campaign missions pin them (`ArchetypeBuildOptions`).

| Archetype | Variants | Demolition lesson |
|---|---|---|
| `ARCH` | single · paired · stacked | Keystones and piers |
| `PAVILION` | colonnade · temple · rotunda | Column grids, slab drops |
| `BUNKER` | rectangular · l_shape · citadel_slab | Bypassing rebar cages |
| `BRIDGE` | viaduct · fortified · aqueduct | Pier-by-pier chain reactions |
| `TOWER` | campanile · spire · silo | Tall masonry, cantilevers |
| `FORTRESS` | gatehouse · keep · redoubt | Layered armored works |
| `WATERTOWER` | fourleg · stem · standpipe | Top-heavy mass on slender legs |
| `CHIMNEY` | stack · twin · kiln | Notch-and-fell a tall stack |
| `HIGHRISE` | office · carpark · podium | Progressive floor-by-floor collapse |
| `DAM` | buttress · arch · spillway | Wide walls, buttress removal |
| `VAULT` | strongroom · reactor · magazine | Armored shells, C4 breaching |
| `COOLER` | hyperboloid · twin · forced | Thin shells on leg rings |

**Armor levels** (Armored Steel is *drill-proof* — see §11):
- `none` — no Armored Steel. Used before the player owns C4.
- `light` — armored collars/bands that can be bypassed with the drill; C4 is a shortcut.
- `heavy` — primary load-path members carry Armored Steel spines/jackets. The structure
  cannot be brought down without C4. Free play never rolls `heavy`.

**Regions:** builders may report semantic `LevelRegion`s (voxel AABBs): `preserve` (an annex,
pump house, second span… that a mission may ask to keep standing) and `target`.

## 11. C4 v2 — A Scarce, Decisive Tool
C4 is no longer a recharging "bigger burst". It is the **only** way through Armored Steel and a
**limited per-level loadout** the player has to plan around.

- **Loadout:** each campaign mission issues a fixed number of charges (`LevelLoadout.c4Charges`),
  no recharge. Free play keeps a recharging pack once C4 is unlocked.
- **Armored Steel is drill-proof and burst-proof.** Drill/Burst only spark on it; the HUD says
  `ARMORED · C4 ONLY`. In the stress model a steel voxel is worth ~10 concrete voxels, so steel
  spines keep a structure up after all the concrete around them is gone; they only shear when
  overloaded — i.e. once enough sibling spines have been blasted. Finding the minimum set of
  spines to cut is the C4 puzzle.
- **Blast model:** an inner *breach* radius destroys everything (including Armored Steel);
  an outer *shock* shell cracks/weakens ordinary materials with distance falloff.
- **Sequenced detonation:** charges fire in the order they were planted, a beat apart, so the
  player choreographs a collapse (and can earn Chain Reaction).
- **Blast is not drilling:** voxels removed by C4 count toward collapse %, never toward the
  Surgical drill budget. Charges *used* are tracked for `charge_limit` goals.
- **Readability:** planted charges show their breach radius; the HUD shows charge pips
  (ready / planted / spent).
- **Upgrades:** *Shaped C4* → +1 charge in every loadout and a larger breach radius.
  *Tectonic Resonator* → larger shock shell.

## 12. Campaign Structure
Five **Acts** (sites), each with five missions and a finale (30 missions). Each mission is authored:
title, site, briefing, pinned blueprint, loadout, three authored objectives, optional tool reward.
- Missions unlock in order inside an act; the finale needs **8★** from the act's first five missions;
  clearing a finale opens the next act.
- Tools are **awarded by missions** (not by a star grind) so the next mission can teach them.
- New objective types: `charge_limit` (clear with ≤ N charges), `preserve` (keep ≥ X% of a marked
  sub-structure standing), `no_burst`.

## 13. Campaign Missions (authored)
Legend — **P**: primary objective (clears the mission, ★). **★★ / ★★★**: bonus objectives.
`C4 n` = charges issued (Shaped C4 adds one). Armor `–` = none. Numeric targets (drill budgets,
mega-drop sizes, par times) are calibrated per mission from the generated structure and proven
reachable by the headless solvability test (`npm run test:campaign`). Each mission pins its blueprint
seed in `src/campaign/missions.ts`; "Drop the … cores" clears at 85% of the core voxels dropped.
Preserve (n%) = keep n% of the named building's voxels standing until the primary objective clears.

### Act I — Ridgeline Quarry · *"Learn the rock."*
Tools: drill + burst. No steel anywhere.

| # | Mission | Blueprint | C4 | P | ★★ | ★★★ | Reward |
|---|---|---|---|---|---|---|---|
| 1 | First Cut | ARCH single – | – | Drop the keystone | Surgical | Par time | |
| 2 | Twin Spans | ARCH paired – | – | Collapse 60% | Surgical | Mega-drop | |
| 3 | The Colonnade | PAVILION colonnade – | – | Collapse 65% | Surgical | Mega-drop | **Carbide Bit** |
| 4 | High Water | WATERTOWER fourleg – | – | Drop the tank cores | Preserve the Pump House (85%) | Surgical | |
| 5 | Stacked Deck | ARCH stacked – | – | Collapse 70% | No burst | Par time | |
| 6 | **Quarry Temple** (finale) | PAVILION temple – | – | Collapse 70% | Surgical | Mega-drop | **Load Scanner** |

### Act II — The Old Waterworks · *"Tall things fall."*
Rebar appears; the scanner finds the soft seams.

| # | Mission | Blueprint | C4 | P | ★★ | ★★★ | Reward |
|---|---|---|---|---|---|---|---|
| 1 | Soft Seams | BRIDGE aqueduct – | – | Collapse 60% | Surgical (tight) | Mega-drop | |
| 2 | The Old Stack | CHIMNEY stack – | – | Drop the cap cores | Preserve the Workshop (85%) | Mega-drop | |
| 3 | Bell Tower | TOWER campanile – | – | Drop the cores | Surgical | Par time | **Seismic Charge** |
| 4 | The Mushroom | WATERTOWER stem – | – | Collapse 65% | No burst | Mega-drop | |
| 5 | Buttress Line | DAM buttress – | – | Collapse 60% | Preserve the Powerhouse (85%) | Chain ×3 | |
| 6 | **Gorge Viaduct** (finale) | BRIDGE viaduct – | – | Collapse 70% | Surgical | Chain ×3 | **C4 Demolition Pack** |

### Act III — The Ironworks · *"Steel doesn't drill."*
C4 arrives. Light armor can still be bypassed; heavy armor cannot.

| # | Mission | Blueprint | C4 | P | ★★ | ★★★ | Reward |
|---|---|---|---|---|---|---|---|
| 1 | Blast Door | VAULT strongroom light | 3 | Drop the bullion cores | ≤ 1 charge | Surgical | |
| 2 | Rebar Cage | BUNKER rectangular light | 2 | Collapse 60% | Surgical | Par time | |
| 3 | Spine | WATERTOWER standpipe heavy | 4 | Drop the tank cores | ≤ 3 charges | Mega-drop | **Overdrive Hammer** |
| 4 | Twin Stacks | CHIMNEY twin light | 2 | Drop the east stack cores | Preserve the West Stack (90%) | ≤ 1 charge | |
| 5 | Parking Level | HIGHRISE carpark heavy | 5 | Collapse 80% | ≤ 4 charges | Chain ×3 | |
| 6 | **Kiln No. 4** (finale) | CHIMNEY kiln heavy | 4 | Collapse 65% | ≤ 2 charges | Par time | **Shaped C4** |

### Act IV — Harbor Citadel · *"Combined arms."*

| # | Mission | Blueprint | C4 | P | ★★ | ★★★ | Reward |
|---|---|---|---|---|---|---|---|
| 1 | Iron Gatehouse | FORTRESS gatehouse light | 3 | Collapse 55% | Surgical | ≤ 2 charges | |
| 2 | Powder Magazine | VAULT magazine heavy | 4 | Drop the cores | ≤ 3 charges | Chain ×3 | |
| 3 | Spillway | DAM spillway heavy | 4 | Collapse 60% | No burst | Mega-drop | |
| 4 | Draft Cells | COOLER forced light | 2 | Drop the fan cores | Surgical | Par time | |
| 5 | Citadel Slab | BUNKER citadel_slab heavy | 3 | Collapse 60% | ≤ 2 charges | Mega-drop | |
| 6 | **Bastion Keep** (finale) | FORTRESS keep heavy | 5 | Drop the cores | ≤ 3 charges | Par time | **Tectonic Resonator** |

### Act V — Meridian Power Station · *"Showpieces."*

| # | Mission | Blueprint | C4 | P | ★★ | ★★★ | Reward |
|---|---|---|---|---|---|---|---|
| 1 | Office Block | HIGHRISE office heavy | 5 | Collapse 65% | Preserve the Lobby Pavilion (85%) | ≤ 4 charges | |
| 2 | Arch Dam | DAM arch heavy | 4 | Collapse 60% | ≤ 3 charges | Mega-drop | |
| 3 | Twin Coolers | COOLER twin heavy | 4 | Drop Tower A's cores | Preserve Tower B (90%) | ≤ 3 charges | |
| 4 | Containment | VAULT reactor heavy | 4 | Drop the core vessel | ≤ 3 charges | Par time | |
| 5 | Podium Tower | HIGHRISE podium heavy | 5 | Collapse 65% | ≤ 4 charges | Surgical | |
| 6 | **The Hyperboloid** (finale) | COOLER hyperboloid heavy | 5 | Collapse 70% | ≤ 3 charges | Mega-drop | Master Demolitionist rank |

### Progression rules
- Inside an act, mission *n* unlocks when mission *n−1* is cleared. The finale additionally needs
  **8★** from the act's first five missions. Clearing a finale unlocks the next act.
- Tool rewards are granted on first clear of the rewarding mission and are permanent. The
  **C4 Demolition Pack** upgrade enables the recharging pack in Free Play; in missions the issued
  loadout always decides how many charges are available.
- Ranks by total campaign stars: Apprentice (0) · Driller (15) · Blaster (35) · Foreman (55) ·
  Engineer (75) · Master Demolitionist (90 = all stars).
- Legacy saves: stars earned on the old seed contracts grandfather the upgrades they had already
  unlocked; campaign missions start fresh.
- Free Play keeps the seeded sandbox with all twelve archetypes and seed-derived objectives.
