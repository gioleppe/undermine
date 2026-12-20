import {
  MAX_SOLID_VOXELS,
  SUPPORT_RATIO_MIN,
  VoxelMaterial,
  type LevelMetrics,
} from '../core';
import { VoxelGrid } from '../voxel/voxelGrid';
import {
  analyzeStructuralStress,
  findConnectivity,
} from '../physics/connectivity';

export const PLAYER_REACH_MAX_Y = 18;
export const MIN_STRUCTURAL_VOXELS = 500;

export interface ValidationResult {
  valid: boolean;
  reasons: string[];
  metrics: LevelMetrics;
}

function emptyMaterialCounts(): Record<VoxelMaterial, number> {
  return {
    [VoxelMaterial.Air]: 0,
    [VoxelMaterial.Bedrock]: 0,
    [VoxelMaterial.Sandstone]: 0,
    [VoxelMaterial.Concrete]: 0,
    [VoxelMaterial.Stone]: 0,
    [VoxelMaterial.Rebar]: 0,
    [VoxelMaterial.Keystone]: 0,
    [VoxelMaterial.ArmoredSteel]: 0,
  };
}

function computeMaterialCounts(grid: VoxelGrid): Record<VoxelMaterial, number> {
  const counts = emptyMaterialCounts();
  const data = grid.materials;
  for (let i = 0; i < data.length; i++) {
    const mat = data[i] as VoxelMaterial;
    if (mat in counts) {
      counts[mat] += 1;
    }
  }
  return counts;
}

function hasDrillableVoxelNear(
  grid: VoxelGrid,
  cx: number,
  cy: number,
  cz: number,
  radius: number,
  allowRebar: boolean
): boolean {
  const minX = Math.max(0, Math.floor(cx - radius));
  const maxX = Math.min(grid.width - 1, Math.ceil(cx + radius));
  const minY = Math.max(2, Math.floor(cy - radius));
  const maxY = Math.min(Math.min(grid.height - 1, PLAYER_REACH_MAX_Y), Math.ceil(cy + radius));
  const minZ = Math.max(0, Math.floor(cz - radius));
  const maxZ = Math.min(grid.depth - 1, Math.ceil(cz + radius));

  for (let y = minY; y <= maxY; y++) {
    for (let z = minZ; z <= maxZ; z++) {
      for (let x = minX; x <= maxX; x++) {
        const mat = grid.get(x, y, z) as VoxelMaterial;
        if (mat === VoxelMaterial.Air || mat === VoxelMaterial.Bedrock) continue;
        if (!allowRebar && mat === VoxelMaterial.Rebar) continue;
        return true;
      }
    }
  }
  return false;
}

function estimateFallbackMinSupportRatio(grid: VoxelGrid): number {
  let lowest = 1.0;
  for (let y = 2; y < Math.min(grid.height - 1, 24); y++) {
    let layerArea = 0;
    let aboveMass = 0;
    for (let z = 0; z < grid.depth; z++) {
      for (let x = 0; x < grid.width; x++) {
        const mat = grid.get(x, y, z) as VoxelMaterial;
        if (mat !== VoxelMaterial.Air && mat !== VoxelMaterial.Bedrock) {
          layerArea++;
        }
      }
    }
    if (layerArea === 0) continue;
    for (let ay = y + 1; ay < grid.height; ay++) {
      for (let z = 0; z < grid.depth; z++) {
        for (let x = 0; x < grid.width; x++) {
          const mat = grid.get(x, ay, z) as VoxelMaterial;
          if (mat !== VoxelMaterial.Air && mat !== VoxelMaterial.Bedrock) {
            aboveMass += 2.2;
          }
        }
      }
    }
    if (aboveMass > 0) {
      const ratio = layerArea / aboveMass;
      if (ratio < lowest) lowest = ratio;
    }
  }
  return lowest;
}

export function validateLevel(
  grid: VoxelGrid,
  loadZones: Array<[number, number, number]>
): ValidationResult {
  const reasons: string[] = [];
  const materialCounts = computeMaterialCounts(grid);
  const bedrockVoxels = materialCounts[VoxelMaterial.Bedrock];
  const coreVoxels = materialCounts[VoxelMaterial.Keystone];
  const totalSolidVoxels =
    grid.materials.length - materialCounts[VoxelMaterial.Air];
  const structuralVoxels = totalSolidVoxels - bedrockVoxels;

  // 1. Initial stability: connectivity to bedrock & structural stress check
  const connectivity = findConnectivity(grid);
  if (connectivity.detachedClusters.length > 0) {
    reasons.push(
      `Found ${connectivity.detachedClusters.length} detached cluster(s) not grounded to bedrock`
    );
  }

  const stress = analyzeStructuralStress(grid);
  if (stress.failures.length > 0) {
    reasons.push(
      `Structural stress check failed with ${stress.failures.length} weak neck(s)`
    );
  }

  const maybeStress = stress as unknown as { minSupportRatio?: number };
  const minSupportRatio =
    typeof maybeStress.minSupportRatio === 'number' &&
    Number.isFinite(maybeStress.minSupportRatio)
      ? maybeStress.minSupportRatio
      : stress.failures.length > 0
      ? SUPPORT_RATIO_MIN * 0.5
      : estimateFallbackMinSupportRatio(grid);

  // 2. Reachability: critical load-bearing zones must have drillable voxels within player reach
  let reachableLoadZones = 0;
  let nonRebarReachableZones = 0;

  for (const [lx, ly, lz] of loadZones) {
    if (ly <= PLAYER_REACH_MAX_Y && hasDrillableVoxelNear(grid, lx, ly, lz, 6, true)) {
      reachableLoadZones++;
      if (hasDrillableVoxelNear(grid, lx, ly, lz, 6, false)) {
        nonRebarReachableZones++;
      }
    }
  }

  const totalLoadZones = loadZones.length;
  if (totalLoadZones === 0) {
    reasons.push('No load-bearing zones defined');
  } else if (reachableLoadZones < totalLoadZones) {
    reasons.push(
      `Only ${reachableLoadZones}/${totalLoadZones} load zones are reachable (y <= ${PLAYER_REACH_MAX_Y})`
    );
  }

  // 3. No softlock: destructible non-rebar-blocked path exists at load zones
  const hasDestructiblePath =
    nonRebarReachableZones > 0 &&
    materialCounts[VoxelMaterial.Sandstone] +
      materialCounts[VoxelMaterial.Concrete] +
      materialCounts[VoxelMaterial.Stone] >
      0;

  if (!hasDestructiblePath) {
    reasons.push('No unobstructed destructible path found around rebar/bedrock');
  }

  // 4. Performance cap
  if (totalSolidVoxels > MAX_SOLID_VOXELS) {
    reasons.push(
      `Voxel count ${totalSolidVoxels} exceeds budget (${MAX_SOLID_VOXELS})`
    );
  }
  if (structuralVoxels < MIN_STRUCTURAL_VOXELS) {
    reasons.push(
      `Structural voxel count ${structuralVoxels} is below minimum (${MIN_STRUCTURAL_VOXELS})`
    );
  }

  const metrics: LevelMetrics = {
    totalSolidVoxels,
    structuralVoxels,
    bedrockVoxels,
    coreVoxels,
    materialCounts,
    minSupportRatio,
    reachableLoadZones,
    totalLoadZones,
    hasDestructiblePath,
  };

  return {
    valid: reasons.length === 0,
    reasons,
    metrics,
  };
}
