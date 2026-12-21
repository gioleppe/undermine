import { VoxelMaterial, type LevelRegion } from '../core';
import { VoxelGrid } from '../voxel/voxelGrid';
import { analyzeStructuralStress, findConnectivity } from '../physics/connectivity';

/**
 * Headless "can this level actually be beaten?" simulator.
 *
 * It replays the same rules the game uses (connectivity detachment + stress-neck
 * fracture) on a copy of the grid, without Rapier. Detached clusters are simply
 * removed and counted as collapsed. Used by tests to prove that:
 *  - `none` / `light` armor levels can be brought down with the drill alone,
 *  - `heavy` armor levels can NOT (C4 is really required),
 *  - a small number of C4 blasts at the load zones is enough.
 */

export interface AttackStep {
  /** Voxel-space centre. */
  center: [number, number, number];
  /** Sphere radius in voxels. */
  radius: number;
  /** Optional axis-aligned box half extents (voxels); replaces the sphere when set. */
  box?: [number, number, number];
  /** Skip voxels inside `preserve` regions (a careful player does not drill the annex). */
  spare?: boolean;
  /** true = C4 breach (destroys Armored Steel too); false = drill/burst (steel survives). */
  piercing: boolean;
}

export interface AttackResult {
  /** Structural voxels at t0 (non-air, non-bedrock) outside `preserve` regions. */
  structuralVoxels: number;
  /** Voxels removed directly by the attack steps. */
  removedVoxels: number;
  /** Voxels that fell (detached from bedrock) as a consequence. */
  detachedVoxels: number;
  /** (removed + detached) / structural — mirrors the in-game collapse %. */
  collapseRatio: number;
  /** detached / (structural - removed). */
  detachedRatio: number;
  /** Fraction of Keystone core voxels removed or detached (1 when there are no cores). */
  coresDroppedRatio: number;
  /** Fraction of the voxels inside `preserve` regions that are still standing. */
  preservedRatio: number;
  /** Structural voxels inside `preserve` regions at t0 (0 when there are none). */
  preserveVoxels: number;
  /** Voxels removed by non-piercing (drill / burst) steps — the in-game "drilled" counter. */
  drilledVoxels: number;
  /** Largest single detached cluster (in-game "largest single drop", Mega-Drop). */
  largestDrop: number;
  /** Number of separate detachments of at least `SIM_MIN_DROP_VOXELS` voxels. */
  dropEvents: number;
  /** Most such detachments produced by a single phase (≈ in-game Chain Reaction). */
  maxPhaseDropEvents: number;
  /** Such detachments per phase, in phase order. */
  phaseDropEvents: number[];
}

/** Smallest detached cluster counted as a "drop" event in `AttackResult.dropEvents`. */
export const SIM_MIN_DROP_VOXELS = 20;

function cloneGrid(src: VoxelGrid): VoxelGrid {
  const g = new VoxelGrid(src.width, src.height, src.depth);
  g.materials.set(src.materials);
  g.hp.set(src.hp);
  return g;
}

function buildRegionMask(grid: VoxelGrid, regions: readonly LevelRegion[] | undefined): Uint8Array {
  const mask = new Uint8Array(grid.materials.length);
  if (!regions) return mask;
  for (const r of regions) {
    if (r.kind !== 'preserve') continue;
    for (let y = Math.max(0, r.min[1]); y <= Math.min(grid.height - 1, r.max[1]); y++) {
      for (let z = Math.max(0, r.min[2]); z <= Math.min(grid.depth - 1, r.max[2]); z++) {
        for (let x = Math.max(0, r.min[0]); x <= Math.min(grid.width - 1, r.max[0]); x++) {
          mask[grid.index(x, y, z)] = 1;
        }
      }
    }
  }
  return mask;
}

function isStructural(mat: number): boolean {
  return mat !== VoxelMaterial.Air && mat !== VoxelMaterial.Bedrock;
}

/** `drilled` = removed by a non-piercing (drill / burst) step. */
type KillFn = (idx: number, viaDetach: boolean, drilled?: boolean) => void;

type CarveFn = (grid: VoxelGrid, kill: KillFn, preserveMask: Uint8Array) => void;

/**
 * Runs one or more carve phases on a copy of the grid. The structure settles after every
 * phase (a phase = things that happen within a few seconds in game: one finished cut, or one
 * C4 detonation sequence), so `maxPhaseDropEvents` approximates a Chain Reaction count.
 */
function runSim(
  source: VoxelGrid,
  phases: readonly CarveFn[],
  regions?: readonly LevelRegion[]
): AttackResult {
  const grid = cloneGrid(source);
  const mats = grid.materials;
  const preserveMask = buildRegionMask(grid, regions);

  let structural = 0;
  let cores = 0;
  let preserveTotal = 0;
  for (let i = 0; i < mats.length; i++) {
    if (!isStructural(mats[i])) continue;
    if (preserveMask[i]) {
      preserveTotal++;
      continue;
    }
    structural++;
    if (mats[i] === VoxelMaterial.Keystone) cores++;
  }

  let removed = 0;
  let detached = 0;
  let coresGone = 0;
  let drilled = 0;
  let largestDrop = 0;
  let dropEvents = 0;
  let maxPhaseDropEvents = 0;
  const phaseDropEvents: number[] = [];

  const kill: KillFn = (idx, viaDetach, viaDrill) => {
    const m = mats[idx];
    if (!isStructural(m)) return;
    if (viaDrill) drilled++;
    if (!preserveMask[idx]) {
      if (viaDetach) detached++;
      else removed++;
      if (m === VoxelMaterial.Keystone) coresGone++;
    }
    mats[idx] = VoxelMaterial.Air;
  };

  for (const carve of phases) {
    carve(grid, kill, preserveMask);
    let phaseDrops = 0;

    // Settle: detach floating clusters, fracture failing necks, repeat until stable.
    for (let iter = 0; iter < 80; iter++) {
      let changed = false;

      const conn = findConnectivity(grid);
      for (const cluster of conn.detachedClusters) {
        largestDrop = Math.max(largestDrop, cluster.indices.length);
        if (cluster.indices.length >= SIM_MIN_DROP_VOXELS) phaseDrops++;
        for (let i = 0; i < cluster.indices.length; i++) {
          kill(cluster.indices[i], true);
          changed = true;
        }
      }

      const stress = analyzeStructuralStress(grid);
      for (const failure of stress.failures) {
        for (const idx of failure.neckVoxels) {
          if (isStructural(mats[idx])) {
            // Neck voxels crumble (the game removes them, then the mass above detaches).
            kill(idx, true);
            changed = true;
          }
        }
      }

      if (!changed) break;
    }
    dropEvents += phaseDrops;
    maxPhaseDropEvents = Math.max(maxPhaseDropEvents, phaseDrops);
    phaseDropEvents.push(phaseDrops);
  }

  let preserveLeft = 0;
  if (preserveTotal > 0) {
    for (let i = 0; i < mats.length; i++) {
      if (preserveMask[i] && isStructural(mats[i])) preserveLeft++;
    }
  }

  return {
    structuralVoxels: structural,
    removedVoxels: removed,
    detachedVoxels: detached,
    collapseRatio: structural > 0 ? (removed + detached) / structural : 0,
    detachedRatio: detached / Math.max(1, structural - removed),
    coresDroppedRatio: cores > 0 ? coresGone / cores : 1,
    preservedRatio: preserveTotal > 0 ? preserveLeft / preserveTotal : 1,
    preserveVoxels: preserveTotal,
    drilledVoxels: drilled,
    largestDrop,
    dropEvents,
    maxPhaseDropEvents,
    phaseDropEvents,
  };
}

function carveSteps(steps: readonly AttackStep[]): CarveFn {
  return (grid, kill, preserveMask) => {
    const mats = grid.materials;
    for (const step of steps) {
      const [cx, cy, cz] = step.center;
      const box = step.box;
      const ext: [number, number, number] = box ?? [step.radius, step.radius, step.radius];
      const r2 = step.radius * step.radius;
      for (let y = Math.max(2, Math.floor(cy - ext[1])); y <= Math.min(grid.height - 1, Math.ceil(cy + ext[1])); y++) {
        for (let z = Math.max(0, Math.floor(cz - ext[2])); z <= Math.min(grid.depth - 1, Math.ceil(cz + ext[2])); z++) {
          for (let x = Math.max(0, Math.floor(cx - ext[0])); x <= Math.min(grid.width - 1, Math.ceil(cx + ext[0])); x++) {
            if (!box) {
              const dx = x - cx;
              const dy = y - cy;
              const dz = z - cz;
              if (dx * dx + dy * dy + dz * dz > r2) continue;
            }
            const idx = grid.index(x, y, z);
            const m = mats[idx];
            if (!isStructural(m)) continue;
            if (!step.piercing && m === VoxelMaterial.ArmoredSteel) continue;
            if (step.spare && preserveMask[idx]) continue;
            kill(idx, false, !step.piercing);
          }
        }
      }
    }
  };
}

/** Applies attack steps to a copy of the grid and settles the structure. */
export function simulateAttack(
  source: VoxelGrid,
  steps: readonly AttackStep[],
  regions?: readonly LevelRegion[]
): AttackResult {
  return runSim(source, [carveSteps(steps)], regions);
}

/**
 * Applies groups of attack steps one after another, settling the structure after each
 * group (e.g. drill cuts one pier at a time, then one C4 detonation sequence).
 */
export function simulatePhases(
  source: VoxelGrid,
  phases: ReadonlyArray<readonly AttackStep[]>,
  regions?: readonly LevelRegion[]
): AttackResult {
  return runSim(source, phases.map(carveSteps), regions);
}

/** Voxel radius of a C4 breach sphere (~1.05 m). */
export const SIM_C4_RADIUS = 7;
/** Voxel radius a player comfortably bores out around a load zone with the drill. */
export const SIM_DRILL_RADIUS = 6;
/** Highest voxel layer a player can comfortably reach with the drill from the yard. */
export const SIM_DRILL_REACH_Y = 22;

/**
 * Brute-force drill attack: removes every non-steel structural voxel between y = 2 and
 * `SIM_DRILL_REACH_Y` outside preserve regions. If a structure survives this, the drill
 * alone can never bring it down.
 */
export function simulateDrillEverything(
  source: VoxelGrid,
  regions?: readonly LevelRegion[]
): AttackResult {
  return runSim(
    source,
    [(grid, kill, preserveMask) => {
      const mats = grid.materials;
      for (let y = 2; y <= Math.min(grid.height - 1, SIM_DRILL_REACH_Y); y++) {
        for (let z = 0; z < grid.depth; z++) {
          for (let x = 0; x < grid.width; x++) {
            const idx = grid.index(x, y, z);
            const m = mats[idx];
            if (!isStructural(m) || m === VoxelMaterial.ArmoredSteel || preserveMask[idx]) continue;
            kill(idx, false, true);
          }
        }
      }
    }],
    regions
  );
}

/**
 * Planned C4 attack: breach spheres on the first `charges` load zones, plus a drill bore
 * on every load zone (the player still has the drill).
 */
export function simulateC4Plan(
  source: VoxelGrid,
  loadZones: ReadonlyArray<[number, number, number]>,
  charges: number,
  regions?: readonly LevelRegion[]
): AttackResult {
  const steps: AttackStep[] = [];
  loadZones.forEach((zone, i) => {
    if (i < charges) steps.push({ center: zone, radius: SIM_C4_RADIUS, piercing: true });
    steps.push({ center: zone, radius: SIM_DRILL_RADIUS, piercing: false });
  });
  return simulateAttack(source, steps, regions);
}
