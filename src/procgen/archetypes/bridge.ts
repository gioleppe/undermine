import {
  MAX_GRID_X,
  MAX_GRID_Y,
  MAX_GRID_Z,
  VOXEL_SIZE,
  VoxelMaterial,
  type SeededRng,
  type VoxBinModuleData,
} from '../../core';
import { VoxelGrid } from '../../voxel/voxelGrid';
import type { ArchetypeBuildResult } from './arch';

function clampGridSize(x: number, y: number, z: number): [number, number, number] {
  return [
    Math.min(MAX_GRID_X, Math.max(24, Math.round(x))),
    Math.min(MAX_GRID_Y, Math.max(24, Math.round(y))),
    Math.min(MAX_GRID_Z, Math.max(24, Math.round(z))),
  ];
}

function stampIfAvailable(
  grid: VoxelGrid,
  modules: Record<string, VoxBinModuleData>,
  name: string,
  ox: number,
  oy: number,
  oz: number,
  opts?: { rotationY?: 0 | 1 | 2 | 3; materialOverride?: VoxelMaterial; replaceAirOnly?: boolean }
): void {
  const mod = modules[name];
  if (!mod) return;
  grid.stampModule(mod, Math.round(ox), Math.round(oy), Math.round(oz), opts);
}

export function buildBridgeArchetype(
  rng: SeededRng,
  modules: Record<string, VoxBinModuleData>
): ArchetypeBuildResult {
  const bridgeVariant = rng.pick(['viaduct', 'fortified', 'aqueduct'] as const);
  const spanCount = bridgeVariant === 'aqueduct' ? 3 : rng.pick([2, 3] as const);
  const armoredPiers = bridgeVariant === 'fortified' || rng.chance(0.3);
  const crenelatedParapet = bridgeVariant === 'fortified' || rng.chance(0.4);
  const pierW = 16;
  const pierD = 12;
  const pierSpacing = spanCount === 3 ? rng.int(22, 24) : rng.int(26, 30);
  const pierH = rng.int(20, 25);
  const deckW = spanCount * pierSpacing + pierW;
  const padX = 4;
  const deckZ = 14;
  const padZ = 10;

  const [width, height, depth] = clampGridSize(
    deckW + padX * 2,
    pierH + 22,
    deckZ + padZ * 2 + 4
  );

  const grid = new VoxelGrid(width, height, depth);
  grid.fillBox(0, 0, 0, width - 1, 1, depth - 1, VoxelMaterial.Bedrock);

  const startX = Math.floor((width - deckW) / 2);
  const pierZ = Math.floor((depth - pierD) / 2);
  const deckZ0 = Math.floor((depth - deckZ) / 2);
  const deckZ1 = deckZ0 + deckZ - 1;

  const loadZones: Array<[number, number, number]> = [];
  const pierXs: number[] = [];

  for (let i = 0; i <= spanCount; i++) {
    const px = startX + i * pierSpacing;
    pierXs.push(px);

    // Solid grounding pedestal collar on bedrock
    grid.fillBox(px, 2, pierZ, px + pierW - 1, 4, pierZ + pierD - 1, VoxelMaterial.Stone);
    stampIfAvailable(grid, modules, 'quarry_pier', px, 2, pierZ, {
      materialOverride: VoxelMaterial.Stone,
    });
    // Trim top if shorter than module's 28 voxels
    if (pierH < 28) {
      grid.fillBox(px, 2 + pierH, pierZ, px + pierW - 1, 30, pierZ + pierD - 1, VoxelMaterial.Air);
    }
    // Solid pier core for structural integrity
    grid.fillBox(px + 2, 2, pierZ + 2, px + pierW - 3, 2 + pierH, pierZ + pierD - 3, VoxelMaterial.Stone);

    // Weak sandstone strata seam near pier base (strategic undermine target)
    const seamY = rng.int(5, 8);
    for (let y = seamY; y <= seamY + 2; y++) {
      for (let vz = pierZ; vz < pierZ + pierD; vz++) {
        for (let vx = px; vx < px + pierW; vx++) {
          if (grid.get(vx, y, vz) !== VoxelMaterial.Air && rng.chance(0.75)) {
            grid.set(vx, y, vz, VoxelMaterial.Sandstone);
          }
        }
      }
    }

    // Optional ArmoredSteel mid-pier collar ring on fortified high-seed bridges
    if (armoredPiers) {
      const collarY = Math.max(10, Math.min(pierH - 4, seamY + 5));
      grid.fillBox(px, collarY, pierZ, px + pierW - 1, collarY + 1, pierZ + pierD - 1, VoxelMaterial.ArmoredSteel);
    }

    // Optional pier base buttress spurs on viaduct/fortified variants
    if (bridgeVariant !== 'aqueduct' && (i === 0 || i === spanCount) && rng.chance(0.65)) {
      grid.fillBox(px + 3, 2, pierZ - 2, px + pierW - 4, 8, pierZ, VoxelMaterial.Stone);
      grid.fillBox(px + 3, 2, pierZ + pierD - 1, px + pierW - 4, 8, pierZ + pierD + 1, VoxelMaterial.Stone);
    }

    loadZones.push([px + Math.floor(pierW / 2), 6, pierZ + Math.floor(pierD / 2)]);
  }

  // Span arches & lintel girders between consecutive piers
  const archY = Math.max(8, pierH - 10);
  const deckY = pierH + 2;

  for (let i = 0; i < spanCount; i++) {
    const leftX = pierXs[i];
    const rightX = pierXs[i + 1] + pierW - 1;
    const midX = Math.floor((leftX + rightX) / 2);
    const archX = Math.max(1, Math.min(width - 29, midX - 14));

    stampIfAvailable(grid, modules, 'arch_span', archX, archY, pierZ + 1, {
      materialOverride: rng.chance(0.6) ? VoxelMaterial.Concrete : VoxelMaterial.Stone,
    });
    // Girder beam supporting roadway
    stampIfAvailable(grid, modules, 'beam_lintel', archX, deckY - 3, pierZ + 2, {
      materialOverride: VoxelMaterial.Concrete,
    });
  }

  // Continuous ribbed roadway deck across all spans
  for (let rx = startX; rx < startX + deckW; rx += 22) {
    const sx = Math.max(1, Math.min(width - 25, rx));
    const sz = Math.max(1, Math.min(depth - 25, Math.floor((depth - 24) / 2)));
    stampIfAvailable(grid, modules, 'slab_ribbed', sx, deckY, sz, {
      materialOverride: VoxelMaterial.Concrete,
    });
  }
  // Crop slab overhang to bridge roadway width/depth
  grid.fillBox(0, deckY, 0, width - 1, height - 1, deckZ0 - 1, VoxelMaterial.Air);
  grid.fillBox(0, deckY, deckZ1 + 1, width - 1, height - 1, depth - 1, VoxelMaterial.Air);
  grid.fillBox(0, deckY, 0, startX - 1, height - 1, depth - 1, VoxelMaterial.Air);
  grid.fillBox(startX + deckW, deckY, 0, width - 1, height - 1, depth - 1, VoxelMaterial.Air);

  // Solid roadway bed + parapet curbs (crenelated on fortified variants)
  grid.fillBox(startX, deckY, deckZ0, startX + deckW - 1, deckY + 2, deckZ1, VoxelMaterial.Concrete);
  grid.fillBox(startX, deckY + 3, deckZ0, startX + deckW - 1, deckY + 4, deckZ0 + 1, VoxelMaterial.Stone);
  grid.fillBox(startX, deckY + 3, deckZ1 - 1, startX + deckW - 1, deckY + 4, deckZ1, VoxelMaterial.Stone);
  if (crenelatedParapet && deckY + 5 < height - 1) {
    for (let x = startX; x < startX + deckW; x += 4) {
      grid.fillBox(x, deckY + 5, deckZ0, Math.min(startX + deckW - 1, x + 1), deckY + 5, deckZ0 + 1, VoxelMaterial.Stone);
      grid.fillBox(x, deckY + 5, deckZ1 - 1, Math.min(startX + deckW - 1, x + 1), deckY + 5, deckZ1, VoxelMaterial.Stone);
    }
  }

  // Keystone markers on arch crowns / middle pier cap
  if (rng.chance(0.7) && deckY + 9 < height) {
    const midPier = pierXs[Math.floor(pierXs.length / 2)];
    const ksX = Math.max(startX + 1, Math.min(startX + deckW - 10, midPier + 3));
    const ksZ = Math.floor((deckZ0 + deckZ1) / 2) - 4;
    grid.fillBox(ksX, deckY + 3, ksZ, ksX + 7, Math.min(height - 2, deckY + 7), ksZ + 7, VoxelMaterial.Keystone);
  }

  // Light exterior skin weathering on stone/concrete
  for (let y = 3; y < deckY + 4; y++) {
    for (let z = 1; z < depth - 1; z++) {
      for (let x = 1; x < width - 1; x++) {
        const m = grid.get(x, y, z) as VoxelMaterial;
        if (m !== VoxelMaterial.Concrete && m !== VoxelMaterial.Stone) continue;
        if (
          grid.get(x - 1, y, z) === VoxelMaterial.Air ||
          grid.get(x + 1, y, z) === VoxelMaterial.Air ||
          grid.get(x, y, z - 1) === VoxelMaterial.Air ||
          grid.get(x, y, z + 1) === VoxelMaterial.Air
        ) {
          if (rng.chance(0.05)) {
            grid.set(x, y, z, VoxelMaterial.Sandstone);
          }
        }
      }
    }
  }

  grid.markAllDirty();

  const playerSpawn: [number, number, number] = [
    0,
    2 * VOXEL_SIZE,
    (depth * 0.5) * VOXEL_SIZE + 4.5,
  ];

  return { grid, loadZones, playerSpawn };
}
