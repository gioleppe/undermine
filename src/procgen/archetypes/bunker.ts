import {
  ARCHETYPE_VARIANTS,
  VoxelMaterial,
  type ArchetypeBuildOptions,
  type SeededRng,
  type VoxBinModuleData,
} from '../../core';
import {
  clampGridSize,
  createGroundedGrid,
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

/**
 * BUNKER — bypassing rebar cages.
 * - rectangular:  closed casemate with corner bastions and an interior partition.
 * - l_shape:      one rear corner cut out into a courtyard.
 * - citadel_slab: a massive, overhanging roof slab with an observation cupola.
 *
 * Armor: light = Armored Steel collars on the corner bastions (drill under them);
 * heavy = a continuous embrasure gallery is slotted through every wall just above the
 * base course, so the whole casemate rests on its corner bastions only, each carrying a
 * steel spine from the bedrock into the roof. One load zone per bastion.
 */
export function buildBunkerArchetype(
  rng: SeededRng,
  modules: Record<string, VoxBinModuleData>,
  options?: ArchetypeBuildOptions
): ArchetypeBuildResult {
  const bunkerVariant = pickVariant(rng, ARCHETYPE_VARIANTS.BUNKER, options);
  const armor = pickArmor(rng, options, 0.4);
  const heavy = armor === 'heavy';
  const lShape = bunkerVariant === 'l_shape';
  const citadel = bunkerVariant === 'citadel_slab';
  const roofStyle = citadel ? 'flat' : rng.pick(['flat', 'stepped', 'parapet'] as const);
  const shellW = rng.int(42, 50);
  const shellD = rng.int(34, 42);
  // Heavy roofs sit above the drill reach band so the bastion spines really carry them.
  const wallH = heavy ? 22 : rng.int(18, 22);
  const wallT = 6;
  const pad = 8;

  const [width, height, depth] = clampGridSize(shellW + pad * 2, wallH + 14 + (citadel ? 14 : 8), shellD + pad * 2);
  const grid = createGroundedGrid(width, height, depth);

  const x0 = Math.floor((width - shellW) / 2);
  const z0 = Math.floor((depth - shellD) / 2);
  const x1 = x0 + shellW - 1;
  const z1 = z0 + shellD - 1;
  const mainMat = rng.chance(0.75) ? VoxelMaterial.Concrete : VoxelMaterial.Stone;
  const accentMat = mainMat === VoxelMaterial.Concrete ? VoxelMaterial.Stone : VoxelMaterial.Concrete;

  // Front wall (+Z): wall_opening + bunker_panel
  const frontZ = z1 - wallT + 1;
  stampIfAvailable(grid, modules, 'wall_opening', x0, 2, frontZ - 1, { materialOverride: mainMat });
  stampIfAvailable(grid, modules, 'bunker_panel', x1 - 21, 2, frontZ - 1, { materialOverride: mainMat });
  // Back wall (-Z): bunker panels
  stampIfAvailable(grid, modules, 'bunker_panel', x0, 2, z0 - 1, { materialOverride: mainMat });
  stampIfAvailable(grid, modules, 'wall_opening', x1 - 23, 2, z0 - 1, { materialOverride: mainMat });
  // Left wall (-X): rotated bunker_panel
  stampIfAvailable(grid, modules, 'bunker_panel', x0 - 1, 2, z0, { rotationY: 1, materialOverride: mainMat });
  stampIfAvailable(grid, modules, 'bunker_panel', x0 - 1, 2, z1 - 21, { rotationY: 1, materialOverride: mainMat });
  // Right wall (+X): rotated bunker_panel
  stampIfAvailable(grid, modules, 'bunker_panel', x1 - wallT, 2, z0, { rotationY: 3, materialOverride: mainMat });
  stampIfAvailable(grid, modules, 'bunker_panel', x1 - wallT, 2, z1 - 21, { rotationY: 3, materialOverride: mainMat });

  // Guarantee continuous solid perimeter shell with recessed base course
  grid.fillBox(x0, 2, z0, x1, 4, z0 + wallT - 1, accentMat);
  grid.fillBox(x0, 2, frontZ, x1, 4, z1, accentMat);
  grid.fillBox(x0, 2, z0, x0 + wallT - 1, 4, z1, accentMat);
  grid.fillBox(x1 - wallT + 1, 2, z0, x1, 4, z1, accentMat);

  // Corner bastions for crisp brutalist silhouette
  const bastionY = 2 + wallH - 2;
  const bS = wallT + 2; // bastion side
  const bastions: PlanBox[] = [
    { x0, z0, x1: x0 + bS - 1, z1: z0 + bS - 1 },
    { x0: x1 - bS + 1, z0, x1, z1: z0 + bS - 1 },
    { x0, z0: z1 - bS + 1, x1: x0 + bS - 1, z1 },
    { x0: x1 - bS + 1, z0: z1 - bS + 1, x1, z1 },
  ];
  for (const b of bastions) grid.fillBox(b.x0, 2, b.z0, b.x1, bastionY, b.z1, mainMat);

  // Interior partition wall with a doorway
  const partX = x0 + Math.floor(shellW * rng.range(0.38, 0.62));
  grid.fillBox(partX, 2, z0 + wallT, partX + 3, bastionY - 1, z1 - wallT, mainMat);
  grid.fillBox(
    partX,
    2,
    z0 + wallT + 4,
    partX + 3,
    Math.min(bastionY - 4, 13),
    Math.min(z1 - wallT - 2, z0 + wallT + 12),
    VoxelMaterial.Air
  );

  // L-shaped courtyard cutout in the rear-right corner (removes roof & interior there)
  const cutW = Math.floor(shellW * 0.32);
  const cutD = Math.floor(shellD * 0.34);
  const pillars: PlanBox[] = [bastions[0], bastions[2], bastions[3]];
  if (lShape) {
    grid.fillBox(x1 - cutW, 2, z0, x1, bastionY, z0 + cutD, VoxelMaterial.Air);
    // Rebuild inner L walls so the shell stays closed
    grid.fillBox(x1 - cutW - 3, 2, z0, x1 - cutW, bastionY, z0 + cutD + 3, mainMat);
    grid.fillBox(x1 - cutW - 3, 2, z0 + cutD, x1, bastionY, z0 + cutD + 3, mainMat);
    // Re-entrant corner piers (the courtyard's two outer corners)
    const ra: PlanBox = { x0: x1 - cutW - 7, z0, x1: x1 - cutW, z1: z0 + 7 };
    const rb: PlanBox = { x0: x1 - 7, z0: z0 + cutD - 4, x1, z1: z0 + cutD + 3 };
    for (const b of [ra, rb]) grid.fillBox(b.x0, 2, b.z0, b.x1, bastionY, b.z1, mainMat);
    pillars.push(ra, rb);
  } else {
    pillars.push(bastions[1]);
  }

  // Procedural rebar rib cages embedded inside concrete walls (with wide drillable bays)
  const ribSpacing = rng.int(8, 10);
  const rebarZFront = frontZ + Math.floor(wallT / 2);
  const rebarZBack = z0 + Math.floor(wallT / 2);
  for (let x = x0 + 6; x <= x1 - 6; x += ribSpacing) {
    for (let y = 3; y < bastionY - 2; y++) {
      if (grid.get(x, y, rebarZFront) === mainMat) grid.set(x, y, rebarZFront, VoxelMaterial.Rebar);
      if (!lShape || x < x1 - cutW - 3) {
        if (grid.get(x, y, rebarZBack) === mainMat) grid.set(x, y, rebarZBack, VoxelMaterial.Rebar);
      }
    }
  }
  // Single horizontal rebar tie beam high up (so lower walls remain easily drillable)
  const tieY = Math.min(bastionY - 4, 14);
  for (let x = x0 + 2; x <= x1 - 2; x++) {
    if (grid.get(x, tieY, rebarZFront) === mainMat && rng.chance(0.85)) {
      grid.set(x, tieY, rebarZFront, VoxelMaterial.Rebar);
    }
  }

  // Front doorway clear-cut so player can walk inside if they want
  const doorMidX = x0 + 12;
  grid.fillBox(doorMidX - 4, 2, frontZ - 2, doorMidX + 4, 12, z1 + 1, VoxelMaterial.Air);

  // Heavy ribbed roof slab deck
  const roofY = bastionY - 1;
  for (let rx = x0; rx < x1; rx += 22) {
    for (let rz = z0; rz < z1; rz += 22) {
      if (lShape && rx + 10 > x1 - cutW && rz + 10 < z0 + cutD) continue;
      const sx = Math.max(1, Math.min(width - 25, rx));
      const sz = Math.max(1, Math.min(depth - 25, rz));
      stampIfAvailable(grid, modules, 'slab_ribbed', sx, roofY, sz, { materialOverride: mainMat });
    }
  }
  // Bond solid roof cap
  let roofDeckTop = Math.min(height - 3, roofY + 4);
  grid.fillBox(x0, roofY + 1, z0, x1, roofDeckTop, z1, mainMat);
  if (citadel) {
    // Massive overhanging citadel slab with a chamfered drip edge
    const slabTop = Math.min(height - 10, roofY + 8);
    grid.fillBox(x0 - 3, roofY + 3, z0 - 3, x1 + 3, slabTop, z1 + 3, mainMat);
    grid.fillBox(x0 - 3, roofY + 3, z0 - 3, x1 + 3, roofY + 3, z0 - 3, VoxelMaterial.Air);
    grid.fillBox(x0 - 3, roofY + 3, z1 + 3, x1 + 3, roofY + 3, z1 + 3, VoxelMaterial.Air);
    grid.fillBox(x0 - 3, roofY + 3, z0 - 3, x0 - 3, roofY + 3, z1 + 3, VoxelMaterial.Air);
    grid.fillBox(x1 + 3, roofY + 3, z0 - 3, x1 + 3, roofY + 3, z1 + 3, VoxelMaterial.Air);
    roofDeckTop = slabTop;
  }
  if (lShape) {
    grid.fillBox(x1 - cutW + 1, roofY, z0, x1, height - 1, z0 + cutD - 1, VoxelMaterial.Air);
  }

  // Roof style variations
  if (roofStyle === 'stepped' && roofDeckTop + 3 < height) {
    grid.fillBox(x0 + 5, roofDeckTop, z0 + 5, x1 - 5, roofDeckTop + 2, z1 - 5, accentMat);
    if (lShape) {
      grid.fillBox(x1 - cutW + 1, roofDeckTop, z0, x1, height - 1, z0 + cutD - 1, VoxelMaterial.Air);
    }
  } else if (roofStyle === 'parapet' && roofDeckTop + 2 < height) {
    for (let x = x0; x <= x1; x += 4) {
      if (!lShape || x < x1 - cutW) {
        grid.fillBox(x, roofDeckTop + 1, z0, Math.min(x1, x + 1), roofDeckTop + 2, z0 + 1, accentMat);
      }
      grid.fillBox(x, roofDeckTop + 1, z1 - 1, Math.min(x1, x + 1), roofDeckTop + 2, z1, accentMat);
    }
  }

  // Weak sandstone strata band near base of exterior walls (bypassable around rebar)
  for (let y = 4; y <= 6; y++) {
    for (let z = z0; z <= z1; z++) {
      for (let x = x0; x <= x1; x++) {
        const m = grid.get(x, y, z) as VoxelMaterial;
        if (m === mainMat && rng.chance(0.55)) grid.set(x, y, z, VoxelMaterial.Sandstone);
      }
    }
  }

  // Rooftop Keystone / Core block: a squat observation cupola on the citadel slab
  const ksX = Math.max(x0 + 4, Math.min(x1 - 12, x0 + Math.floor(shellW * 0.3)));
  const ksZ = Math.max(z0 + 4, Math.min(z1 - 12, z0 + Math.floor(shellD * 0.55)));
  const ksY = citadel ? roofDeckTop : roofY + 3;
  if (citadel) {
    grid.fillBox(ksX - 1, ksY, ksZ - 1, ksX + 10, ksY + 4, ksZ + 10, accentMat);
    grid.fillBox(ksX, ksY + 2, ksZ - 1, ksX + 9, ksY + 2, ksZ + 10, VoxelMaterial.Air); // vision slit
    grid.fillBox(ksX + 2, ksY + 5, ksZ + 2, ksX + 7, Math.min(height - 2, ksY + 8), ksZ + 7, VoxelMaterial.Keystone);
  } else {
    stampIfAvailable(grid, modules, 'keystone_cap', ksX, ksY, ksZ, { materialOverride: VoxelMaterial.Keystone });
    grid.fillBox(ksX + 2, ksY, ksZ + 2, ksX + 7, Math.min(height - 2, ksY + 4), ksZ + 7, VoxelMaterial.Keystone);
  }

  if (armor !== 'none') {
    // Armored Steel collars around the corner bastions (light and heavy)
    const collarY = Math.min(bastionY - 3, 12);
    for (const b of pillars) {
      grid.fillBox(b.x0, collarY, b.z0, b.x1, collarY + 2, b.z1, VoxelMaterial.ArmoredSteel);
    }
  }

  const loadZones: Array<[number, number, number]> = [];
  if (heavy) {
    // Embrasure gallery: the shell rests on its spined bastions only.
    const galY0 = 5;
    const galY1 = 8;
    cutGallery(grid, { x0: x0 - 4, z0: z0 - 4, x1: x1 + 4, z1: z1 + 4 }, galY0, galY1, pillars, mainMat);
    const side = gallerySpineSide(
      massAbove(grid, HEAVY_REACH_Y + 1),
      massAbove(grid, galY1 + 1),
      pillars.length,
      bS * bS
    );
    const spineTop = Math.min(height - 3, roofY + 4);
    for (const b of pillars) {
      const [sx, sz] = addCenteredSpine(grid, b, side, 2, spineTop);
      loadZones.push([sx + Math.floor(side / 2), 6, sz + Math.floor(side / 2)]);
    }
  } else {
    // Exterior load zones along drillable front/side/back wall bases (skipping rebar)
    loadZones.push([x0 + 4, 5, frontZ + 2]);
    loadZones.push([x1 - 4, 5, frontZ + 2]);
    loadZones.push([x0 + 2, 5, z0 + Math.floor(shellD / 2)]);
    loadZones.push([x1 - 2, 5, z1 - 8]);
  }

  grid.markAllDirty();

  return {
    grid,
    loadZones,
    playerSpawn: frontSpawn(depth, 4.2),
    variant: bunkerVariant,
    armor,
    regions: [structureTargetRegion(grid, 'Bunker')],
  };
}
