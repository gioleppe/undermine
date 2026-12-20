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

type FortressVariant = 'gatehouse' | 'keep' | 'redoubt';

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

function addBattlements(
  grid: VoxelGrid,
  x0: number,
  z0: number,
  x1: number,
  z1: number,
  y: number,
  mat: VoxelMaterial
): void {
  if (y + 1 >= grid.height - 1) return;
  for (let x = x0; x <= x1; x++) {
    if ((x - x0) % 4 < 2) {
      grid.fillBox(x, y, z0, x, y + 1, z0 + 1, mat);
      grid.fillBox(x, y, z1 - 1, x, y + 1, z1, mat);
    }
  }
  for (let z = z0; z <= z1; z++) {
    if ((z - z0) % 4 < 2) {
      grid.fillBox(x0, y, z, x0 + 1, y + 1, z, mat);
      grid.fillBox(x1 - 1, y, z, x1, y + 1, z, mat);
    }
  }
}

function buildGatehouse(
  rng: SeededRng,
  modules: Record<string, VoxBinModuleData>
): ArchetypeBuildResult {
  const mainMat = rng.chance(0.6) ? VoxelMaterial.Concrete : VoxelMaterial.Stone;
  const trimMat = mainMat === VoxelMaterial.Concrete ? VoxelMaterial.Stone : VoxelMaterial.Concrete;
  const towerW = rng.int(12, 14);
  const towerD = rng.int(14, 16);
  const gateW = rng.int(14, 18);
  const towerH = rng.int(24, 28);
  const totalW = towerW * 2 + gateW;

  const [width, height, depth] = clampGridSize(totalW + 20, towerH + 18, towerD + 22);
  const grid = new VoxelGrid(width, height, depth);
  grid.fillBox(0, 0, 0, width - 1, 1, depth - 1, VoxelMaterial.Bedrock);

  const x0 = Math.floor((width - totalW) / 2);
  const z0 = Math.floor((depth - towerD) / 2);
  const z1 = z0 + towerD - 1;
  const leftX1 = x0 + towerW - 1;
  const rightX0 = x0 + towerW + gateW;
  const rightX1 = rightX0 + towerW - 1;
  const loadZones: Array<[number, number, number]> = [];

  // Build twin flanking bastions
  for (const [tx0, tx1] of [
    [x0, leftX1],
    [rightX0, rightX1],
  ]) {
    // Armored steel base plinth collar
    grid.fillBox(tx0 - 1, 2, z0 - 1, tx1 + 1, 4, z1 + 1, VoxelMaterial.ArmoredSteel);
    fillHollowBox(grid, tx0, 5, z0, tx1, 2 + towerH, z1, 3, mainMat);

    // Mid-height armored structural collar band
    const collarY = 12;
    fillHollowBox(grid, tx0 - 1, collarY, z0 - 1, tx1 + 1, collarY + 2, z1 + 1, 2, VoxelMaterial.ArmoredSteel);

    // Drillable sandstone seam tucked between armored collars on outer faces
    for (let y = 5; y <= 8; y++) {
      for (let z = z0; z <= z1; z++) {
        for (let x = tx0; x <= tx1; x++) {
          if (grid.get(x, y, z) === mainMat && rng.chance(0.75)) {
            grid.set(x, y, z, VoxelMaterial.Sandstone);
          }
        }
      }
    }

    // Solid roof slab & crenelations
    const roofY = 2 + towerH;
    grid.fillBox(tx0, roofY - 1, z0, tx1, roofY + 1, z1, trimMat);
    addBattlements(grid, tx0, z0, tx1, z1, roofY + 2, trimMat);

    // Corner armored ribs
    for (let y = 5; y < roofY; y += 2) {
      grid.set(tx0, y, z0, VoxelMaterial.Rebar);
      grid.set(tx1, y, z0, VoxelMaterial.Rebar);
      grid.set(tx0, y, z1, VoxelMaterial.Rebar);
      grid.set(tx1, y, z1, VoxelMaterial.Rebar);
    }

    loadZones.push([Math.floor((tx0 + tx1) / 2), 6, z1 - 1]);
  }

  // Central gate bridge connecting twin bastions
  const gateDeckY = 15;
  const gateRoofY = gateDeckY + 7;
  const gateZ0 = z0 + 2;
  const gateZ1 = z1 - 2;
  const midX = Math.floor((leftX1 + rightX0) / 2);

  stampIfAvailable(grid, modules, 'arch_span', midX - 14, 3, z0 + 2, {
    materialOverride: trimMat,
  });
  // Solid bridge deck over the arch
  grid.fillBox(leftX1 - 1, gateDeckY, gateZ0, rightX0 + 1, gateDeckY + 3, gateZ1, mainMat);
  // Armored steel vault ribs under the gate deck
  for (let rx = leftX1 + 2; rx <= rightX0 - 2; rx += 4) {
    grid.fillBox(rx, gateDeckY - 1, gateZ0, rx + 1, gateDeckY + 1, gateZ1, VoxelMaterial.ArmoredSteel);
  }
  // Upper gatehouse command chamber
  fillHollowBox(grid, leftX1 + 1, gateDeckY + 3, gateZ0, rightX0 - 1, gateRoofY, gateZ1, 2, mainMat);
  grid.fillBox(leftX1, gateRoofY, gateZ0, rightX0, gateRoofY + 1, gateZ1, trimMat);
  addBattlements(grid, leftX1 + 1, gateZ0, rightX0 - 1, gateZ1, gateRoofY + 2, trimMat);

  // Clear central gate passage at ground level
  grid.fillBox(leftX1 + 2, 2, z0 - 2, rightX0 - 2, 11, z1 + 2, VoxelMaterial.Air);

  // Keystone command cores atop central deck and twin bastions
  grid.fillBox(midX - 2, gateDeckY + 4, Math.floor((gateZ0 + gateZ1) / 2) - 2, midX + 2, gateDeckY + 7, Math.floor((gateZ0 + gateZ1) / 2) + 2, VoxelMaterial.Keystone);
  grid.fillBox(x0 + 4, 2 + towerH + 2, z0 + 5, x0 + 7, Math.min(height - 3, 2 + towerH + 5), z0 + 8, VoxelMaterial.Keystone);
  grid.fillBox(rightX0 + 4, 2 + towerH + 2, z0 + 5, rightX0 + 7, Math.min(height - 3, 2 + towerH + 5), z0 + 8, VoxelMaterial.Keystone);

  grid.markAllDirty();

  const playerSpawn: [number, number, number] = [
    0,
    2 * VOXEL_SIZE,
    (depth * 0.5) * VOXEL_SIZE + 4.4,
  ];
  return { grid, loadZones, playerSpawn };
}

function buildConcentricKeep(
  rng: SeededRng,
  _modules: Record<string, VoxBinModuleData>
): ArchetypeBuildResult {
  const mainMat = rng.chance(0.55) ? VoxelMaterial.Concrete : VoxelMaterial.Stone;
  const trimMat = mainMat === VoxelMaterial.Concrete ? VoxelMaterial.Stone : VoxelMaterial.Concrete;
  const outerHalf = rng.int(18, 21);
  const keepHalf = rng.int(9, 11);
  const outerWallH = rng.int(11, 13);
  const keepH = rng.int(26, 30);

  const [width, height, depth] = clampGridSize(outerHalf * 2 + 20, keepH + 18, outerHalf * 2 + 20);
  const grid = new VoxelGrid(width, height, depth);
  grid.fillBox(0, 0, 0, width - 1, 1, depth - 1, VoxelMaterial.Bedrock);

  const cx = Math.floor(width / 2);
  const cz = Math.floor(depth / 2);
  const loadZones: Array<[number, number, number]> = [];

  // Outer curtain wall ring
  const ox0 = cx - outerHalf;
  const ox1 = cx + outerHalf;
  const oz0 = cz - outerHalf;
  const oz1 = cz + outerHalf;
  fillHollowBox(grid, ox0, 2, oz0, ox1, 2 + outerWallH, oz1, 3, mainMat);
  // Armored corner collars on outer curtain
  for (const [bx, bz] of [
    [ox0, oz0],
    [ox1 - 4, oz0],
    [ox0, oz1 - 4],
    [ox1 - 4, oz1 - 4],
  ]) {
    grid.fillBox(bx, 2, bz, bx + 4, 2 + outerWallH + 2, bz + 4, VoxelMaterial.ArmoredSteel);
  }
  addBattlements(grid, ox0, oz0, ox1, oz1, 3 + outerWallH, trimMat);

  // Drillable sandstone breach sections on outer curtain walls
  for (let y = 3; y <= 6; y++) {
    for (let x = ox0 + 8; x <= ox1 - 8; x++) {
      if (grid.get(x, y, oz1) === mainMat) grid.set(x, y, oz1, VoxelMaterial.Sandstone);
      if (grid.get(x, y, oz0) === mainMat) grid.set(x, y, oz0, VoxelMaterial.Sandstone);
    }
  }

  // Front entrance cutout through outer wall
  grid.fillBox(cx - 4, 2, oz1 - 4, cx + 4, 10, oz1 + 1, VoxelMaterial.Air);

  // Elevated central keep with prominent ArmoredSteel base plinth & vault ribs
  const kx0 = cx - keepHalf;
  const kx1 = cx + keepHalf;
  const kz0 = cz - keepHalf;
  const kz1 = cz + keepHalf;
  grid.fillBox(kx0 - 1, 2, kz0 - 1, kx1 + 1, 5, kz1 + 1, VoxelMaterial.ArmoredSteel);
  fillHollowBox(grid, kx0, 6, kz0, kx1, 2 + keepH, kz1, 3, mainMat);

  // Keep sandstone base course above steel plinth (drillable)
  for (let y = 6; y <= 9; y++) {
    for (let z = kz0; z <= kz1; z++) {
      for (let x = kx0; x <= kx1; x++) {
        if (grid.get(x, y, z) === mainMat && rng.chance(0.65)) {
          grid.set(x, y, z, VoxelMaterial.Sandstone);
        }
      }
    }
  }

  // Armored steel structural collar & horizontal vault ribs
  const midY = Math.floor(keepH * 0.55);
  fillHollowBox(grid, kx0 - 1, midY, kz0 - 1, kx1 + 1, midY + 2, kz1 + 1, 2, VoxelMaterial.ArmoredSteel);

  // Cross-walls tying keep to outer curtain for monolithic ground stability
  grid.fillBox(cx - 2, 2, oz0 + 2, cx + 2, 8, kz0, trimMat);
  grid.fillBox(kx1, 2, cz - 2, ox1 - 2, 8, cz + 2, trimMat);
  grid.fillBox(ox0 + 2, 2, cz - 2, kx0, 8, cz + 2, trimMat);

  // Upper keep roof slab & command cupola
  const roofY = 2 + keepH;
  grid.fillBox(kx0, roofY - 1, kz0, kx1, roofY + 1, kz1, trimMat);
  addBattlements(grid, kx0, kz0, kx1, kz1, roofY + 2, trimMat);

  // Keystone command core in central upper keep
  grid.fillBox(cx - 3, roofY + 2, cz - 3, cx + 3, Math.min(height - 3, roofY + 6), cz + 3, VoxelMaterial.Keystone);

  loadZones.push([cx - 8, 5, oz1 - 1]);
  loadZones.push([cx + 8, 5, oz1 - 1]);
  loadZones.push([ox0 + 1, 5, cz]);
  loadZones.push([ox1 - 1, 5, cz]);

  grid.markAllDirty();

  const playerSpawn: [number, number, number] = [
    0,
    2 * VOXEL_SIZE,
    (depth * 0.5) * VOXEL_SIZE + 4.5,
  ];
  return { grid, loadZones, playerSpawn };
}

function buildArmoredRedoubt(
  rng: SeededRng,
  modules: Record<string, VoxBinModuleData>
): ArchetypeBuildResult {
  const mainMat = rng.chance(0.7) ? VoxelMaterial.Concrete : VoxelMaterial.Stone;
  const trimMat = mainMat === VoxelMaterial.Concrete ? VoxelMaterial.Stone : VoxelMaterial.Concrete;
  const halfW = rng.int(16, 19);
  const halfD = rng.int(14, 17);
  const wallH = rng.int(16, 20);

  const [width, height, depth] = clampGridSize(halfW * 2 + 20, wallH + 22, halfD * 2 + 20);
  const grid = new VoxelGrid(width, height, depth);
  grid.fillBox(0, 0, 0, width - 1, 1, depth - 1, VoxelMaterial.Bedrock);

  const cx = Math.floor(width / 2);
  const cz = Math.floor(depth / 2);
  const x0 = cx - halfW;
  const x1 = cx + halfW;
  const z0 = cz - halfD;
  const z1 = cz + halfD;
  const loadZones: Array<[number, number, number]> = [];

  // Heavy armored steel base plinth
  grid.fillBox(x0 - 1, 2, z0 - 1, x1 + 1, 4, z1 + 1, VoxelMaterial.ArmoredSteel);

  // Casemate main body
  fillHollowBox(grid, x0, 5, z0, x1, 2 + wallH, z1, 4, mainMat);

  // Chamfer corner bastions
  const bSize = 6;
  for (const [bx, bz] of [
    [x0 - 2, z0 - 2],
    [x1 - bSize + 2, z0 - 2],
    [x0 - 2, z1 - bSize + 2],
    [x1 - bSize + 2, z1 - bSize + 2],
  ]) {
    grid.fillBox(bx, 2, bz, bx + bSize, 2 + wallH + 2, bz + bSize, trimMat);
    grid.fillBox(bx, 4, bz, bx + bSize, 6, bz + bSize, VoxelMaterial.ArmoredSteel);
  }

  // Drillable sandstone casemate seam on front/rear/side walls
  for (let y = 5; y <= 8; y++) {
    for (let x = x0 + 6; x <= x1 - 6; x++) {
      if (grid.get(x, y, z1) === mainMat) grid.set(x, y, z1, VoxelMaterial.Sandstone);
      if (grid.get(x, y, z0) === mainMat) grid.set(x, y, z0, VoxelMaterial.Sandstone);
    }
    for (let z = z0 + 6; z <= z1 - 6; z++) {
      if (grid.get(x0, y, z) === mainMat) grid.set(x0, y, z, VoxelMaterial.Sandstone);
      if (grid.get(x1, y, z) === mainMat) grid.set(x1, y, z, VoxelMaterial.Sandstone);
    }
  }

  // Armored steel structural rib bands across front & rear walls
  for (let rx = x0 + 8; rx <= x1 - 8; rx += 8) {
    grid.fillBox(rx, 5, z1 - 1, rx + 1, 2 + wallH, z1 + 1, VoxelMaterial.ArmoredSteel);
    grid.fillBox(rx, 5, z0 - 1, rx + 1, 2 + wallH, z0 + 1, VoxelMaterial.ArmoredSteel);
  }

  // Roof slab with stamped ribs
  const roofY = 2 + wallH;
  stampIfAvailable(grid, modules, 'slab_ribbed', cx - 12, roofY, cz - 12, {
    materialOverride: trimMat,
  });
  grid.fillBox(x0, roofY, z0, x1, roofY + 2, z1, mainMat);
  addBattlements(grid, x0, z0, x1, z1, roofY + 3, trimMat);

  // Raised central armored command cupola
  const cupHalf = 7;
  const cupTop = Math.min(height - 7, roofY + 10);
  fillHollowBox(grid, cx - cupHalf, roofY + 2, cz - cupHalf, cx + cupHalf, cupTop, cz + cupHalf, 2, VoxelMaterial.ArmoredSteel);
  grid.fillBox(cx - cupHalf - 1, cupTop, cz - cupHalf - 1, cx + cupHalf + 1, cupTop + 1, cz + cupHalf + 1, trimMat);

  // Keystone command cores inside and atop cupola
  grid.fillBox(cx - 2, roofY + 3, cz - 2, cx + 2, Math.min(cupTop - 1, roofY + 6), cz + 2, VoxelMaterial.Keystone);
  if (cupTop + 5 < height - 1) {
    grid.fillBox(cx - 2, cupTop + 2, cz - 2, cx + 2, cupTop + 5, cz + 2, VoxelMaterial.Keystone);
  }

  loadZones.push([cx, 6, z1 - 1]);
  loadZones.push([cx, 6, z0 + 1]);
  loadZones.push([x0 + 1, 6, cz]);
  loadZones.push([x1 - 1, 6, cz]);

  grid.markAllDirty();

  const playerSpawn: [number, number, number] = [
    0,
    2 * VOXEL_SIZE,
    (depth * 0.5) * VOXEL_SIZE + 4.4,
  ];
  return { grid, loadZones, playerSpawn };
}

export function buildFortressArchetype(
  rng: SeededRng,
  modules: Record<string, VoxBinModuleData>
): ArchetypeBuildResult {
  const variant: FortressVariant = rng.pick(['gatehouse', 'keep', 'redoubt'] as const);
  switch (variant) {
    case 'gatehouse':
      return buildGatehouse(rng, modules);
    case 'keep':
      return buildConcentricKeep(rng, modules);
    case 'redoubt':
      return buildArmoredRedoubt(rng, modules);
  }
}
