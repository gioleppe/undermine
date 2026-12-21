import type { VoxelMaterial } from './materials';

export type ArchetypeId =
  | 'ARCH'
  | 'PAVILION'
  | 'BUNKER'
  | 'BRIDGE'
  | 'TOWER'
  | 'FORTRESS'
  | 'WATERTOWER'
  | 'CHIMNEY'
  | 'HIGHRISE'
  | 'DAM'
  | 'VAULT'
  | 'COOLER';

export const ARCHETYPE_IDS: readonly ArchetypeId[] = [
  'ARCH',
  'PAVILION',
  'BUNKER',
  'BRIDGE',
  'TOWER',
  'FORTRESS',
  'WATERTOWER',
  'CHIMNEY',
  'HIGHRISE',
  'DAM',
  'VAULT',
  'COOLER',
];

/** Human-readable structure family names (UI). */
export const ARCHETYPE_LABELS: Record<ArchetypeId, string> = {
  ARCH: 'Archway',
  PAVILION: 'Pavilion',
  BUNKER: 'Bunker',
  BRIDGE: 'Bridge',
  TOWER: 'Tower',
  FORTRESS: 'Fortress',
  WATERTOWER: 'Water Tower',
  CHIMNEY: 'Smokestack',
  HIGHRISE: 'High-Rise',
  DAM: 'Dam',
  VAULT: 'Vault',
  COOLER: 'Cooling Tower',
};

/**
 * Named structural variants per archetype. A blueprint can pin one of these;
 * free-play seeds pick one with the seeded RNG.
 */
export const ARCHETYPE_VARIANTS = {
  ARCH: ['single', 'paired', 'stacked'],
  PAVILION: ['colonnade', 'temple', 'rotunda'],
  BUNKER: ['rectangular', 'l_shape', 'citadel_slab'],
  BRIDGE: ['viaduct', 'fortified', 'aqueduct'],
  TOWER: ['campanile', 'spire', 'silo'],
  FORTRESS: ['gatehouse', 'keep', 'redoubt'],
  WATERTOWER: ['fourleg', 'stem', 'standpipe'],
  CHIMNEY: ['stack', 'twin', 'kiln'],
  HIGHRISE: ['office', 'carpark', 'podium'],
  DAM: ['buttress', 'arch', 'spillway'],
  VAULT: ['strongroom', 'reactor', 'magazine'],
  COOLER: ['hyperboloid', 'twin', 'forced'],
} as const satisfies Record<ArchetypeId, readonly string[]>;

/**
 * How much Armored Steel a structure carries.
 * - `none`:  no Armored Steel at all (pre-C4 campaign missions).
 * - `light`: armored collars / bands that can be bypassed with the drill; C4 is a shortcut.
 * - `heavy`: primary load-path members carry Armored Steel spines / jackets, so the
 *            structure CANNOT be brought down without C4 (mission must grant charges).
 */
export type ArmorLevel = 'none' | 'light' | 'heavy';

/** Options a blueprint (campaign mission) can pin on an archetype builder. */
export interface ArchetypeBuildOptions {
  /** One of ARCHETYPE_VARIANTS[archetype]; undefined = seeded pick. */
  variant?: string;
  /** undefined = seeded pick between 'none' and 'light' (never 'heavy'). */
  armor?: ArmorLevel;
}

export type LevelRegionKind = 'preserve' | 'target';

/**
 * Axis-aligned semantic region in voxel coordinates (inclusive bounds).
 * - `preserve`: a sub-structure that a "preserve" goal asks the player to keep standing
 *               (e.g. a pump house next to the chimney, the second span of a bridge).
 * - `target`:   the sub-structure the contract is really about (informational / UI marker).
 */
export interface LevelRegion {
  id: string;
  kind: LevelRegionKind;
  label: string;
  min: [number, number, number];
  max: [number, number, number];
}

export type GoalType =
  | 'collapse_percent'
  | 'drop_cores'
  | 'surgical_drill'
  | 'mega_drop'
  | 'speed_shift'
  | 'chain_reaction'
  /** Clear the primary goal having detonated at most `target` C4 charges. */
  | 'charge_limit'
  /** Clear the primary goal with at least `target`% of region `regionId` still standing. */
  | 'preserve'
  /** Clear the primary goal without using the Burst (target = 0 bursts). */
  | 'no_burst';

export interface GoalDef {
  id: string;
  star: 1 | 2 | 3;
  type: GoalType;
  label: string;
  target: number;
  unit?: string;
  /** For `preserve` goals: LevelRegion.id the goal refers to. */
  regionId?: string;
}

export interface GoalProgress {
  goal: GoalDef;
  current: number;
  completed: boolean;
}

/**
 * Tools issued for a level. `c4Charges` is the fixed number of C4 charges for the
 * whole level (no recharge). `null` = free-play behaviour (recharging pack, if unlocked).
 */
export interface LevelLoadout {
  c4Charges: number | null;
}

export interface LevelConfig {
  archetype: ArchetypeId;
  seedNum: number;
  seedCode: string;
  width: number;
  height: number;
  depth: number;
  goals: GoalDef[];
  /** Variant actually built (one of ARCHETYPE_VARIANTS[archetype]). */
  variant?: string;
  /** Armor level actually built. */
  armor?: ArmorLevel;
  /** Semantic regions reported by the builder. */
  regions?: LevelRegion[];
  /** Tools issued for this level (undefined = free play defaults). */
  loadout?: LevelLoadout;
  /** Campaign mission id when this level was started from the campaign. */
  missionId?: string;
}

export interface LevelMetrics {
  totalSolidVoxels: number;
  structuralVoxels: number;
  bedrockVoxels: number;
  coreVoxels: number;
  materialCounts: Record<VoxelMaterial, number>;
  minSupportRatio: number;
  reachableLoadZones: number;
  totalLoadZones: number;
  hasDestructiblePath: boolean;
}

/**
 * Binary .voxbin header (12 bytes):
 * - bytes 0..3: 4-byte ASCII "VOXB"
 * - byte 4: uint8 version (1)
 * - bytes 5..6: uint16 LE width
 * - bytes 7..8: uint16 LE height
 * - bytes 9..10: uint16 LE depth
 * - byte 11: uint8 flags (0)
 * Followed by width * height * depth uint8 material IDs in order:
 *   x + z * width + y * width * depth
 */
export interface VoxBinHeader {
  magic: string;
  version: number;
  width: number;
  height: number;
  depth: number;
  flags: number;
}

export interface VoxBinModuleData {
  header: VoxBinHeader;
  voxels: Uint8Array;
}

export interface VoxBinCatalogEntry {
  file: string;
  width: number;
  height: number;
  depth: number;
  solidCount: number;
  defaultMaterial: VoxelMaterial;
}

export interface VoxBinCatalog {
  version: number;
  voxelSize: number;
  modules: Record<string, VoxBinCatalogEntry>;
}

export interface DrillModelManifest {
  body: string;
  chuck: string;
  bit: string;
  chuckOffset: [number, number, number];
  bitOffset: [number, number, number];
  tipOffset: [number, number, number];
}

export interface AudioSpriteEntry {
  start: number;
  duration: number;
}

export interface AudioSpriteManifest {
  file: string;
  sprites: Record<string, AudioSpriteEntry>;
}

export interface StressTelegraphEvent {
  id: number;
  worldCenter: [number, number, number];
  neckVoxels: number[];
  supportedVoxelCount: number;
  supportRatio: number;
  duration: number;
}

export interface DetachmentEvent {
  clusterId: number;
  voxelCount: number;
  mass: number;
  worldCenter: [number, number, number];
  dominantMaterial: VoxelMaterial;
  coreVoxelCount: number;
}

export interface SeedRecord {
  stars: number;
  bestTime: number | null;
  fewestDrilled: number | null;
  largestDrop: number;
}

export interface SaveSettings {
  muted: boolean;
  rubbleKnockback: boolean;
  disabledUpgrades?: string[];
}

/** Best results for one campaign mission (never lowered by a worse replay). */
export interface MissionRecord {
  /** Best stars earned in a single clear (0–3). */
  stars: number;
  /** Number of clears. */
  clears: number;
  bestTime: number | null;
  fewestDrilled: number | null;
  fewestCharges: number | null;
  largestDrop: number;
}

export interface SaveData {
  /** 2 since the campaign update (v1 = seed contracts only). */
  version: number;
  /** Free-play best records keyed by seed code. Never affect campaign progress. */
  records: Record<string, SeedRecord>;
  /** Campaign mission records keyed by mission id (`a1m1`…). */
  missions: Record<string, MissionRecord>;
  /** Upgrade ids granted by mission rewards (or grandfathered from a v1 save). */
  upgrades: string[];
  /** Last mission selected / played in the campaign UI. */
  lastMissionId: string | null;
  /** Star total of the v1 save at migration time (informational). */
  legacyStars?: number;
  settings: SaveSettings;
}
