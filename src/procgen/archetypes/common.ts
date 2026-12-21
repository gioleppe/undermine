import {
  MAX_GRID_X,
  MAX_GRID_Y,
  MAX_GRID_Z,
  VOXEL_SIZE,
  VoxelMaterial,
  type ArchetypeBuildOptions,
  type ArmorLevel,
  type LevelRegion,
  type SeededRng,
  type VoxBinModuleData,
} from '../../core';
import { VoxelGrid } from '../../voxel/voxelGrid';

/**
 * Result contract shared by every archetype builder.
 *
 * - `loadZones`: voxel coordinates of the critical load-bearing spots a player is
 *   expected to attack (must be within player reach, see validator).
 * - `playerSpawn`: world-space metres.
 * - `variant` / `armor`: what was actually built (after applying options / seeded picks).
 * - `regions`: optional semantic regions (preserve / target) in voxel coordinates.
 */
export interface ArchetypeBuildResult {
  grid: VoxelGrid;
  loadZones: Array<[number, number, number]>;
  playerSpawn: [number, number, number];
  variant?: string;
  armor?: ArmorLevel;
  regions?: LevelRegion[];
}

export type ArchetypeBuilder = (
  rng: SeededRng,
  modules: Record<string, VoxBinModuleData>,
  options?: ArchetypeBuildOptions
) => ArchetypeBuildResult;

export type StampOptions = {
  rotationY?: 0 | 1 | 2 | 3;
  materialOverride?: VoxelMaterial;
  replaceAirOnly?: boolean;
};

export function clampGridSize(x: number, y: number, z: number): [number, number, number] {
  return [
    Math.min(MAX_GRID_X, Math.max(24, Math.round(x))),
    Math.min(MAX_GRID_Y, Math.max(24, Math.round(y))),
    Math.min(MAX_GRID_Z, Math.max(24, Math.round(z))),
  ];
}

/** Creates a grid with the standard 2-voxel bedrock floor (y = 0..1). */
export function createGroundedGrid(width: number, height: number, depth: number): VoxelGrid {
  const grid = new VoxelGrid(width, height, depth);
  grid.fillBox(0, 0, 0, width - 1, 1, depth - 1, VoxelMaterial.Bedrock);
  return grid;
}

export function stampIfAvailable(
  grid: VoxelGrid,
  modules: Record<string, VoxBinModuleData>,
  name: string,
  ox: number,
  oy: number,
  oz: number,
  opts?: StampOptions
): boolean {
  const mod = modules[name];
  if (!mod) return false;
  grid.stampModule(mod, Math.round(ox), Math.round(oy), Math.round(oz), opts);
  return true;
}

/** Solid box with the interior carved out (open top and bottom), wall `thickness` voxels. */
export function fillHollowBox(
  grid: VoxelGrid,
  x0: number,
  y0: number,
  z0: number,
  x1: number,
  y1: number,
  z1: number,
  thickness: number,
  mat: VoxelMaterial
): void {
  grid.fillBox(x0, y0, z0, x1, y1, z1, mat);
  if (x1 - x0 >= thickness * 2 && z1 - z0 >= thickness * 2) {
    grid.fillBox(
      x0 + thickness,
      y0,
      z0 + thickness,
      x1 - thickness,
      y1,
      z1 - thickness,
      VoxelMaterial.Air
    );
  }
}

/**
 * Vertical cylinder ring between `innerR` (exclusive hole) and `outerR`, y0..y1 inclusive.
 * Pass `innerR = 0` for a solid cylinder. Never writes into the bedrock floor (y < 2).
 */
export function fillCylinderRing(
  grid: VoxelGrid,
  cx: number,
  cz: number,
  y0: number,
  y1: number,
  outerR: number,
  innerR: number,
  mat: VoxelMaterial
): void {
  const outerSq = outerR * outerR;
  const innerSq = innerR * innerR;
  const minX = Math.max(1, Math.floor(cx - outerR));
  const maxX = Math.min(grid.width - 2, Math.ceil(cx + outerR));
  const minZ = Math.max(1, Math.floor(cz - outerR));
  const maxZ = Math.min(grid.depth - 2, Math.ceil(cz + outerR));
  for (let y = Math.max(2, y0); y <= Math.min(grid.height - 2, y1); y++) {
    for (let z = minZ; z <= maxZ; z++) {
      const dz = z - cz;
      for (let x = minX; x <= maxX; x++) {
        const dx = x - cx;
        const d2 = dx * dx + dz * dz;
        if (d2 <= outerSq && (innerR <= 0 || d2 >= innerSq)) {
          grid.set(x, y, z, mat);
        }
      }
    }
  }
}

/** Replaces `from` voxels with `to` inside the inclusive box. Returns the number replaced. */
export function replaceMaterialInBox(
  grid: VoxelGrid,
  x0: number,
  y0: number,
  z0: number,
  x1: number,
  y1: number,
  z1: number,
  from: VoxelMaterial,
  to: VoxelMaterial
): number {
  let n = 0;
  for (let y = Math.max(0, y0); y <= Math.min(grid.height - 1, y1); y++) {
    for (let z = Math.max(0, z0); z <= Math.min(grid.depth - 1, z1); z++) {
      for (let x = Math.max(0, x0); x <= Math.min(grid.width - 1, x1); x++) {
        if (grid.get(x, y, z) === from) {
          grid.set(x, y, z, to);
          n++;
        }
      }
    }
  }
  return n;
}

/** Sprinkles Sandstone on exposed Concrete / Stone side faces (cosmetic + slightly softer skin). */
export function applyExteriorWeathering(
  grid: VoxelGrid,
  rng: SeededRng,
  minY: number,
  maxY: number,
  chance: number
): void {
  for (let y = minY; y <= Math.min(grid.height - 2, maxY); y++) {
    for (let z = 1; z < grid.depth - 1; z++) {
      for (let x = 1; x < grid.width - 1; x++) {
        const m = grid.get(x, y, z) as VoxelMaterial;
        if (m !== VoxelMaterial.Concrete && m !== VoxelMaterial.Stone) continue;
        const exposed =
          grid.get(x - 1, y, z) === VoxelMaterial.Air ||
          grid.get(x + 1, y, z) === VoxelMaterial.Air ||
          grid.get(x, y, z - 1) === VoxelMaterial.Air ||
          grid.get(x, y, z + 1) === VoxelMaterial.Air;
        if (exposed && rng.chance(chance)) {
          grid.set(x, y, z, VoxelMaterial.Sandstone);
        }
      }
    }
  }
}

/**
 * Resolves the variant to build. ALWAYS consumes exactly one RNG draw (so pinning a
 * variant does not shift the rest of the seeded stream), then applies the override
 * when it names a known variant.
 */
export function pickVariant<T extends string>(
  rng: SeededRng,
  variants: readonly T[],
  options?: ArchetypeBuildOptions
): T {
  const rolled = rng.pick(variants);
  const wanted = options?.variant as T | undefined;
  return wanted && variants.includes(wanted) ? wanted : rolled;
}

/**
 * Resolves the armor level. ALWAYS consumes exactly one RNG draw. Without an override
 * the seeded pick is 'light' with probability `lightChance`, otherwise 'none' —
 * free play never rolls 'heavy'.
 */
export function pickArmor(
  rng: SeededRng,
  options?: ArchetypeBuildOptions,
  lightChance = 0.4
): ArmorLevel {
  const rolled: ArmorLevel = rng.chance(lightChance) ? 'light' : 'none';
  return options?.armor ?? rolled;
}

/** Standard spawn: on the yard floor in front (+Z side) of the structure, facing it. */
export function frontSpawn(depth: number, standoffM = 4.4): [number, number, number] {
  return [0, 2 * VOXEL_SIZE, depth * 0.5 * VOXEL_SIZE + standoffM];
}

export function makeRegion(
  id: string,
  kind: LevelRegion['kind'],
  label: string,
  min: [number, number, number],
  max: [number, number, number]
): LevelRegion {
  return { id, kind, label, min, max };
}
