import type { ArchetypeId, ArmorLevel } from '../core/types';
import type { UpgradeId } from '../core/progression';

/**
 * Authored campaign content (GAME_DESIGN_DOCUMENT.md §12–13): 5 acts × 6 missions.
 *
 * Objectives are authored as *intent + difficulty* (`ObjectiveSpec`) and resolved into
 * concrete `GoalDef`s against the generated level by `resolveMissionGoals` (objectives.ts).
 * Every number here is proven attainable by `npm run test:campaign`.
 */

export type ActId = 'act1' | 'act2' | 'act3' | 'act4' | 'act5';

export interface ActDef {
  id: ActId;
  /** 1-based act number. */
  index: number;
  name: string;
  tagline: string;
  /** Short site description for the act card. */
  site: string;
}

/** Primary objectives (★, clears the mission). */
export type PrimaryObjectiveSpec =
  /** Collapse at least `pct`% of the structure. */
  | { type: 'collapse_percent'; pct: number }
  /** Drop ≥ 85% of the Keystone cores (`label` names them, e.g. "Drop the tank cores"). */
  | { type: 'drop_cores'; label?: string };

/** Bonus objectives (★★ / ★★★). */
export type BonusObjectiveSpec =
  /** Drill budget = `ratio` × structural voxels (rounded to 10). */
  | { type: 'surgical_drill'; ratio: number }
  /** Single-detachment target = `ratio` × structural voxels (rounded to 25). */
  | { type: 'mega_drop'; ratio: number }
  /** Par time. */
  | { type: 'speed_shift'; seconds: number }
  /** ≥ `count` detachments within 3 s. */
  | { type: 'chain_reaction'; count: number }
  /** Clear having detonated at most `max` C4 charges. */
  | { type: 'charge_limit'; max: number }
  /** Keep ≥ `minPct`% of region `regionId` (a `preserve` LevelRegion) standing. */
  | { type: 'preserve'; regionId: string; label: string; minPct: number }
  /** Clear without firing the Burst. */
  | { type: 'no_burst' };

export type ObjectiveSpec = PrimaryObjectiveSpec | BonusObjectiveSpec;

export interface MissionBlueprint {
  archetype: ArchetypeId;
  variant: string;
  armor: ArmorLevel;
  /** Seed number (picked by scanning: valid on attempt 1, solvable with margin). */
  seedNum: number;
}

export interface MissionDef {
  /** `a1m1` … `a5m6`. */
  id: string;
  act: ActId;
  /** 1-based act number (same as ACTS[act].index). */
  actIndex: number;
  /** 1-based mission number inside the act; 6 = finale. */
  index: number;
  title: string;
  /** Structure label shown on the card ("Single Arch", "Four-Leg Water Tower"…). */
  structure: string;
  /** Two short sentences, demolition-foreman voice. */
  briefing: string;
  /** One line that teaches the mission's lesson / hints at the smart solution. */
  intel: string;
  blueprint: MissionBlueprint;
  /** C4 charges issued (0 = no C4). Shaped C4 adds +1 to a non-zero loadout. */
  loadout: { c4Charges: number };
  /** [★ primary, ★★ bonus, ★★★ bonus]. */
  objectives: [PrimaryObjectiveSpec, BonusObjectiveSpec, BonusObjectiveSpec];
  /** Tool granted on first clear. */
  reward?: UpgradeId;
  /** Non-tool reward text (e.g. the campaign finale). */
  rewardNote?: string;
  /** true for mission 6 of an act. */
  finale: boolean;
}

export const ACTS: readonly ActDef[] = [
  {
    id: 'act1',
    index: 1,
    name: 'Ridgeline Quarry',
    tagline: 'Learn the rock.',
    site: 'Worked-out sandstone quarry on the ridge. Old masonry, no steel anywhere — just you, the drill and the burst.',
  },
  {
    id: 'act2',
    index: 2,
    name: 'The Old Waterworks',
    tagline: 'Tall things fall.',
    site: 'A Victorian pumping station on the river: aqueducts, stacks and towers. Rebar shows up; the scanner finds the soft seams.',
  },
  {
    id: 'act3',
    index: 3,
    name: 'The Ironworks',
    tagline: "Steel doesn't drill.",
    site: 'A closed steel mill. Armored Steel spines carry the loads — the drill only sparks on them. C4 arrives, a few charges at a time.',
  },
  {
    id: 'act4',
    index: 4,
    name: 'Harbor Citadel',
    tagline: 'Combined arms.',
    site: 'Coastal fortifications and harbor works. Layered armor, tight charge counts: drill what you can, blast only what you must.',
  },
  {
    id: 'act5',
    index: 5,
    name: 'Meridian Power Station',
    tagline: 'Showpieces.',
    site: 'A decommissioned power station on a live site. Big, heavy, armored — and the neighbours have to stay standing.',
  },
];

function m(def: Omit<MissionDef, 'actIndex' | 'finale'>): MissionDef {
  const actIndex = Number(def.act.slice(3));
  return { ...def, actIndex, finale: def.index === 6 };
}

export const MISSIONS: readonly MissionDef[] = [
  // ─── Act I — Ridgeline Quarry ────────────────────────────────────────────
  m({
    id: 'a1m1',
    act: 'act1',
    index: 1,
    title: 'First Cut',
    structure: 'Single Arch',
    briefing:
      'One sandstone arch, two piers, an amber keystone up top. Take the legs out from under it and let the keystone come down to us.',
    intel: 'You never drill the keystone — cut through one pier low down and the whole span drops it for you.',
    blueprint: { archetype: 'ARCH', variant: 'single', armor: 'none', seedNum: 8046 },
    loadout: { c4Charges: 0 },
    objectives: [
      { type: 'drop_cores', label: 'Drop the keystone' },
      { type: 'surgical_drill', ratio: 0.055 },
      { type: 'speed_shift', seconds: 80 },
    ],
  }),
  m({
    id: 'a1m2',
    act: 'act1',
    index: 2,
    title: 'Twin Spans',
    structure: 'Paired Arches',
    briefing:
      'Two spans sharing a middle pier. Bring at least sixty percent of that stone down and keep the drilling tidy.',
    intel: 'The shared middle pier carries both spans — cut it and both arches go at once.',
    blueprint: { archetype: 'ARCH', variant: 'paired', armor: 'none', seedNum: 2626 },
    loadout: { c4Charges: 0 },
    objectives: [
      { type: 'collapse_percent', pct: 60 },
      { type: 'surgical_drill', ratio: 0.037 },
      { type: 'mega_drop', ratio: 0.75 },
    ],
  }),
  m({
    id: 'a1m3',
    act: 'act1',
    index: 3,
    title: 'The Colonnade',
    structure: 'Colonnade Pavilion',
    briefing:
      'A slab roof on a grid of columns. Knock enough of them out and the roof does the rest of the work.',
    intel: 'Columns share the slab: undercut a whole row and the roof drops in one piece.',
    blueprint: { archetype: 'PAVILION', variant: 'colonnade', armor: 'none', seedNum: 6691 },
    loadout: { c4Charges: 0 },
    objectives: [
      { type: 'collapse_percent', pct: 65 },
      { type: 'surgical_drill', ratio: 0.081 },
      { type: 'mega_drop', ratio: 0.54 },
    ],
    reward: 'carbideBit',
  }),
  m({
    id: 'a1m4',
    act: 'act1',
    index: 4,
    title: 'High Water',
    structure: 'Four-Leg Water Tower',
    briefing:
      'Full tank on four skinny legs, and the pump house next door is staying. Drop the tank cores, not the pump house.',
    intel: 'Cut the legs on the far side first so the tank tips away from the pump house.',
    blueprint: { archetype: 'WATERTOWER', variant: 'fourleg', armor: 'none', seedNum: 4252 },
    loadout: { c4Charges: 0 },
    objectives: [
      { type: 'drop_cores', label: 'Drop the tank cores' },
      { type: 'preserve', regionId: 'pumphouse', label: 'Pump House', minPct: 85 },
      { type: 'surgical_drill', ratio: 0.029 },
    ],
  }),
  m({
    id: 'a1m5',
    act: 'act1',
    index: 5,
    title: 'Stacked Deck',
    structure: 'Stacked Arches',
    briefing:
      'Two tiers of arches, the top deck resting on the bottom. No burst on this one, the client wants a clean job.',
    intel: 'Everything above stands on the lower piers — the drill alone is enough if you cut them, not the deck.',
    blueprint: { archetype: 'ARCH', variant: 'stacked', armor: 'none', seedNum: 6420 },
    loadout: { c4Charges: 0 },
    objectives: [
      { type: 'collapse_percent', pct: 70 },
      { type: 'no_burst' },
      { type: 'speed_shift', seconds: 110 },
    ],
  }),
  m({
    id: 'a1m6',
    act: 'act1',
    index: 6,
    title: 'Quarry Temple',
    structure: 'Temple Pavilion',
    briefing:
      'The old quarry temple: heavy pediment, a ring of columns. Bring it down and the ridge is ours.',
    intel: 'Weaken every column, then cut the last ones close together — pediment and roof come down in one piece.',
    blueprint: { archetype: 'PAVILION', variant: 'temple', armor: 'none', seedNum: 6420 },
    loadout: { c4Charges: 0 },
    objectives: [
      { type: 'collapse_percent', pct: 70 },
      { type: 'surgical_drill', ratio: 0.056 },
      { type: 'mega_drop', ratio: 0.75 },
    ],
    reward: 'structuralScanner',
  }),

  // ─── Act II — The Old Waterworks ─────────────────────────────────────────
  m({
    id: 'a2m1',
    act: 'act2',
    index: 1,
    title: 'Soft Seams',
    structure: 'Aqueduct',
    briefing:
      'A brick aqueduct on a row of piers, some of it laid on soft sandstone. Find the soft courses and you barely need to drill.',
    intel: 'Scan [Q]: amber is weak sandstone. Bore the seams, not the brick.',
    blueprint: { archetype: 'BRIDGE', variant: 'aqueduct', armor: 'none', seedNum: 1271 },
    loadout: { c4Charges: 0 },
    objectives: [
      { type: 'collapse_percent', pct: 60 },
      { type: 'surgical_drill', ratio: 0.022 },
      { type: 'mega_drop', ratio: 0.77 },
    ],
  }),
  m({
    id: 'a2m2',
    act: 'act2',
    index: 2,
    title: 'The Old Stack',
    structure: 'Brick Smokestack',
    briefing:
      'Tall brick stack with a cast cap, and the workshop at its foot is listed. Fell the stack away from the workshop.',
    intel: 'Notch-and-fell: cut a wedge on the side facing open ground and the stack falls that way.',
    blueprint: { archetype: 'CHIMNEY', variant: 'stack', armor: 'none', seedNum: 7775 },
    loadout: { c4Charges: 0 },
    objectives: [
      { type: 'drop_cores', label: 'Drop the cap cores' },
      { type: 'preserve', regionId: 'annex', label: 'Workshop', minPct: 85 },
      { type: 'mega_drop', ratio: 0.39 },
    ],
  }),
  m({
    id: 'a2m3',
    act: 'act2',
    index: 3,
    title: 'Bell Tower',
    structure: 'Campanile',
    briefing:
      'The waterworks bell tower, cores hung up in the belfry. Get them on the ground, quick and tidy.',
    intel: 'A tower is only as strong as its base — open all four corners at the same height.',
    blueprint: { archetype: 'TOWER', variant: 'campanile', armor: 'none', seedNum: 1542 },
    loadout: { c4Charges: 0 },
    objectives: [
      { type: 'drop_cores', label: 'Drop the belfry cores' },
      { type: 'surgical_drill', ratio: 0.094 },
      { type: 'speed_shift', seconds: 110 },
    ],
    reward: 'seismicCharge',
  }),
  m({
    id: 'a2m4',
    act: 'act2',
    index: 4,
    title: 'The Mushroom',
    structure: 'Stem Water Tower',
    briefing:
      'Big spheroid tank on one fat stem. No burst — the tank is the hammer, you just pull the nail.',
    intel: 'All that weight sits on one neck: thin the stem evenly and it shears on its own.',
    blueprint: { archetype: 'WATERTOWER', variant: 'stem', armor: 'none', seedNum: 7504 },
    loadout: { c4Charges: 0 },
    objectives: [
      { type: 'collapse_percent', pct: 65 },
      { type: 'no_burst' },
      { type: 'mega_drop', ratio: 0.53 },
    ],
  }),
  m({
    id: 'a2m5',
    act: 'act2',
    index: 5,
    title: 'Buttress Line',
    structure: 'Buttress Dam',
    briefing:
      'Old buttress dam, powerhouse at the toe still running. Take the wall down and keep the powerhouse dry.',
    intel: 'Each buttress holds its own bay — take them out one after another and the wall unzips.',
    blueprint: { archetype: 'DAM', variant: 'buttress', armor: 'none', seedNum: 5607 },
    loadout: { c4Charges: 0 },
    objectives: [
      { type: 'collapse_percent', pct: 60 },
      { type: 'preserve', regionId: 'powerhouse', label: 'Powerhouse', minPct: 85 },
      { type: 'chain_reaction', count: 3 },
    ],
  }),
  m({
    id: 'a2m6',
    act: 'act2',
    index: 6,
    title: 'Gorge Viaduct',
    structure: 'Viaduct',
    briefing:
      'The big viaduct over the gorge, deck on tall piers. Drop the lot and the Ironworks contract is yours.',
    intel: 'Pier by pier: once one goes the deck drags the next one with it.',
    blueprint: { archetype: 'BRIDGE', variant: 'viaduct', armor: 'none', seedNum: 4252 },
    loadout: { c4Charges: 0 },
    objectives: [
      { type: 'collapse_percent', pct: 70 },
      { type: 'surgical_drill', ratio: 0.074 },
      { type: 'chain_reaction', count: 3 },
    ],
    reward: 'c4Charges',
  }),

  // ─── Act III — The Ironworks ─────────────────────────────────────────────
  m({
    id: 'a3m1',
    act: 'act3',
    index: 1,
    title: 'Blast Door',
    structure: 'Raised Strongroom',
    briefing:
      'The old works bank: a steel strongroom up on four concrete pedestals inside the banking hall, bullion cores inside. Three charges; the shell is steel, the pedestals are not.',
    intel: 'Light armor: the drill can go around the steel. C4 is a shortcut, not a requirement.',
    blueprint: { archetype: 'VAULT', variant: 'strongroom', armor: 'light', seedNum: 6420 },
    loadout: { c4Charges: 3 },
    objectives: [
      { type: 'drop_cores', label: 'Drop the bullion cores' },
      { type: 'charge_limit', max: 1 },
      { type: 'surgical_drill', ratio: 0.032 },
    ],
  }),
  m({
    id: 'a3m2',
    act: 'act3',
    index: 2,
    title: 'Rebar Cage',
    structure: 'Rectangular Bunker',
    briefing:
      'Reinforced bunker with steel collars at the corners. Two charges to get through the collars, the drill for everything else.',
    intel: 'Blast the collars, then drill the bare concrete behind them.',
    blueprint: { archetype: 'BUNKER', variant: 'rectangular', armor: 'light', seedNum: 6691 },
    loadout: { c4Charges: 2 },
    objectives: [
      { type: 'collapse_percent', pct: 60 },
      { type: 'surgical_drill', ratio: 0.177 },
      { type: 'speed_shift', seconds: 250 },
    ],
  }),
  m({
    id: 'a3m3',
    act: 'act3',
    index: 3,
    title: 'Spine',
    structure: 'Standpipe Water Tower',
    briefing:
      'Standpipe tower with armored spines in its legs — the drill will only spark. Four charges; make them count.',
    intel: 'Scan for the spines. You do not need all of them: blast enough and the rest shear under the load.',
    blueprint: { archetype: 'WATERTOWER', variant: 'standpipe', armor: 'heavy', seedNum: 7775 },
    loadout: { c4Charges: 4 },
    objectives: [
      { type: 'drop_cores', label: 'Drop the tank cores' },
      { type: 'charge_limit', max: 3 },
      { type: 'mega_drop', ratio: 0.47 },
    ],
    reward: 'overdriveHammer',
  }),
  m({
    id: 'a3m4',
    act: 'act3',
    index: 4,
    title: 'Twin Stacks',
    structure: 'Twin Smokestacks',
    briefing:
      'Two stacks on one duct. East one comes down, west one stays — it is still venting the furnace.',
    intel: 'The duct is slip-jointed: drop the east stack away from the west and the west never feels it.',
    blueprint: { archetype: 'CHIMNEY', variant: 'twin', armor: 'light', seedNum: 8317 },
    loadout: { c4Charges: 2 },
    objectives: [
      { type: 'drop_cores', label: 'Drop the east stack cores' },
      { type: 'preserve', regionId: 'west_stack', label: 'West Stack', minPct: 90 },
      { type: 'charge_limit', max: 1 },
    ],
  }),
  m({
    id: 'a3m5',
    act: 'act3',
    index: 5,
    title: 'Parking Level',
    structure: 'Car Park',
    briefing:
      'Multi-storey car park on armored columns. Five charges; bring the decks down floor on floor.',
    intel: 'Six blade columns carry every deck. Breach enough of them in one sequence and the decks pancake floor on floor.',
    blueprint: { archetype: 'HIGHRISE', variant: 'carpark', armor: 'heavy', seedNum: 8588 },
    loadout: { c4Charges: 5 },
    objectives: [
      { type: 'collapse_percent', pct: 80 },
      { type: 'charge_limit', max: 4 },
      { type: 'chain_reaction', count: 3 },
    ],
  }),
  m({
    id: 'a3m6',
    act: 'act3',
    index: 6,
    title: 'Kiln No. 4',
    structure: 'Kiln Stack',
    briefing:
      'The old kiln house and the stack beside it, steel spines hidden in the stack base. Take it down and the Ironworks is finished.',
    intel: 'The stack stands on its own hollow base, not on the kiln house. Scan the base: one well-placed charge can cut two spines at once.',
    blueprint: { archetype: 'CHIMNEY', variant: 'kiln', armor: 'heavy', seedNum: 4252 },
    loadout: { c4Charges: 4 },
    objectives: [
      { type: 'collapse_percent', pct: 65 },
      { type: 'charge_limit', max: 2 },
      { type: 'speed_shift', seconds: 90 },
    ],
    reward: 'shapedC4',
  }),

  // ─── Act IV — Harbor Citadel ─────────────────────────────────────────────
  m({
    id: 'a4m1',
    act: 'act4',
    index: 1,
    title: 'Iron Gatehouse',
    structure: 'Gatehouse',
    briefing:
      'Gatehouse towers with armored collars, gate passage between. Drill what you can and save your charges.',
    intel: 'The collars only cover part of each tower — find the bare stone under them.',
    blueprint: { archetype: 'FORTRESS', variant: 'gatehouse', armor: 'light', seedNum: 8317 },
    loadout: { c4Charges: 3 },
    objectives: [
      { type: 'collapse_percent', pct: 55 },
      { type: 'surgical_drill', ratio: 0.014 },
      { type: 'charge_limit', max: 2 },
    ],
  }),
  m({
    id: 'a4m2',
    act: 'act4',
    index: 2,
    title: 'Powder Magazine',
    structure: 'Powder Magazine',
    briefing:
      'Vaulted powder magazine, steel ribs in every cell wall. The cores are inside; the ribs are what holds the roof.',
    intel: 'Plant first, detonate together: a sequenced blast drops the cells one after another.',
    blueprint: { archetype: 'VAULT', variant: 'magazine', armor: 'heavy', seedNum: 4252 },
    loadout: { c4Charges: 4 },
    objectives: [
      { type: 'drop_cores', label: 'Drop the magazine cores' },
      { type: 'charge_limit', max: 3 },
      { type: 'chain_reaction', count: 3 },
    ],
  }),
  m({
    id: 'a4m3',
    act: 'act4',
    index: 3,
    title: 'Spillway',
    structure: 'Spillway Dam',
    briefing:
      'Spillway dam with gate piers and a hoist deck, all on armored piers. No burst near the sluice gear.',
    intel: 'The deck ties the piers together — breach the right ones and it drops the whole crest at once.',
    blueprint: { archetype: 'DAM', variant: 'spillway', armor: 'heavy', seedNum: 6149 },
    loadout: { c4Charges: 4 },
    objectives: [
      { type: 'collapse_percent', pct: 60 },
      { type: 'no_burst' },
      { type: 'mega_drop', ratio: 0.49 },
    ],
  }),
  m({
    id: 'a4m4',
    act: 'act4',
    index: 4,
    title: 'Draft Cells',
    structure: 'Forced-Draft Cooler',
    briefing:
      'A block of forced-draft cooling cells, fan cores up on the deck. Light armor only — this is drill work.',
    intel: 'The deck sits on thin leg rows: cut a row clean through rather than nibbling every leg.',
    blueprint: { archetype: 'COOLER', variant: 'forced', armor: 'light', seedNum: 7504 },
    loadout: { c4Charges: 2 },
    objectives: [
      { type: 'drop_cores', label: 'Drop the fan cores' },
      { type: 'surgical_drill', ratio: 0.086 },
      { type: 'speed_shift', seconds: 100 },
    ],
  }),
  m({
    id: 'a4m5',
    act: 'act4',
    index: 5,
    title: 'Citadel Slab',
    structure: 'Citadel Slab Bunker',
    briefing:
      'A thick roof slab on armored walls — the harbor citadel itself. Breach the walls and the slab buries the rest.',
    intel: 'The slab crosses the firing slit on its corner bastions. Scan for the spines — you do not need to cut them all.',
    blueprint: { archetype: 'BUNKER', variant: 'citadel_slab', armor: 'heavy', seedNum: 8588 },
    loadout: { c4Charges: 3 },
    objectives: [
      { type: 'collapse_percent', pct: 60 },
      { type: 'charge_limit', max: 2 },
      { type: 'mega_drop', ratio: 0.53 },
    ],
  }),
  m({
    id: 'a4m6',
    act: 'act4',
    index: 6,
    title: 'Bastion Keep',
    structure: 'Keep',
    briefing:
      'The keep: armored core tower inside a curtain wall. The wall can stay — the cores in the keep cannot.',
    intel: 'Forget the curtain wall. Every charge goes into the keep.',
    blueprint: { archetype: 'FORTRESS', variant: 'keep', armor: 'heavy', seedNum: 2626 },
    loadout: { c4Charges: 5 },
    objectives: [
      { type: 'drop_cores', label: 'Drop the keep cores' },
      { type: 'charge_limit', max: 3 },
      { type: 'speed_shift', seconds: 90 },
    ],
    reward: 'tectonicResonator',
  }),

  // ─── Act V — Meridian Power Station ──────────────────────────────────────
  m({
    id: 'a5m1',
    act: 'act5',
    index: 1,
    title: 'Office Block',
    structure: 'Office Tower',
    briefing:
      'Station office block on an armored frame, the lobby pavilion next door is being kept. Drop the tower, spare the lobby.',
    intel: 'Breach the columns on the far side from the lobby so the tower falls away from it.',
    blueprint: { archetype: 'HIGHRISE', variant: 'office', armor: 'heavy', seedNum: 6691 },
    loadout: { c4Charges: 5 },
    objectives: [
      { type: 'collapse_percent', pct: 65 },
      { type: 'preserve', regionId: 'annex', label: 'Lobby Pavilion', minPct: 85 },
      { type: 'charge_limit', max: 4 },
    ],
  }),
  m({
    id: 'a5m2',
    act: 'act5',
    index: 2,
    title: 'Arch Dam',
    structure: 'Arch Dam',
    briefing:
      'Curved arch dam, the abutments are bedrock and will not move. Everything between them comes down.',
    intel: 'The arch stands on a handful of bearings between the outlets. Breach a run of neighbours and the wall lets go of its abutments.',
    blueprint: { archetype: 'DAM', variant: 'arch', armor: 'heavy', seedNum: 6149 },
    loadout: { c4Charges: 4 },
    objectives: [
      { type: 'collapse_percent', pct: 60 },
      { type: 'charge_limit', max: 3 },
      { type: 'mega_drop', ratio: 0.36 },
    ],
  }),
  m({
    id: 'a5m3',
    act: 'act5',
    index: 3,
    title: 'Twin Coolers',
    structure: 'Twin Cooling Towers',
    briefing:
      'Two cooling towers, A and B. A comes down today; B is going back into service, so not a scratch on it.',
    intel: 'Tower A stands on a leg ring: breach the legs on the side away from B and it falls clear.',
    blueprint: { archetype: 'COOLER', variant: 'twin', armor: 'heavy', seedNum: 2355 },
    loadout: { c4Charges: 4 },
    objectives: [
      { type: 'drop_cores', label: "Drop Tower A's cores" },
      { type: 'preserve', regionId: 'tower_b', label: 'Tower B', minPct: 90 },
      { type: 'charge_limit', max: 3 },
    ],
  }),
  m({
    id: 'a5m4',
    act: 'act5',
    index: 4,
    title: 'Containment',
    structure: 'Reactor Vault',
    briefing:
      'The reactor hall: core vessel hung from the crane girders, the whole drum standing on six armored piers. Get the vessel on the floor before the inspectors arrive.',
    intel: 'Dome, girders and vessel all come down on the same six piers. Spend your charges on piers, never on the vessel.',
    blueprint: { archetype: 'VAULT', variant: 'reactor', armor: 'heavy', seedNum: 3981 },
    loadout: { c4Charges: 4 },
    objectives: [
      { type: 'drop_cores', label: 'Drop the core vessel' },
      { type: 'charge_limit', max: 3 },
      { type: 'speed_shift', seconds: 100 },
    ],
  }),
  m({
    id: 'a5m5',
    act: 'act5',
    index: 5,
    title: 'Podium Tower',
    structure: 'Tower on Podium',
    briefing:
      'Tower on a retail podium, its armored corner columns running straight down through the shops. Bring the whole stack down and keep the drill work light.',
    intel: 'Ignore the slender shop columns: the tower stands on its own four corners and its core. Breach them in one sequence — pick well and one charge can stay in the bag.',
    blueprint: { archetype: 'HIGHRISE', variant: 'podium', armor: 'heavy', seedNum: 2363 },
    loadout: { c4Charges: 5 },
    objectives: [
      { type: 'collapse_percent', pct: 65 },
      { type: 'charge_limit', max: 4 },
      { type: 'surgical_drill', ratio: 0.009 },
    ],
  }),
  m({
    id: 'a5m6',
    act: 'act5',
    index: 6,
    title: 'The Hyperboloid',
    structure: 'Hyperboloid Cooling Tower',
    briefing:
      'The big one: a hyperboloid shell on an armored leg ring. Bring it down and there is nothing left on this site.',
    intel: 'The shell is thin and the legs are everything — breach enough of the ring and the shell folds in on itself.',
    blueprint: { archetype: 'COOLER', variant: 'hyperboloid', armor: 'heavy', seedNum: 1812 },
    loadout: { c4Charges: 5 },
    objectives: [
      { type: 'collapse_percent', pct: 70 },
      { type: 'charge_limit', max: 3 },
      { type: 'mega_drop', ratio: 0.48 },
    ],
    rewardNote: 'Master Demolitionist rank',
  }),
];

export const MISSION_IDS: readonly string[] = MISSIONS.map((mm) => mm.id);

export function getMission(id: string | null | undefined): MissionDef | undefined {
  if (!id) return undefined;
  return MISSIONS.find((mm) => mm.id === id);
}

export function getAct(id: ActId): ActDef {
  return ACTS.find((a) => a.id === id) ?? ACTS[0];
}

export function getActMissions(actId: ActId): MissionDef[] {
  return MISSIONS.filter((mm) => mm.act === actId);
}
