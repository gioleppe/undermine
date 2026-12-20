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

export function buildPavilionArchetype(
  rng: SeededRng,
  modules: Record<string, VoxBinModuleData>
): ArchetypeBuildResult {
  const styleVariant = rng.pick(['colonnade', 'temple', 'rotunda'] as const);
  const roofStyle = rng.pick(['flat', 'stepped', 'pyramid', 'domed'] as const);
  const colsX = styleVariant === 'rotunda' ? 3 : rng.pick([2, 3] as const);
  const colsZ = styleVariant === 'rotunda' ? 3 : rng.pick([2, 3] as const);
  const tiers =
    styleVariant === 'temple'
      ? 2
      : colsX === 3 && colsZ === 3
      ? rng.chance(0.45)
        ? 2
        : 1
      : rng.int(1, 2);
  const spacing = rng.int(18, 22);
  const colW = 10;
  const useFluted = styleVariant === 'temple' ? true : rng.chance(0.7);
  const pillarName = useFluted ? 'pillar_fluted' : 'pillar_square';
  const mainMat = rng.chance(0.7) ? VoxelMaterial.Concrete : VoxelMaterial.Stone;
  const trimMat = mainMat === VoxelMaterial.Concrete ? VoxelMaterial.Stone : VoxelMaterial.Concrete;
  const colH = rng.int(16, 22);
  const roofCores = rng.chance(0.75);

  const footW = (colsX - 1) * spacing + colW;
  const footD = (colsZ - 1) * spacing + colW;
  const pad = styleVariant === 'temple' ? 10 : 8;

  const tier2H = tiers === 2 ? rng.int(12, 16) : 0;
  const [width, height, depth] = clampGridSize(
    footW + pad * 2,
    colH + 10 + tier2H + (roofCores || roofStyle === 'domed' || roofStyle === 'pyramid' ? 14 : 6),
    footD + pad * 2
  );

  const grid = new VoxelGrid(width, height, depth);
  grid.fillBox(0, 0, 0, width - 1, 1, depth - 1, VoxelMaterial.Bedrock);

  const startX = Math.floor((width - footW) / 2);
  const startZ = Math.floor((depth - footD) / 2);
  const loadZones: Array<[number, number, number]> = [];

  // Optional missing corner bay on 3x3 for asymmetry
  const missingKey =
    colsX === 3 && colsZ === 3 && rng.chance(0.4)
      ? `${rng.chance(0.5) ? 0 : 2},${rng.chance(0.5) ? 0 : 2}`
      : '';

  const presentCols: Array<{ ix: number; iz: number; x: number; z: number }> = [];
  for (let ix = 0; ix < colsX; ix++) {
    for (let iz = 0; iz < colsZ; iz++) {
      if (`${ix},${iz}` === missingKey) continue;
      const x = startX + ix * spacing;
      const z = startZ + iz * spacing;
      presentCols.push({ ix, iz, x, z });

      // Grounding pedestal collar on bedrock
      grid.fillBox(x, 2, z, x + colW - 1, 4, z + colW - 1, trimMat);
      stampIfAvailable(grid, modules, pillarName, x, 2, z, {
        materialOverride: mainMat,
      });
      // Trim/cap column to colH
      if (colH < 24) {
        grid.fillBox(x, 2 + colH, z, x + colW - 1, 27, z + colW - 1, VoxelMaterial.Air);
      }
      // Solid interior core for dependable connectivity
      grid.fillBox(x + 1, 2, z + 1, x + colW - 2, 2 + colH, z + colW - 2, mainMat);
      // Abacus cap at top of column
      grid.fillBox(x - 1, colH, z - 1, x + colW, colH + 2, z + colW, trimMat);

      // Weathered sandstone notch band near base on selected columns
      if (rng.chance(0.6)) {
        const notchY = rng.int(4, 7);
        for (let y = notchY; y <= notchY + 2; y++) {
          for (let vz = z; vz < z + colW; vz++) {
            for (let vx = x; vx < x + colW; vx++) {
              if (grid.get(vx, y, vz) !== VoxelMaterial.Air && rng.chance(0.75)) {
                grid.set(vx, y, vz, VoxelMaterial.Sandstone);
              }
            }
          }
        }
      }

      loadZones.push([x + Math.floor(colW / 2), 5, z + Math.floor(colW / 2)]);
    }
  }

  // Beam lintels connecting adjacent columns
  const beamY = colH + 1;
  for (const col of presentCols) {
    const right = presentCols.find((c) => c.ix === col.ix + 1 && c.iz === col.iz);
    if (right) {
      const midX = Math.floor((col.x + right.x + colW) / 2);
      stampIfAvailable(grid, modules, 'beam_lintel', midX - 14, beamY, col.z + 1, {
        materialOverride: trimMat,
      });
      grid.fillBox(col.x + 2, beamY, col.z + 2, right.x + colW - 3, beamY + 4, col.z + colW - 3, trimMat);
    }
    const down = presentCols.find((c) => c.ix === col.ix && c.iz === col.iz + 1);
    if (down) {
      const midZ = Math.floor((col.z + down.z + colW) / 2);
      stampIfAvailable(grid, modules, 'beam_lintel', col.x + 1, beamY, midZ - 14, {
        rotationY: 1,
        materialOverride: trimMat,
      });
      grid.fillBox(col.x + 2, beamY, col.z + 2, col.x + colW - 3, beamY + 4, down.z + colW - 3, trimMat);
    }
  }

  // Heavy ribbed slab roof spanning every present bay
  const slabY = beamY + 3;
  for (let ix = 0; ix < Math.max(1, colsX - 1); ix++) {
    for (let iz = 0; iz < Math.max(1, colsZ - 1); iz++) {
      // Check if at least 3 corners exist so slab isn't floating
      const corners = [
        presentCols.find((c) => c.ix === ix && c.iz === iz),
        presentCols.find((c) => c.ix === ix + 1 && c.iz === iz),
        presentCols.find((c) => c.ix === ix && c.iz === iz + 1),
        presentCols.find((c) => c.ix === ix + 1 && c.iz === iz + 1),
      ].filter(Boolean);
      if (corners.length < 3) continue;

      const bayX = startX + ix * spacing;
      const bayZ = startZ + iz * spacing;
      const sx = Math.max(1, Math.min(width - 25, bayX + Math.floor((spacing + colW - 24) / 2)));
      const sz = Math.max(1, Math.min(depth - 25, bayZ + Math.floor((spacing + colW - 24) / 2)));
      stampIfAvailable(grid, modules, 'slab_ribbed', sx, slabY, sz, {
        materialOverride: mainMat,
      });
      // Solid bond course bridging slab edges to beams
      grid.fillBox(
        bayX,
        slabY + 2,
        bayZ,
        Math.min(width - 2, bayX + spacing + colW - 1),
        Math.min(height - 2, slabY + 4),
        Math.min(depth - 2, bayZ + spacing + colW - 1),
        mainMat
      );
    }
  }

  let roofTopY = slabY + 5;

  // Optional 2nd story pavilion tier
  if (tiers === 2 && roofTopY + tier2H + 6 < height) {
    const t2BaseY = roofTopY;
    const t2Cols = presentCols.filter((c) => c.ix <= 1 && c.iz <= 1);
    const t2TopY = t2BaseY + tier2H - 3;
    for (const col of t2Cols) {
      grid.fillBox(col.x + 1, t2BaseY - 1, col.z + 1, col.x + colW - 2, t2TopY, col.z + colW - 2, mainMat);
      grid.fillBox(col.x, t2TopY - 1, col.z, col.x + colW - 1, t2TopY + 1, col.z + colW - 1, trimMat);
    }
    const maxX2 = Math.max(...t2Cols.map((c) => c.x + colW - 1));
    const minX2 = Math.min(...t2Cols.map((c) => c.x));
    const maxZ2 = Math.max(...t2Cols.map((c) => c.z + colW - 1));
    const minZ2 = Math.min(...t2Cols.map((c) => c.z));

    stampIfAvailable(
      grid,
      modules,
      'slab_ribbed',
      Math.floor((minX2 + maxX2) / 2) - 12,
      t2TopY,
      Math.floor((minZ2 + maxZ2) / 2) - 12,
      { materialOverride: trimMat }
    );
    grid.fillBox(minX2, t2TopY + 1, minZ2, maxX2, Math.min(height - 2, t2TopY + 4), maxZ2, mainMat);
    roofTopY = Math.min(height - 2, t2TopY + 5);
  }

  // Optional rooftop style cap (stepped, pyramid, or domed)
  const midXRoof = Math.floor(width / 2);
  const midZRoof = Math.floor(depth / 2);
  if (roofStyle === 'stepped' && roofTopY + 5 < height) {
    const rHalf = Math.max(6, Math.floor(Math.min(footW, footD) * 0.28));
    grid.fillBox(
      Math.max(1, midXRoof - rHalf),
      roofTopY,
      Math.max(1, midZRoof - rHalf),
      Math.min(width - 2, midXRoof + rHalf),
      Math.min(height - 2, roofTopY + 2),
      Math.min(depth - 2, midZRoof + rHalf),
      trimMat
    );
    roofTopY = Math.min(height - 2, roofTopY + 2);
  } else if (roofStyle === 'pyramid' && roofTopY + 8 < height) {
    let half = Math.max(8, Math.floor(Math.min(footW, footD) * 0.3));
    let ry = roofTopY;
    while (half >= 3 && ry < height - 4) {
      grid.fillBox(
        Math.max(1, midXRoof - half),
        ry,
        Math.max(1, midZRoof - half),
        Math.min(width - 2, midXRoof + half),
        ry,
        Math.min(depth - 2, midZRoof + half),
        trimMat
      );
      half -= 2;
      ry++;
    }
    roofTopY = Math.min(height - 5, ry);
  } else if (roofStyle === 'domed' && roofTopY + 9 < height) {
    const domeR = Math.max(7, Math.min(11, Math.floor(Math.min(footW, footD) * 0.26)));
    for (let dy = 0; dy <= domeR - 2; dy++) {
      const layerY = roofTopY + dy;
      if (layerY >= height - 3) break;
      const rSq = domeR * domeR - dy * dy * 1.4;
      if (rSq <= 4) break;
      const r = Math.sqrt(rSq);
      for (let z = Math.floor(midZRoof - r); z <= Math.ceil(midZRoof + r); z++) {
        for (let x = Math.floor(midXRoof - r); x <= Math.ceil(midXRoof + r); x++) {
          const dx = x - midXRoof;
          const dz = z - midZRoof;
          const d2 = dx * dx + dz * dz;
          if (d2 <= rSq && d2 >= Math.max(0, rSq - 9)) {
            if (x > 0 && x < width - 1 && z > 0 && z < depth - 1) {
              grid.set(x, layerY, z, trimMat);
            }
          }
        }
      }
    }
  }

  // Optional rooftop Keystone / Core blocks
  if (roofCores && roofTopY + 6 < height) {
    const cx = Math.floor(width / 2) - 5;
    const cz = Math.floor(depth / 2) - 5;
    stampIfAvailable(grid, modules, 'keystone_cap', cx, roofTopY - 2, cz, {
      materialOverride: VoxelMaterial.Keystone,
    });
    grid.fillBox(cx + 2, roofTopY - 2, cz + 2, cx + 7, Math.min(height - 2, roofTopY + 3), cz + 7, VoxelMaterial.Keystone);
  }

  // Light exterior skin weathering
  for (let y = 3; y < height - 1; y++) {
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
          if (rng.chance(0.06)) {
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
    (depth * 0.5) * VOXEL_SIZE + 4.0,
  ];

  return { grid, loadZones, playerSpawn };
}
