import {
  ARCHETYPE_VARIANTS,
  VoxelMaterial,
  type ArchetypeBuildOptions,
  type ArmorLevel,
  type SeededRng,
  type VoxBinModuleData,
} from '../../core';
import type { VoxelGrid } from '../../voxel/voxelGrid';
import {
  clampGridSize,
  createGroundedGrid,
  fillHollowBox,
  frontSpawn,
  pickArmor,
  pickVariant,
  stampIfAvailable,
  type ArchetypeBuildResult,
} from './common';
import {
  HEAVY_REACH_Y,
  addCenteredSpine,
  cutGallery,
  gallerySpineSide,
  massAbove,
  structureTargetRegion,
  type PlanBox,
} from './armor';

type FortressShell = Pick<ArchetypeBuildResult, 'grid' | 'loadZones'>;

/**
 * Materials for the armored works of a fortress at a given armor level. With armor
 * 'none' the plinths turn to dressed stone and the collars / ribs to rebar.
 */
function armorMats(armor: ArmorLevel): { plinth: VoxelMaterial; band: VoxelMaterial } {
  return armor === 'none'
    ? { plinth: VoxelMaterial.Stone, band: VoxelMaterial.Rebar }
    : { plinth: VoxelMaterial.ArmoredSteel, band: VoxelMaterial.ArmoredSteel };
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

/** Heavy armor: gallery + spined pillars, one load zone per pillar (at `zoneY`). */
function armorGallery(
  grid: VoxelGrid,
  area: PlanBox,
  galY0: number,
  galY1: number,
  pillars: PlanBox[],
  jacket: VoxelMaterial,
  spineTop: number,
  zoneY: number,
  loadZones: Array<[number, number, number]>
): void {
  cutGallery(grid, area, galY0, galY1, pillars, jacket);
  const area0 = (pillars[0].x1 - pillars[0].x0 + 1) * (pillars[0].z1 - pillars[0].z0 + 1);
  const side = gallerySpineSide(massAbove(grid, HEAVY_REACH_Y + 1), massAbove(grid, galY1 + 1), pillars.length, area0, 3);
  for (const b of pillars) {
    const [x, z] = addCenteredSpine(grid, b, side, 2, spineTop);
    loadZones.push([x + Math.floor(side / 2), zoneY, z + Math.floor(side / 2)]);
  }
}

/**
 * Gatehouse: twin flanking towers joined by a gate bridge and command chamber.
 * Heavy: a gallery slots through both towers just above the plinths; each tower stands on
 * two spined piers (its outer wall and the gate jamb), four load zones in total.
 */
function buildGatehouse(rng: SeededRng, modules: Record<string, VoxBinModuleData>, armor: ArmorLevel): FortressShell {
  const { plinth, band } = armorMats(armor);
  const mainMat = rng.chance(0.6) ? VoxelMaterial.Concrete : VoxelMaterial.Stone;
  const trimMat = mainMat === VoxelMaterial.Concrete ? VoxelMaterial.Stone : VoxelMaterial.Concrete;
  const towerW = rng.int(12, 14);
  const towerD = rng.int(14, 16);
  const gateW = rng.int(14, 18);
  const towerH = rng.int(24, 28);
  const totalW = towerW * 2 + gateW;

  const [width, height, depth] = clampGridSize(totalW + 20, towerH + 18, towerD + 22);
  const grid = createGroundedGrid(width, height, depth);

  const x0 = Math.floor((width - totalW) / 2);
  const z0 = Math.floor((depth - towerD) / 2);
  const z1 = z0 + towerD - 1;
  const leftX1 = x0 + towerW - 1;
  const rightX0 = x0 + towerW + gateW;
  const rightX1 = rightX0 + towerW - 1;
  const loadZones: Array<[number, number, number]> = [];
  const towers: Array<[number, number]> = [
    [x0, leftX1],
    [rightX0, rightX1],
  ];

  for (const [tx0, tx1] of towers) {
    // Armored base plinth collar
    grid.fillBox(tx0 - 1, 2, z0 - 1, tx1 + 1, 4, z1 + 1, plinth);
    fillHollowBox(grid, tx0, 5, z0, tx1, 2 + towerH, z1, 3, mainMat);

    // Mid-height armored structural collar band
    const collarY = 12;
    fillHollowBox(grid, tx0 - 1, collarY, z0 - 1, tx1 + 1, collarY + 2, z1 + 1, 2, band);

    // Drillable sandstone seam tucked between the plinth and the collar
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

    // Corner rebar ribs
    for (let y = 5; y < roofY; y += 2) {
      grid.set(tx0, y, z0, VoxelMaterial.Rebar);
      grid.set(tx1, y, z0, VoxelMaterial.Rebar);
      grid.set(tx0, y, z1, VoxelMaterial.Rebar);
      grid.set(tx1, y, z1, VoxelMaterial.Rebar);
    }
  }

  // Central gate bridge connecting twin bastions
  const gateDeckY = 15;
  const gateRoofY = gateDeckY + 7;
  const gateZ0 = z0 + 2;
  const gateZ1 = z1 - 2;
  const midX = Math.floor((leftX1 + rightX0) / 2);
  const midZ = Math.floor((gateZ0 + gateZ1) / 2);

  stampIfAvailable(grid, modules, 'arch_span', midX - 14, 3, z0 + 2, { materialOverride: trimMat });
  // Solid bridge deck over the arch
  grid.fillBox(leftX1 - 1, gateDeckY, gateZ0, rightX0 + 1, gateDeckY + 3, gateZ1, mainMat);
  // Vault ribs under the gate deck
  for (let rx = leftX1 + 2; rx <= rightX0 - 2; rx += 4) {
    grid.fillBox(rx, gateDeckY - 1, gateZ0, rx + 1, gateDeckY + 1, gateZ1, band);
  }
  // Upper gatehouse command chamber
  fillHollowBox(grid, leftX1 + 1, gateDeckY + 3, gateZ0, rightX0 - 1, gateRoofY, gateZ1, 2, mainMat);
  grid.fillBox(leftX1, gateRoofY, gateZ0, rightX0, gateRoofY + 1, gateZ1, trimMat);
  addBattlements(grid, leftX1 + 1, gateZ0, rightX0 - 1, gateZ1, gateRoofY + 2, trimMat);
  // Portcullis slot over the passage
  grid.fillBox(leftX1 + 2, gateDeckY - 3, gateZ1 - 1, rightX0 - 2, gateDeckY - 1, gateZ1, VoxelMaterial.Rebar);

  // Clear central gate passage at ground level
  grid.fillBox(leftX1 + 2, 2, z0 - 2, rightX0 - 2, 11, z1 + 2, VoxelMaterial.Air);

  // Keystone command cores on the gate roof and atop the twin towers
  grid.fillBox(midX - 2, gateRoofY + 2, midZ - 2, midX + 2, gateRoofY + 4, midZ + 2, VoxelMaterial.Keystone);
  grid.fillBox(x0 + 4, 2 + towerH + 2, z0 + 5, x0 + 7, Math.min(height - 3, 2 + towerH + 5), z0 + 8, VoxelMaterial.Keystone);
  grid.fillBox(rightX0 + 4, 2 + towerH + 2, z0 + 5, rightX0 + 7, Math.min(height - 3, 2 + towerH + 5), z0 + 8, VoxelMaterial.Keystone);

  if (armor === 'heavy') {
    const zc = Math.floor((z0 + z1) / 2);
    const pillars: PlanBox[] = [
      { x0, z0: zc - 3, x1: x0 + 4, z1: zc + 3 },
      { x0: leftX1 - 4, z0: zc - 3, x1: leftX1, z1: zc + 3 },
      { x0: rightX0, z0: zc - 3, x1: rightX0 + 4, z1: zc + 3 },
      { x0: rightX1 - 4, z0: zc - 3, x1: rightX1, z1: zc + 3 },
    ];
    armorGallery(
      grid,
      { x0: x0 - 2, z0: z0 - 2, x1: rightX1 + 2, z1: z1 + 2 },
      5,
      9,
      pillars,
      mainMat,
      2 + towerH - 1,
      7,
      loadZones
    );
  } else {
    loadZones.push([Math.floor((x0 + leftX1) / 2), 6, z1 - 1]);
    loadZones.push([Math.floor((rightX0 + rightX1) / 2), 6, z1 - 1]);
    loadZones.push([leftX1 - 1, 6, Math.floor((z0 + z1) / 2)]);
    loadZones.push([rightX0 + 1, 6, Math.floor((z0 + z1) / 2)]);
  }

  return { grid, loadZones };
}

/**
 * Keep: a low curtain wall around a tall central keep tied to it by cross-walls.
 * Heavy: the keep's ground storey is slotted by a gallery so it stands on four spined
 * corner piers; the curtain stays (it carries nothing).
 */
function buildConcentricKeep(rng: SeededRng, armor: ArmorLevel): FortressShell {
  const { plinth, band } = armorMats(armor);
  const mainMat = rng.chance(0.55) ? VoxelMaterial.Concrete : VoxelMaterial.Stone;
  const trimMat = mainMat === VoxelMaterial.Concrete ? VoxelMaterial.Stone : VoxelMaterial.Concrete;
  const outerHalf = rng.int(18, 21);
  const keepHalf = rng.int(9, 11);
  // A heavy keep is the prize: a lower curtain keeps the attention on the keep itself.
  const outerWallH = armor === 'heavy' ? rng.int(9, 11) : rng.int(11, 13);
  const keepH = armor === 'heavy' ? rng.int(28, 32) : rng.int(26, 30);

  const [width, height, depth] = clampGridSize(outerHalf * 2 + 20, keepH + 18, outerHalf * 2 + 20);
  const grid = createGroundedGrid(width, height, depth);

  const cx = Math.floor(width / 2);
  const cz = Math.floor(depth / 2);
  const loadZones: Array<[number, number, number]> = [];

  // Outer curtain wall ring
  const ox0 = cx - outerHalf;
  const ox1 = cx + outerHalf;
  const oz0 = cz - outerHalf;
  const oz1 = cz + outerHalf;
  fillHollowBox(grid, ox0, 2, oz0, ox1, 2 + outerWallH, oz1, 3, mainMat);
  // Armored corner towers on the outer curtain
  for (const [bx, bz] of [
    [ox0, oz0],
    [ox1 - 4, oz0],
    [ox0, oz1 - 4],
    [ox1 - 4, oz1 - 4],
  ]) {
    grid.fillBox(bx, 2, bz, bx + 4, 2 + outerWallH + 2, bz + 4, plinth);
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

  // Elevated central keep with an armored base plinth
  const kx0 = cx - keepHalf;
  const kx1 = cx + keepHalf;
  const kz0 = cz - keepHalf;
  const kz1 = cz + keepHalf;
  fillHollowBox(grid, kx0 - 1, 2, kz0 - 1, kx1 + 1, 5, kz1 + 1, 5, plinth);
  fillHollowBox(grid, kx0, 6, kz0, kx1, 2 + keepH, kz1, 4, mainMat);
  // Intermediate keep floors (great hall / solar) give the keep its heft
  for (let fy = 14; fy < 2 + keepH - 4; fy += 8) {
    grid.fillBox(kx0 + 4, fy, kz0 + 4, kx1 - 4, fy + 1, kz1 - 4, trimMat);
  }
  // Arrow slits on the keep faces
  for (let sy = 16; sy < 2 + keepH - 4; sy += 8) {
    grid.fillBox(cx - 1, sy, kz0 - 1, cx + 1, sy + 3, kz1 + 1, VoxelMaterial.Air);
    grid.fillBox(kx0 - 1, sy, cz - 1, kx1 + 1, sy + 3, cz + 1, VoxelMaterial.Air);
  }

  // Keep sandstone base course above the plinth (drillable)
  for (let y = 6; y <= 9; y++) {
    for (let z = kz0; z <= kz1; z++) {
      for (let x = kx0; x <= kx1; x++) {
        if (grid.get(x, y, z) === mainMat && rng.chance(0.65)) {
          grid.set(x, y, z, VoxelMaterial.Sandstone);
        }
      }
    }
  }

  // Structural collar band at mid-height
  const midY = Math.floor(keepH * 0.55);
  fillHollowBox(grid, kx0 - 1, midY, kz0 - 1, kx1 + 1, midY + 2, kz1 + 1, 2, band);

  // Cross-walls tying keep to outer curtain for monolithic ground stability
  // (kept below the keep's gallery on heavy keeps so they never carry it)
  const crossTop = armor === 'heavy' ? 5 : 8;
  grid.fillBox(cx - 2, 2, oz0 + 2, cx + 2, crossTop, kz0, trimMat);
  grid.fillBox(kx1, 2, cz - 2, ox1 - 2, crossTop, cz + 2, trimMat);
  grid.fillBox(ox0 + 2, 2, cz - 2, kx0, crossTop, cz + 2, trimMat);

  // Upper keep roof slab & command cupola
  const roofY = 2 + keepH;
  grid.fillBox(kx0, roofY - 1, kz0, kx1, roofY + 1, kz1, trimMat);
  addBattlements(grid, kx0, kz0, kx1, kz1, roofY + 2, trimMat);

  // Keystone command core in central upper keep
  grid.fillBox(cx - 3, roofY + 2, cz - 3, cx + 3, Math.min(height - 3, roofY + 6), cz + 3, VoxelMaterial.Keystone);

  if (armor === 'heavy') {
    const p = 4;
    const pillars: PlanBox[] = [
      { x0: kx0, z0: kz0, x1: kx0 + p, z1: kz0 + p },
      { x0: kx1 - p, z0: kz0, x1: kx1, z1: kz0 + p },
      { x0: kx0, z0: kz1 - p, x1: kx0 + p, z1: kz1 },
      { x0: kx1 - p, z0: kz1 - p, x1: kx1, z1: kz1 },
    ];
    armorGallery(
      grid,
      { x0: kx0 - 1, z0: kz0 - 1, x1: kx1 + 1, z1: kz1 + 1 },
      6,
      10,
      pillars,
      mainMat,
      roofY - 1,
      8,
      loadZones
    );
  } else {
    loadZones.push([cx - 8, 5, oz1 - 1]);
    loadZones.push([cx + 8, 5, oz1 - 1]);
    loadZones.push([ox0 + 1, 5, cz]);
    loadZones.push([ox1 - 1, 5, cz]);
  }

  return { grid, loadZones };
}

/**
 * Redoubt: a squat casemate with chamfered corner bastions, ribbed walls and an armored
 * command cupola. Heavy: an embrasure gallery leaves only the four spined bastions.
 */
function buildArmoredRedoubt(rng: SeededRng, modules: Record<string, VoxBinModuleData>, armor: ArmorLevel): FortressShell {
  const { plinth, band } = armorMats(armor);
  const heavy = armor === 'heavy';
  const mainMat = rng.chance(0.7) ? VoxelMaterial.Concrete : VoxelMaterial.Stone;
  const trimMat = mainMat === VoxelMaterial.Concrete ? VoxelMaterial.Stone : VoxelMaterial.Concrete;
  const cupolaMat = armor === 'none' ? trimMat : VoxelMaterial.ArmoredSteel;
  const halfW = rng.int(16, 19);
  const halfD = rng.int(14, 17);
  // Heavy roofs sit above the drill reach band so the bastion spines really carry them.
  const wallH = heavy ? 20 : rng.int(16, 20);

  const [width, height, depth] = clampGridSize(halfW * 2 + 20, wallH + 22, halfD * 2 + 20);
  const grid = createGroundedGrid(width, height, depth);

  const cx = Math.floor(width / 2);
  const cz = Math.floor(depth / 2);
  const x0 = cx - halfW;
  const x1 = cx + halfW;
  const z0 = cz - halfD;
  const z1 = cz + halfD;
  const loadZones: Array<[number, number, number]> = [];

  // Armored base plinth
  grid.fillBox(x0 - 1, 2, z0 - 1, x1 + 1, 4, z1 + 1, plinth);

  // Casemate main body
  fillHollowBox(grid, x0, 5, z0, x1, 2 + wallH, z1, 4, mainMat);

  // Chamfered corner bastions with an armored band
  const bSize = 6;
  const bastions: PlanBox[] = [];
  for (const [bx, bz] of [
    [x0 - 2, z0 - 2],
    [x1 - bSize + 2, z0 - 2],
    [x0 - 2, z1 - bSize + 2],
    [x1 - bSize + 2, z1 - bSize + 2],
  ]) {
    grid.fillBox(bx, 2, bz, bx + bSize, 2 + wallH + 2, bz + bSize, trimMat);
    grid.fillBox(bx, 4, bz, bx + bSize, 6, bz + bSize, band);
    bastions.push({ x0: bx, z0: bz, x1: bx + bSize, z1: bz + bSize });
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

  // Structural rib bands across front & rear walls (they stop short of the plinth, so a
  // drilled seam always separates them from the ground)
  for (let rx = x0 + 8; rx <= x1 - 8; rx += 8) {
    grid.fillBox(rx, 9, z1 - 1, rx + 1, 2 + wallH, z1 + 1, band);
    grid.fillBox(rx, 9, z0 - 1, rx + 1, 2 + wallH, z0 + 1, band);
  }

  // Roof slab with stamped ribs
  const roofY = 2 + wallH;
  stampIfAvailable(grid, modules, 'slab_ribbed', cx - 12, roofY, cz - 12, { materialOverride: trimMat });
  grid.fillBox(x0, roofY, z0, x1, roofY + 2, z1, mainMat);
  addBattlements(grid, x0, z0, x1, z1, roofY + 3, trimMat);

  // Raised central armored command cupola
  const cupHalf = 7;
  const cupTop = Math.min(height - 7, roofY + 10);
  fillHollowBox(grid, cx - cupHalf, roofY + 2, cz - cupHalf, cx + cupHalf, cupTop, cz + cupHalf, 2, cupolaMat);
  grid.fillBox(cx - cupHalf - 1, cupTop, cz - cupHalf - 1, cx + cupHalf + 1, cupTop + 1, cz + cupHalf + 1, trimMat);
  // Vision slits around the cupola
  grid.fillBox(cx - 3, roofY + 6, cz - cupHalf, cx + 3, roofY + 7, cz + cupHalf, VoxelMaterial.Air);
  grid.fillBox(cx - cupHalf, roofY + 6, cz - 3, cx + cupHalf, roofY + 7, cz + 3, VoxelMaterial.Air);

  // Keystone command cores inside and atop cupola
  grid.fillBox(cx - 2, roofY + 3, cz - 2, cx + 2, Math.min(cupTop - 1, roofY + 6), cz + 2, VoxelMaterial.Keystone);
  if (cupTop + 5 < height - 1) {
    grid.fillBox(cx - 2, cupTop + 2, cz - 2, cx + 2, cupTop + 5, cz + 2, VoxelMaterial.Keystone);
  }

  if (heavy) {
    armorGallery(
      grid,
      { x0: x0 - 3, z0: z0 - 3, x1: x1 + 3, z1: z1 + 3 },
      5,
      8,
      bastions,
      trimMat,
      roofY + 1,
      6,
      loadZones
    );
  } else {
    loadZones.push([cx, 6, z1 - 1]);
    loadZones.push([cx, 6, z0 + 1]);
    loadZones.push([x0 + 1, 6, cz]);
    loadZones.push([x1 - 1, 6, cz]);
  }

  return { grid, loadZones };
}

/**
 * FORTRESS — layered armored works (gatehouse / keep / redoubt). Armor is the fortress's
 * identity: free play always rolls at least 'light'.
 */
export function buildFortressArchetype(
  rng: SeededRng,
  modules: Record<string, VoxBinModuleData>,
  options?: ArchetypeBuildOptions
): ArchetypeBuildResult {
  const variant = pickVariant(rng, ARCHETYPE_VARIANTS.FORTRESS, options);
  const armor = pickArmor(rng, options, 1);
  const shell =
    variant === 'gatehouse'
      ? buildGatehouse(rng, modules, armor)
      : variant === 'keep'
        ? buildConcentricKeep(rng, armor)
        : buildArmoredRedoubt(rng, modules, armor);
  shell.grid.markAllDirty();
  return {
    grid: shell.grid,
    loadZones: shell.loadZones,
    playerSpawn: frontSpawn(shell.grid.depth, variant === 'gatehouse' ? 4.4 : 4.5),
    variant,
    armor,
    regions: [structureTargetRegion(shell.grid, 'Fortress')],
  };
}
