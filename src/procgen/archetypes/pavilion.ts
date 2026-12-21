import {
  ARCHETYPE_VARIANTS,
  VoxelMaterial,
  type ArchetypeBuildOptions,
  type SeededRng,
  type VoxBinModuleData,
} from '../../core';
import type { VoxelGrid } from '../../voxel/voxelGrid';
import {
  applyExteriorWeathering,
  clampGridSize,
  createGroundedGrid,
  fillCylinderRing,
  frontSpawn,
  pickArmor,
  pickVariant,
  stampIfAvailable,
  type ArchetypeBuildResult,
} from './common';
import {
  HEAVY_REACH_Y,
  addCenteredSpine,
  massAbove,
  steelSpineSide,
  structureTargetRegion,
  type PlanBox,
} from './armor';

type Column = { ix: number; iz: number; x: number; z: number };

const COL_W = 10;

/** Pedestal, shaft, abacus and optional weathered notch for one 10×10 column. */
function buildColumn(
  grid: VoxelGrid,
  rng: SeededRng,
  modules: Record<string, VoxBinModuleData>,
  pillarName: string,
  x: number,
  z: number,
  colH: number,
  mainMat: VoxelMaterial,
  trimMat: VoxelMaterial
): void {
  // Grounding pedestal collar on bedrock
  grid.fillBox(x, 2, z, x + COL_W - 1, 4, z + COL_W - 1, trimMat);
  stampIfAvailable(grid, modules, pillarName, x, 2, z, { materialOverride: mainMat });
  // Trim/cap column to colH
  if (colH < 24) {
    grid.fillBox(x, 2 + colH, z, x + COL_W - 1, 27, z + COL_W - 1, VoxelMaterial.Air);
  }
  // Solid interior core for dependable connectivity
  grid.fillBox(x + 1, 2, z + 1, x + COL_W - 2, 2 + colH, z + COL_W - 2, mainMat);
  // Abacus cap at top of column
  grid.fillBox(x - 1, colH, z - 1, x + COL_W, colH + 2, z + COL_W, trimMat);

  // Weathered sandstone notch band near base on selected columns
  if (rng.chance(0.6)) {
    const notchY = rng.int(4, 7);
    for (let y = notchY; y <= notchY + 2; y++) {
      for (let vz = z; vz < z + COL_W; vz++) {
        for (let vx = x; vx < x + COL_W; vx++) {
          if (grid.get(vx, y, vz) !== VoxelMaterial.Air && rng.chance(0.75)) {
            grid.set(vx, y, vz, VoxelMaterial.Sandstone);
          }
        }
      }
    }
  }
}

/** Light armor: a thin Armored Steel collar around the upper shaft (drill beneath it). */
function addColumnCollar(grid: VoxelGrid, x: number, z: number, y: number): void {
  for (let vy = y; vy <= y + 1; vy++) {
    for (let vz = z; vz < z + COL_W; vz++) {
      for (let vx = x; vx < x + COL_W; vx++) {
        const edge = vx === x || vx === x + COL_W - 1 || vz === z || vz === z + COL_W - 1;
        if (edge) grid.set(vx, vy, vz, VoxelMaterial.ArmoredSteel);
      }
    }
  }
}

/** Solid Keystone block (plus the stamped cap when the module exists). */
function addRoofCore(
  grid: VoxelGrid,
  modules: Record<string, VoxBinModuleData>,
  cx: number,
  y: number,
  cz: number
): void {
  const x0 = cx - 5;
  const z0 = cz - 5;
  stampIfAvailable(grid, modules, 'keystone_cap', x0, y, z0, { materialOverride: VoxelMaterial.Keystone });
  grid.fillBox(x0 + 2, y, z0 + 2, x0 + 7, Math.min(grid.height - 2, y + 5), z0 + 7, VoxelMaterial.Keystone);
}

/**
 * PAVILION — column grids and slab drops.
 * - colonnade: rectangular column grid under a ribbed slab, optional second tier and roof cap.
 * - temple:    a single-tier peristyle with a hollow gabled roof (pediments face the yard).
 * - rotunda:   a ring of columns carrying a circular entablature, drum and dome.
 *
 * Armor: light = Armored Steel collars on the upper shafts; heavy = a steel spine in every
 * column (at most six columns) from the bedrock into the roof, one load zone per column.
 */
export function buildPavilionArchetype(
  rng: SeededRng,
  modules: Record<string, VoxBinModuleData>,
  options?: ArchetypeBuildOptions
): ArchetypeBuildResult {
  const variant = pickVariant(rng, ARCHETYPE_VARIANTS.PAVILION, options);
  const armor = pickArmor(rng, options, 0.4);
  const heavy = armor === 'heavy';
  const rolledRoof = rng.pick(['flat', 'stepped', 'pyramid', 'domed'] as const);
  const useFluted = variant === 'temple' ? true : rng.chance(0.7);
  const pillarName = useFluted ? 'pillar_fluted' : 'pillar_square';
  const mainMat = rng.chance(0.7) ? VoxelMaterial.Concrete : VoxelMaterial.Stone;
  const trimMat = mainMat === VoxelMaterial.Concrete ? VoxelMaterial.Stone : VoxelMaterial.Concrete;
  // Heavy roofs sit above the drill reach band so the steel spines really carry them.
  const colH = heavy ? rng.int(20, 22) : rng.int(16, 22);

  const result =
    variant === 'rotunda'
      ? buildRotunda(rng, modules, heavy, colH, pillarName, mainMat, trimMat)
      : buildGridPavilion(rng, modules, variant, heavy, colH, rolledRoof, pillarName, mainMat, trimMat);

  const { grid, columns } = result;

  if (armor !== 'none') {
    for (const c of columns) addColumnCollar(grid, c.x, c.z, colH - 3);
  }

  const loadZones: Array<[number, number, number]> = columns.map((c) => [
    c.x + Math.floor(COL_W / 2),
    5,
    c.z + Math.floor(COL_W / 2),
  ]);

  if (heavy) {
    const side = steelSpineSide(massAbove(grid, HEAVY_REACH_Y + 1), columns.length, 1.45, 2, 4);
    const spineTop = Math.min(grid.height - 3, colH + 7);
    for (const c of columns) {
      const box: PlanBox = { x0: c.x, z0: c.z, x1: c.x + COL_W - 1, z1: c.z + COL_W - 1 };
      addCenteredSpine(grid, box, side, 2, spineTop);
    }
  }

  applyExteriorWeathering(grid, rng, 3, grid.height - 2, 0.06);
  grid.markAllDirty();

  return {
    grid,
    loadZones,
    playerSpawn: frontSpawn(grid.depth, 4.0),
    variant,
    armor,
    regions: [structureTargetRegion(grid, 'Pavilion')],
  };
}

type PavilionShell = { grid: VoxelGrid; columns: Column[] };

function buildGridPavilion(
  rng: SeededRng,
  modules: Record<string, VoxBinModuleData>,
  variant: 'colonnade' | 'temple',
  heavy: boolean,
  colH: number,
  rolledRoof: 'flat' | 'stepped' | 'pyramid' | 'domed',
  pillarName: string,
  mainMat: VoxelMaterial,
  trimMat: VoxelMaterial
): PavilionShell {
  const temple = variant === 'temple';
  let colsX: number = temple ? 3 : rng.pick([2, 3] as const);
  let colsZ: number = rng.pick([2, 3] as const);
  // Heavy pavilions stand on at most six spined columns (one C4 charge each).
  if (heavy && colsX * colsZ > 6) colsZ = 2;
  if (temple && !heavy && colsZ === 3 && rng.chance(0.5)) colsX = 4;
  const tiers = temple ? 1 : colsX === 3 && colsZ === 3 ? (rng.chance(0.45) ? 2 : 1) : rng.int(1, 2);
  const spacing = rng.int(18, 22);
  const roofStyle = temple ? 'gable' : rolledRoof;

  const footW = (colsX - 1) * spacing + COL_W;
  const footD = (colsZ - 1) * spacing + COL_W;
  const pad = temple ? 10 : 8;
  const tier2H = tiers === 2 ? rng.int(12, 16) : 0;
  const gableH = temple ? Math.ceil(footW / 4) + 2 : 0;

  const [width, height, depth] = clampGridSize(
    footW + pad * 2,
    colH + 10 + tier2H + Math.max(14, gableH + 4),
    footD + pad * 2
  );
  const grid = createGroundedGrid(width, height, depth);

  const startX = Math.floor((width - footW) / 2);
  const startZ = Math.floor((depth - footD) / 2);

  // Optional missing corner bay on 3x3 for asymmetry
  const missingKey =
    colsX === 3 && colsZ === 3 && rng.chance(0.4)
      ? `${rng.chance(0.5) ? 0 : 2},${rng.chance(0.5) ? 0 : 2}`
      : '';

  const columns: Column[] = [];
  for (let ix = 0; ix < colsX; ix++) {
    for (let iz = 0; iz < colsZ; iz++) {
      if (`${ix},${iz}` === missingKey) continue;
      const x = startX + ix * spacing;
      const z = startZ + iz * spacing;
      columns.push({ ix, iz, x, z });
      buildColumn(grid, rng, modules, pillarName, x, z, colH, mainMat, trimMat);
    }
  }

  // Beam lintels connecting adjacent columns
  const beamY = colH + 1;
  for (const col of columns) {
    const right = columns.find((c) => c.ix === col.ix + 1 && c.iz === col.iz);
    if (right) {
      const midX = Math.floor((col.x + right.x + COL_W) / 2);
      stampIfAvailable(grid, modules, 'beam_lintel', midX - 14, beamY, col.z + 1, { materialOverride: trimMat });
      grid.fillBox(col.x + 2, beamY, col.z + 2, right.x + COL_W - 3, beamY + 4, col.z + COL_W - 3, trimMat);
    }
    const down = columns.find((c) => c.ix === col.ix && c.iz === col.iz + 1);
    if (down) {
      const midZ = Math.floor((col.z + down.z + COL_W) / 2);
      stampIfAvailable(grid, modules, 'beam_lintel', col.x + 1, beamY, midZ - 14, {
        rotationY: 1,
        materialOverride: trimMat,
      });
      grid.fillBox(col.x + 2, beamY, col.z + 2, col.x + COL_W - 3, beamY + 4, down.z + COL_W - 3, trimMat);
    }
  }

  // Heavy ribbed slab roof spanning every present bay
  const slabY = beamY + 3;
  for (let ix = 0; ix < Math.max(1, colsX - 1); ix++) {
    for (let iz = 0; iz < Math.max(1, colsZ - 1); iz++) {
      const corners = [
        columns.find((c) => c.ix === ix && c.iz === iz),
        columns.find((c) => c.ix === ix + 1 && c.iz === iz),
        columns.find((c) => c.ix === ix && c.iz === iz + 1),
        columns.find((c) => c.ix === ix + 1 && c.iz === iz + 1),
      ].filter(Boolean);
      if (corners.length < 3) continue;

      const bayX = startX + ix * spacing;
      const bayZ = startZ + iz * spacing;
      const sx = Math.max(1, Math.min(width - 25, bayX + Math.floor((spacing + COL_W - 24) / 2)));
      const sz = Math.max(1, Math.min(depth - 25, bayZ + Math.floor((spacing + COL_W - 24) / 2)));
      stampIfAvailable(grid, modules, 'slab_ribbed', sx, slabY, sz, { materialOverride: mainMat });
      // Solid bond course bridging slab edges to beams
      grid.fillBox(
        bayX,
        slabY + 2,
        bayZ,
        Math.min(width - 2, bayX + spacing + COL_W - 1),
        Math.min(height - 2, slabY + 4),
        Math.min(depth - 2, bayZ + spacing + COL_W - 1),
        mainMat
      );
    }
  }

  let roofTopY = slabY + 5;

  // Optional 2nd story pavilion tier
  if (tiers === 2 && roofTopY + tier2H + 6 < height) {
    const t2BaseY = roofTopY;
    const t2Cols = columns.filter((c) => c.ix <= 1 && c.iz <= 1);
    const t2TopY = t2BaseY + tier2H - 3;
    for (const col of t2Cols) {
      grid.fillBox(col.x + 1, t2BaseY - 1, col.z + 1, col.x + COL_W - 2, t2TopY, col.z + COL_W - 2, mainMat);
      grid.fillBox(col.x, t2TopY - 1, col.z, col.x + COL_W - 1, t2TopY + 1, col.z + COL_W - 1, trimMat);
    }
    const maxX2 = Math.max(...t2Cols.map((c) => c.x + COL_W - 1));
    const minX2 = Math.min(...t2Cols.map((c) => c.x));
    const maxZ2 = Math.max(...t2Cols.map((c) => c.z + COL_W - 1));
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

  const midXRoof = Math.floor(width / 2);
  const midZRoof = Math.floor(depth / 2);
  if (roofStyle === 'gable') {
    // Hollow gabled roof, ridge along Z so the pediments face the player's yard.
    const gx0 = startX - 1;
    const gx1 = startX + footW;
    const gz0 = startZ - 1;
    const gz1 = startZ + footD;
    let ry = roofTopY;
    for (let i = 0; ry < height - 4; i++, ry++) {
      const a = gx0 + i * 2;
      const b = gx1 - i * 2;
      if (b - a < 3) break;
      grid.fillBox(a, ry, gz0, Math.min(b, a + 2), ry, gz1, trimMat);
      grid.fillBox(Math.max(a, b - 2), ry, gz0, b, ry, gz1, trimMat);
      // Solid triangular pediments at both ends
      grid.fillBox(a, ry, gz0, b, ry, gz0 + 1, mainMat);
      grid.fillBox(a, ry, gz1 - 1, b, ry, gz1, mainMat);
    }
    // Ridge acroterion core
    grid.fillBox(midXRoof - 2, ry - 1, gz0 + 2, midXRoof + 2, ry - 1, gz1 - 2, trimMat);
    grid.fillBox(midXRoof - 2, ry - 2, midZRoof - 3, midXRoof + 2, Math.min(height - 2, ry + 2), midZRoof + 3, VoxelMaterial.Keystone);
    return { grid, columns };
  }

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
          if (d2 <= rSq && d2 >= Math.max(0, rSq - 9) && x > 0 && x < width - 1 && z > 0 && z < depth - 1) {
            grid.set(x, layerY, z, trimMat);
          }
        }
      }
    }
  }

  // Rooftop Keystone / Core block (always present)
  addRoofCore(grid, modules, midXRoof, Math.min(height - 8, roofTopY - 2), midZRoof);
  return { grid, columns };
}

function buildRotunda(
  rng: SeededRng,
  modules: Record<string, VoxBinModuleData>,
  heavy: boolean,
  colH: number,
  pillarName: string,
  mainMat: VoxelMaterial,
  trimMat: VoxelMaterial
): PavilionShell {
  const count = heavy ? 6 : rng.pick([6, 8] as const);
  const ringR = count === 8 ? rng.int(17, 19) : rng.int(14, 16);
  const drumH = rng.int(4, 6);
  const domeR = ringR + 4;
  const domeH = Math.round(domeR * 0.62);
  const outerR = ringR + 7;

  const [width, height, depth] = clampGridSize(
    outerR * 2 + 16,
    colH + 4 + drumH + domeH + 10,
    outerR * 2 + 16
  );
  const grid = createGroundedGrid(width, height, depth);
  const cx = Math.floor(width / 2);
  const cz = Math.floor(depth / 2);

  // Ring of columns (first one faces the yard so the front reads symmetric)
  const columns: Column[] = [];
  const phase = rng.chance(0.5) ? 0 : Math.PI / count;
  for (let i = 0; i < count; i++) {
    const a = phase + (i / count) * Math.PI * 2 + Math.PI / 2;
    const x = Math.round(cx + Math.cos(a) * ringR) - COL_W / 2;
    const z = Math.round(cz + Math.sin(a) * ringR) - COL_W / 2;
    columns.push({ ix: i, iz: 0, x, z });
    buildColumn(grid, rng, modules, pillarName, x, z, colH, mainMat, trimMat);
  }

  // Circular entablature over the column heads
  const entY = colH + 1;
  fillCylinderRing(grid, cx, cz, entY, entY + 2, ringR + 7, ringR - 7, trimMat);
  fillCylinderRing(grid, cx, cz, entY + 3, entY + 3, ringR + 7, ringR + 5, mainMat); // cornice lip
  // Drum
  const drumY0 = entY + 3;
  const drumY1 = drumY0 + drumH - 1;
  fillCylinderRing(grid, cx, cz, drumY0, drumY1, ringR + 4, ringR + 1, mainMat);
  // Dome shell (2 thick), flattened hemisphere
  const domeY0 = drumY1 + 1;
  for (let dy = 0; dy < domeH; dy++) {
    const t = dy / domeH;
    const r = domeR * Math.sqrt(Math.max(0, 1 - t * t));
    // The last two courses close the crown solid so the lantern sits on the shell.
    const tn = (dy + 1) / domeH;
    const rNext = domeR * Math.sqrt(Math.max(0, 1 - tn * tn));
    const inner = dy >= domeH - 2 ? 0 : Math.max(0, Math.min(r - 2.4, rNext - 1.6));
    fillCylinderRing(grid, cx, cz, domeY0 + dy, domeY0 + dy, Math.max(4, r), inner, trimMat);
  }
  // Lantern crowned by the Keystone core
  const lanternY = domeY0 + domeH;
  fillCylinderRing(grid, cx, cz, lanternY, lanternY + 1, 4, 2, mainMat);
  grid.fillBox(cx - 2, lanternY, cz - 2, cx + 2, Math.min(height - 3, lanternY + 4), cz + 2, VoxelMaterial.Keystone);
  return { grid, columns };
}
