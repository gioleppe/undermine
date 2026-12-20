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

type TowerVariant = 'campanile' | 'spire' | 'silo';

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

function fillHollowBox(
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

function applyExteriorWeathering(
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

function fillCylinderRing(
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
        if (d2 <= outerSq && d2 >= innerSq) {
          grid.set(x, y, z, mat);
        }
      }
    }
  }
}

function buildCampanile(
  rng: SeededRng,
  modules: Record<string, VoxBinModuleData>
): ArchetypeBuildResult {
  const tierCount = rng.pick([3, 4] as const);
  const armoredCollar = rng.chance(0.45);
  const mainMat = rng.chance(0.55) ? VoxelMaterial.Stone : VoxelMaterial.Concrete;
  const trimMat = mainMat === VoxelMaterial.Stone ? VoxelMaterial.Concrete : VoxelMaterial.Stone;
  const baseHalf = rng.int(10, 12);
  const tierH = tierCount === 4 ? rng.int(9, 11) : rng.int(11, 13);

  const footprint = baseHalf * 2 + 12;
  const [width, height, depth] = clampGridSize(
    footprint + 14,
    tierCount * tierH + 20,
    footprint + 14
  );

  const grid = new VoxelGrid(width, height, depth);
  grid.fillBox(0, 0, 0, width - 1, 1, depth - 1, VoxelMaterial.Bedrock);

  const cx = Math.floor(width / 2);
  const cz = Math.floor(depth / 2);
  const loadZones: Array<[number, number, number]> = [];

  // Grounding plinth
  grid.fillBox(cx - baseHalf - 1, 2, cz - baseHalf - 1, cx + baseHalf + 1, 4, cz + baseHalf + 1, trimMat);

  let yCursor = 2;
  let currentHalf = baseHalf;
  let belfryY = 2;

  for (let t = 0; t < tierCount; t++) {
    const tTop = Math.min(height - 12, yCursor + tierH - 1);
    const wallT = Math.max(2, 4 - (t >= 2 ? 1 : 0));
    const isBelfry = t === tierCount - 1;
    const x0 = cx - currentHalf;
    const x1 = cx + currentHalf;
    const z0 = cz - currentHalf;
    const z1 = cz + currentHalf;

    fillHollowBox(grid, x0, yCursor, z0, x1, tTop, z1, wallT, mainMat);

    // Corner piers for crisp vertical silhouette
    const pierS = wallT + 1;
    grid.fillBox(x0, yCursor, z0, x0 + pierS, tTop, z0 + pierS, trimMat);
    grid.fillBox(x1 - pierS, yCursor, z0, x1, tTop, z0 + pierS, trimMat);
    grid.fillBox(x0, yCursor, z1 - pierS, x0 + pierS, tTop, z1, trimMat);
    grid.fillBox(x1 - pierS, yCursor, z1 - pierS, x1, tTop, z1, trimMat);

    // Optional buttresses on lowest tier
    if (t === 0 && rng.chance(0.75)) {
      stampIfAvailable(grid, modules, 'buttress', Math.max(1, x0 - 10), 2, cz - 4, {
        rotationY: 2,
        materialOverride: trimMat,
      });
      stampIfAvailable(grid, modules, 'buttress', Math.min(width - 15, x1 - 3), 2, cz - 4, {
        rotationY: 0,
        materialOverride: trimMat,
      });
    }

    // Window / belfry arch openings on upper tiers
    if (t >= 1) {
      const openW = Math.max(1, Math.floor(currentHalf * 0.32));
      const openY0 = yCursor + 2;
      const openY1 = Math.max(openY0 + 1, tTop - 2);
      grid.fillBox(cx - openW, openY0, z0 - 1, cx + openW, openY1, z1 + 1, VoxelMaterial.Air);
      grid.fillBox(x0 - 1, openY0, cz - openW, x1 + 1, openY1, cz + openW, VoxelMaterial.Air);
    }

    // Floor slab / cornice ledge between tiers
    grid.fillBox(x0 - 1, tTop - 1, z0 - 1, x1 + 1, tTop, z1 + 1, trimMat);

    // Weak sandstone seam on ground tier so drilling undermines cleanly
    if (t === 0) {
      const seamY = rng.int(5, 8);
      for (let y = seamY; y <= Math.min(tTop - 2, seamY + 2); y++) {
        for (let z = z0; z <= z1; z++) {
          for (let x = x0; x <= x1; x++) {
            const m = grid.get(x, y, z) as VoxelMaterial;
            if ((m === mainMat || m === trimMat) && rng.chance(0.7)) {
              grid.set(x, y, z, VoxelMaterial.Sandstone);
            }
          }
        }
      }

      // Optional armored steel collar bands on corner piers (keeps mid-walls drillable!)
      if (armoredCollar) {
        const collarY = 4;
        grid.fillBox(x0, collarY, z0, x0 + 2, collarY + 2, z0 + 2, VoxelMaterial.ArmoredSteel);
        grid.fillBox(x1 - 2, collarY, z0, x1, collarY + 2, z0 + 2, VoxelMaterial.ArmoredSteel);
        grid.fillBox(x0, collarY, z1 - 2, x0 + 2, collarY + 2, z1, VoxelMaterial.ArmoredSteel);
        grid.fillBox(x1 - 2, collarY, z1 - 2, x1, collarY + 2, z1, VoxelMaterial.ArmoredSteel);
      }

      loadZones.push([cx, 6, z1 - 1]);
      loadZones.push([cx, 6, z0 + 1]);
      loadZones.push([x0 + 1, 6, cz]);
      loadZones.push([x1 - 1, 6, cz]);
    }

    // Vertical rebar inside middle piers
    if (t <= 1) {
      for (let y = yCursor + 1; y < tTop; y++) {
        grid.set(x0 + 1, y, z0 + 1, VoxelMaterial.Rebar);
        grid.set(x1 - 1, y, z1 - 1, VoxelMaterial.Rebar);
      }
    }

    if (isBelfry) {
      belfryY = Math.max(2, yCursor - 1);
    }

    yCursor = tTop + 1;
    currentHalf = Math.max(6, currentHalf - rng.int(1, 2));
  }

  // Keystone command core seated inside the belfry lantern deck
  grid.fillBox(
    cx - 2,
    Math.min(height - 9, belfryY),
    cz - 2,
    cx + 2,
    Math.min(height - 6, belfryY + 3),
    cz + 2,
    VoxelMaterial.Keystone
  );

  // Pyramid cap or stepped lantern spire
  const capStyle = rng.pick(['pyramid', 'lantern'] as const);
  let capHalf = currentHalf + 1;
  let capY = yCursor;
  if (capStyle === 'pyramid') {
    while (capHalf >= 2 && capY < height - 2) {
      grid.fillBox(cx - capHalf, capY, cz - capHalf, cx + capHalf, capY, cz + capHalf, trimMat);
      capY++;
      if (capY < height - 2 && capHalf > 3) {
        grid.fillBox(cx - capHalf, capY, cz - capHalf, cx + capHalf, capY, cz + capHalf, mainMat);
        capY++;
      }
      capHalf -= 2;
    }
    if (capY < height - 1) {
      grid.fillBox(cx - 1, capY, cz - 1, cx + 1, Math.min(height - 2, capY + 2), cz + 1, VoxelMaterial.Keystone);
    }
  } else {
    const lHalf = Math.max(4, currentHalf - 1);
    const lTop = Math.min(height - 4, capY + 5);
    fillHollowBox(grid, cx - lHalf, capY, cz - lHalf, cx + lHalf, lTop, cz + lHalf, 2, trimMat);
    grid.fillBox(cx - lHalf - 1, lTop, cz - lHalf - 1, cx + lHalf + 1, Math.min(height - 2, lTop + 1), cz + lHalf + 1, mainMat);
    grid.fillBox(cx - 2, capY + 1, cz - 2, cx + 2, Math.min(height - 3, capY + 4), cz + 2, VoxelMaterial.Keystone);
  }

  applyExteriorWeathering(grid, rng, 3, yCursor, 0.08);
  grid.markAllDirty();

  const playerSpawn: [number, number, number] = [
    0,
    2 * VOXEL_SIZE,
    (depth * 0.5) * VOXEL_SIZE + 4.2,
  ];
  return { grid, loadZones, playerSpawn };
}

function buildCantileverSpire(
  rng: SeededRng,
  modules: Record<string, VoxBinModuleData>
): ArchetypeBuildResult {
  const mainMat = rng.chance(0.65) ? VoxelMaterial.Concrete : VoxelMaterial.Stone;
  const trimMat = mainMat === VoxelMaterial.Concrete ? VoxelMaterial.Stone : VoxelMaterial.Concrete;
  const useArmored = rng.chance(0.65);
  const shaftHalf = rng.int(7, 8);
  const deckHalf = shaftHalf + rng.int(4, 6);
  const shaftTopY = rng.int(26, 32);
  const deckH = rng.int(8, 10);

  const [width, height, depth] = clampGridSize(
    deckHalf * 2 + 20,
    shaftTopY + deckH + 18,
    deckHalf * 2 + 20
  );

  const grid = new VoxelGrid(width, height, depth);
  grid.fillBox(0, 0, 0, width - 1, 1, depth - 1, VoxelMaterial.Bedrock);

  const cx = Math.floor(width / 2);
  const cz = Math.floor(depth / 2);
  const loadZones: Array<[number, number, number]> = [];

  // Flared base pedestal with 4 diagonal/cardinal legs
  const baseHalf = shaftHalf + 3;
  grid.fillBox(cx - baseHalf, 2, cz - baseHalf, cx + baseHalf, 5, cz + baseHalf, trimMat);
  const pillarName = rng.chance(0.5) ? 'pillar_fluted' : 'pillar_square';
  stampIfAvailable(grid, modules, pillarName, cx - 5, 2, cz - 5, {
    materialOverride: mainMat,
  });

  // Solid central shaft core up to cantilevered deck
  fillHollowBox(
    grid,
    cx - shaftHalf,
    2,
    cz - shaftHalf,
    cx + shaftHalf,
    shaftTopY,
    cz + shaftHalf,
    4,
    mainMat
  );
  // Internal floor plates / bracing inside shaft
  for (let y = 10; y < shaftTopY; y += 8) {
    grid.fillBox(cx - shaftHalf, y, cz - shaftHalf, cx + shaftHalf, y + 1, cz + shaftHalf, trimMat);
  }

  // Ground-level drillable sandstone band across shaft base
  const seamY = rng.int(6, 9);
  for (let y = seamY; y <= seamY + 2; y++) {
    for (let z = cz - shaftHalf; z <= cz + shaftHalf; z++) {
      for (let x = cx - shaftHalf; x <= cx + shaftHalf; x++) {
        if (grid.get(x, y, z) === mainMat && rng.chance(0.75)) {
          grid.set(x, y, z, VoxelMaterial.Sandstone);
        }
      }
    }
  }

  // Optional armored collar bracing around mid-shaft
  if (useArmored) {
    const braceY = Math.floor(shaftTopY * 0.45);
    fillHollowBox(
      grid,
      cx - shaftHalf - 1,
      braceY,
      cz - shaftHalf - 1,
      cx + shaftHalf + 1,
      braceY + 2,
      cz + shaftHalf + 1,
      2,
      VoxelMaterial.ArmoredSteel
    );
  }

  // Stepped corbelled brackets fanning out to support the cantilevered deck
  const corbelSteps = 3;
  for (let s = 0; s < corbelSteps; s++) {
    const cy = shaftTopY - corbelSteps * 2 + s * 2;
    const ch = shaftHalf + Math.round(((deckHalf - shaftHalf) * (s + 1)) / (corbelSteps + 1));
    grid.fillBox(cx - ch, cy, cz - ch, cx + ch, cy + 1, cz + ch, trimMat);
    // Thin rebar/steel ribs along cardinal axes
    grid.fillBox(cx - 1, cy, cz - ch, cx + 1, cy + 1, cz + ch, useArmored ? VoxelMaterial.ArmoredSteel : VoxelMaterial.Rebar);
    grid.fillBox(cx - ch, cy, cz - 1, cx + ch, cy + 1, cz + 1, useArmored ? VoxelMaterial.ArmoredSteel : VoxelMaterial.Rebar);
  }

  // Cantilevered observation / clock / radar deck
  const deckY0 = shaftTopY;
  const deckY1 = Math.min(height - 12, deckY0 + deckH - 1);
  grid.fillBox(cx - deckHalf, deckY0, cz - deckHalf, cx + deckHalf, deckY0 + 2, cz + deckHalf, mainMat);
  fillHollowBox(
    grid,
    cx - deckHalf,
    deckY0 + 3,
    cz - deckHalf,
    cx + deckHalf,
    deckY1 - 2,
    cz + deckHalf,
    2,
    mainMat
  );
  // Panoramic slit windows on all 4 sides
  const winY0 = deckY0 + 4;
  const winY1 = Math.max(winY0 + 1, deckY1 - 4);
  grid.fillBox(cx - deckHalf + 4, winY0, cz - deckHalf - 1, cx + deckHalf - 4, winY1, cz + deckHalf + 1, VoxelMaterial.Air);
  grid.fillBox(cx - deckHalf - 1, winY0, cz - deckHalf + 4, cx + deckHalf + 1, winY1, cz + deckHalf - 4, VoxelMaterial.Air);

  // Heavy deck roof slab + radar vanes / clock housing
  grid.fillBox(cx - deckHalf - 1, deckY1 - 1, cz - deckHalf - 1, cx + deckHalf + 1, deckY1 + 1, cz + deckHalf + 1, trimMat);
  const topY = deckY1 + 2;

  // Keystone core inside observation deck and upper lantern
  grid.fillBox(cx - 2, deckY0 + 3, cz - 2, cx + 2, Math.min(deckY1 - 1, deckY0 + 6), cz + 2, VoxelMaterial.Keystone);
  const lanternTop = Math.min(height - 3, topY + 6);
  grid.fillBox(cx - 3, topY, cz - 3, cx + 3, Math.min(height - 4, topY + 3), cz + 3, VoxelMaterial.Keystone);
  // Stepped spire / radar mast
  grid.fillBox(cx - 1, topY + 3, cz - 1, cx + 1, lanternTop, cz + 1, VoxelMaterial.Rebar);
  if (rng.chance(0.7) && topY + 4 < height - 2) {
    // Radar crossbar arms
    grid.fillBox(cx - 7, topY + 4, cz, cx + 7, topY + 4, cz, useArmored ? VoxelMaterial.ArmoredSteel : VoxelMaterial.Rebar);
  }

  loadZones.push([cx, 7, cz + shaftHalf]);
  loadZones.push([cx, 7, cz - shaftHalf]);
  loadZones.push([cx - shaftHalf, 7, cz]);
  loadZones.push([cx + shaftHalf, 7, cz]);

  applyExteriorWeathering(grid, rng, 3, deckY1, 0.06);
  grid.markAllDirty();

  const playerSpawn: [number, number, number] = [
    0,
    2 * VOXEL_SIZE,
    (depth * 0.5) * VOXEL_SIZE + 4.2,
  ];
  return { grid, loadZones, playerSpawn };
}

function buildArmoredSilo(
  rng: SeededRng,
  _modules: Record<string, VoxBinModuleData>
): ArchetypeBuildResult {
  const outerR = rng.int(10, 12);
  const innerR = outerR - 4;
  const siloH = rng.int(34, 42);

  const [width, height, depth] = clampGridSize(
    outerR * 2 + 24,
    siloH + 18,
    outerR * 2 + 24
  );

  const grid = new VoxelGrid(width, height, depth);
  grid.fillBox(0, 0, 0, width - 1, 1, depth - 1, VoxelMaterial.Bedrock);

  const cx = Math.floor(width / 2);
  const cz = Math.floor(depth / 2);
  const loadZones: Array<[number, number, number]> = [];

  // Heavy cylindrical concrete/stone silo body
  const mainMat = rng.chance(0.7) ? VoxelMaterial.Concrete : VoxelMaterial.Stone;
  fillCylinderRing(grid, cx, cz, 2, siloH, outerR, innerR, mainMat);

  // Solid base plinth skirt
  fillCylinderRing(grid, cx, cz, 2, 5, outerR + 2, innerR - 1, VoxelMaterial.Stone);

  // Prominent ArmoredSteel structural collar rings around lower & mid silo
  const ringYs = [6, 15, Math.min(siloH - 6, 26)];
  for (const ry of ringYs) {
    fillCylinderRing(grid, cx, cz, ry, ry + 2, outerR + 1, outerR - 2, VoxelMaterial.ArmoredSteel);
  }

  // Leave drillable sandstone/concrete bays around lower skirt between cardinal ribs
  const seamY = 3;
  for (let y = seamY; y <= 5; y++) {
    for (let z = cz - outerR - 2; z <= cz + outerR + 2; z++) {
      for (let x = cx - outerR - 2; x <= cx + outerR + 2; x++) {
        const dx = x - cx;
        const dz = z - cz;
        if (Math.abs(dx) <= 2 || Math.abs(dz) <= 2) continue;
        if (grid.get(x, y, z) === VoxelMaterial.Stone && rng.chance(0.8)) {
          grid.set(x, y, z, VoxelMaterial.Sandstone);
        }
      }
    }
  }

  // 4 external vertical buttress ribs along cardinal axes
  for (let y = 2; y <= siloH - 2; y++) {
    const ribMat = y % 9 < 3 ? VoxelMaterial.ArmoredSteel : VoxelMaterial.Rebar;
    grid.fillBox(cx - 1, y, cz - outerR - 2, cx + 1, y, cz - outerR + 1, ribMat);
    grid.fillBox(cx - 1, y, cz + outerR - 1, cx + 1, y, cz + outerR + 2, ribMat);
    grid.fillBox(cx - outerR - 2, y, cz - 1, cx - outerR + 1, y, cz + 1, ribMat);
    grid.fillBox(cx + outerR - 1, y, cz - 1, cx + outerR + 2, y, cz + 1, ribMat);
  }

  // Internal horizontal slab floors for solidity and mass
  for (let fy = 14; fy <= siloH - 8; fy += 10) {
    fillCylinderRing(grid, cx, cz, fy, fy + 1, outerR - 1, 0, VoxelMaterial.Concrete);
  }

  // Upper crown ring + stepped industrial cap
  const crownY = siloH;
  fillCylinderRing(grid, cx, cz, crownY - 2, crownY + 1, outerR + 2, 0, mainMat);
  fillCylinderRing(grid, cx, cz, crownY + 2, crownY + 4, outerR - 2, 3, VoxelMaterial.ArmoredSteel);

  // Keystone command/reactor core seated in upper deck lantern
  grid.fillBox(
    cx - 3,
    crownY + 2,
    cz - 3,
    cx + 3,
    Math.min(height - 3, crownY + 6),
    cz + 3,
    VoxelMaterial.Keystone
  );
  // Secondary upper-ring keystone markers on opposite sides
  if (crownY + 6 < height - 1) {
    grid.fillBox(cx - outerR + 2, crownY + 2, cz - 1, cx - outerR + 4, crownY + 4, cz + 1, VoxelMaterial.Keystone);
    grid.fillBox(cx + outerR - 4, crownY + 2, cz - 1, cx + outerR - 2, crownY + 4, cz + 1, VoxelMaterial.Keystone);
  }

  // Load zones near drillable diagonal lower bays
  const diag = Math.round(outerR * 0.7);
  loadZones.push([cx + diag, 4, cz + diag]);
  loadZones.push([cx - diag, 4, cz + diag]);
  loadZones.push([cx + diag, 4, cz - diag]);
  loadZones.push([cx - diag, 4, cz - diag]);

  applyExteriorWeathering(grid, rng, 3, siloH, 0.06);
  grid.markAllDirty();

  const playerSpawn: [number, number, number] = [
    0,
    2 * VOXEL_SIZE,
    (depth * 0.5) * VOXEL_SIZE + 4.4,
  ];
  return { grid, loadZones, playerSpawn };
}

export function buildTowerArchetype(
  rng: SeededRng,
  modules: Record<string, VoxBinModuleData>
): ArchetypeBuildResult {
  const variant: TowerVariant = rng.pick(['campanile', 'spire', 'silo'] as const);
  switch (variant) {
    case 'campanile':
      return buildCampanile(rng, modules);
    case 'spire':
      return buildCantileverSpire(rng, modules);
    case 'silo':
      return buildArmoredSilo(rng, modules);
  }
}
