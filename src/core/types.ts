import type { VoxelMaterial } from './materials';

export type ArchetypeId =
  | 'ARCH'
  | 'PAVILION'
  | 'BUNKER'
  | 'BRIDGE'
  | 'TOWER'
  | 'FORTRESS';

export const ARCHETYPE_IDS: readonly ArchetypeId[] = [
  'ARCH',
  'PAVILION',
  'BUNKER',
  'BRIDGE',
  'TOWER',
  'FORTRESS',
];

export type GoalType =
  | 'collapse_percent'
  | 'drop_cores'
  | 'surgical_drill'
  | 'mega_drop'
  | 'speed_shift'
  | 'chain_reaction';

export interface GoalDef {
  id: string;
  star: 1 | 2 | 3;
  type: GoalType;
  label: string;
  target: number;
  unit?: string;
}

export interface GoalProgress {
  goal: GoalDef;
  current: number;
  completed: boolean;
}

export interface LevelConfig {
  archetype: ArchetypeId;
  seedNum: number;
  seedCode: string;
  width: number;
  height: number;
  depth: number;
  goals: GoalDef[];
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

export interface SaveData {
  version: number;
  records: Record<string, SeedRecord>;
  settings: SaveSettings;
}
