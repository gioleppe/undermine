import {
  MAX_SOLID_VOXELS,
  SeededRng,
  VoxelMaterial,
  formatSeedCode,
  parseSeedCode,
  type ArchetypeId,
  type LevelConfig,
  type LevelMetrics,
  type VoxBinModuleData,
} from '../core';
import { VoxelGrid } from '../voxel/voxelGrid';
import { findConnectivity } from '../physics/connectivity';
import { buildArchArchetype, type ArchetypeBuildResult } from './archetypes/arch';
import { buildPavilionArchetype } from './archetypes/pavilion';
import { buildBunkerArchetype } from './archetypes/bunker';
import { buildBridgeArchetype } from './archetypes/bridge';
import { buildTowerArchetype } from './archetypes/tower';
import { buildFortressArchetype } from './archetypes/fortress';
import { generateGoals } from './goals';
import { validateLevel } from './validator';

export interface GeneratedLevel {
  config: LevelConfig;
  grid: VoxelGrid;
  metrics: LevelMetrics;
  playerSpawn: [number, number, number];
  loadZones: Array<[number, number, number]>;
  attempts: number;
}

const MAX_ATTEMPTS = 10;

function runArchetypeBuilder(
  archetype: ArchetypeId,
  rng: SeededRng,
  modules: Record<string, VoxBinModuleData>
): ArchetypeBuildResult {
  switch (archetype) {
    case 'ARCH':
      return buildArchArchetype(rng, modules);
    case 'PAVILION':
      return buildPavilionArchetype(rng, modules);
    case 'BUNKER':
      return buildBunkerArchetype(rng, modules);
    case 'BRIDGE':
      return buildBridgeArchetype(rng, modules);
    case 'TOWER':
      return buildTowerArchetype(rng, modules);
    case 'FORTRESS':
      return buildFortressArchetype(rng, modules);
  }
}

/**
 * Best-effort deterministic patch pass when a build fails validation:
 * - Removes isolated detached floating voxels so connectivity reaches 100%.
 * - Trims top layers if voxel count exceeds MAX_SOLID_VOXELS.
 */
function patchGrid(grid: VoxelGrid): void {
  const connectivity = findConnectivity(grid);
  if (connectivity.detachedClusters.length > 0) {
    for (const cluster of connectivity.detachedClusters) {
      for (let i = 0; i < cluster.indices.length; i++) {
        const idx = cluster.indices[i];
        grid.materials[idx] = VoxelMaterial.Air;
        grid.hp[idx] = 0;
      }
    }
  }

  let solid = grid.countSolid();
  if (solid > MAX_SOLID_VOXELS) {
    for (let y = grid.height - 1; y >= 10 && solid > MAX_SOLID_VOXELS; y--) {
      for (let z = 0; z < grid.depth; z++) {
        for (let x = 0; x < grid.width; x++) {
          if (grid.get(x, y, z) !== VoxelMaterial.Air) {
            grid.set(x, y, z, VoxelMaterial.Air);
            solid--;
          }
        }
      }
    }
  }

  grid.markAllDirty();
}

export function generateLevel(
  seedInput: string | { archetype: ArchetypeId; seedNum: number },
  modules: Record<string, VoxBinModuleData>
): GeneratedLevel {
  const archetype: ArchetypeId =
    typeof seedInput === 'string'
      ? parseSeedCode(seedInput).archetype
      : seedInput.archetype;
  const seedNum: number =
    typeof seedInput === 'string'
      ? parseSeedCode(seedInput).seedNum
      : Math.abs(Math.trunc(seedInput.seedNum)) % 1000000;
  const seedCode = formatSeedCode(archetype, seedNum);

  let lastResult: ArchetypeBuildResult | null = null;
  let lastValidation: ReturnType<typeof validateLevel> | null = null;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const attemptSeed = attempt === 1 ? seedCode : `${seedCode}:retry:${attempt}`;
    const rng = new SeededRng(attemptSeed);
    const built = runArchetypeBuilder(archetype, rng, modules);
    let validation = validateLevel(built.grid, built.loadZones);

    if (!validation.valid) {
      patchGrid(built.grid);
      validation = validateLevel(built.grid, built.loadZones);
    }

    lastResult = built;
    lastValidation = validation;

    if (validation.valid) {
      const goalsRng = new SeededRng(`${seedCode}:goals:${attempt}`);
      const goals = generateGoals(archetype, goalsRng, validation.metrics);
      const config: LevelConfig = {
        archetype,
        seedNum,
        seedCode,
        width: built.grid.width,
        height: built.grid.height,
        depth: built.grid.depth,
        goals,
      };
      return {
        config,
        grid: built.grid,
        metrics: validation.metrics,
        playerSpawn: built.playerSpawn,
        loadZones: built.loadZones,
        attempts: attempt,
      };
    }
  }

  // Should never happen for valid modules; throw diagnostic error if all retries failed
  const reasons = lastValidation?.reasons.join('; ') ?? 'unknown failure';
  throw new Error(
    `Failed to generate valid level for ${seedCode} after ${MAX_ATTEMPTS} attempts: ${reasons}`
  );
}
