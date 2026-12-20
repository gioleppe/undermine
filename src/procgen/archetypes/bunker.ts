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

export function buildBunkerArchetype(
  rng: SeededRng,
  modules: Record<string, VoxBinModuleData>
): ArchetypeBuildResult {
  const bunkerVariant = rng.pick(['rectangular', 'l_shape', 'citadel_slab'] as const);
  const roofStyle = rng.pick(['flat', 'stepped', 'parapet'] as const);
  const armoredReinforce = bunkerVariant === 'citadel_slab' || rng.chance(0.35);
  const lShape = bunkerVariant === 'l_shape';
  const shellW = rng.int(42, 50);
  const shellD = rng.int(34, 42);
  const wallH = rng.int(18, 22);
  const wallT = 6;
  const pad = 8;

  const [width, height, depth] = clampGridSize(
    shellW + pad * 2,
    wallH + 14 + (roofStyle !== 'flat' || rng.chance(0.5) ? 8 : 0),
    shellD + pad * 2
  );

  const grid = new VoxelGrid(width, height, depth);
  grid.fillBox(0, 0, 0, width - 1, 1, depth - 1, VoxelMaterial.Bedrock);

  const x0 = Math.floor((width - shellW) / 2);
  const z0 = Math.floor((depth - shellD) / 2);
  const x1 = x0 + shellW - 1;
  const z1 = z0 + shellD - 1;
  const mainMat = rng.chance(0.75) ? VoxelMaterial.Concrete : VoxelMaterial.Stone;
  const accentMat = mainMat === VoxelMaterial.Concrete ? VoxelMaterial.Stone : VoxelMaterial.Concrete;

  const loadZones: Array<[number, number, number]> = [];

  // Front wall (+Z): wall_opening + bunker_panel
  const frontZ = z1 - wallT + 1;
  stampIfAvailable(grid, modules, 'wall_opening', x0, 2, frontZ - 1, {
    materialOverride: mainMat,
  });
  stampIfAvailable(grid, modules, 'bunker_panel', x1 - 21, 2, frontZ - 1, {
    materialOverride: mainMat,
  });
  // Back wall (-Z): bunker panels
  stampIfAvailable(grid, modules, 'bunker_panel', x0, 2, z0 - 1, {
    materialOverride: mainMat,
  });
  stampIfAvailable(grid, modules, 'wall_opening', x1 - 23, 2, z0 - 1, {
    materialOverride: mainMat,
  });

  // Left wall (-X): rotated bunker_panel
  stampIfAvailable(grid, modules, 'bunker_panel', x0 - 1, 2, z0, {
    rotationY: 1,
    materialOverride: mainMat,
  });
  stampIfAvailable(grid, modules, 'bunker_panel', x0 - 1, 2, z1 - 21, {
    rotationY: 1,
    materialOverride: mainMat,
  });
  // Right wall (+X): rotated bunker_panel
  stampIfAvailable(grid, modules, 'bunker_panel', x1 - wallT, 2, z0, {
    rotationY: 3,
    materialOverride: mainMat,
  });
  stampIfAvailable(grid, modules, 'bunker_panel', x1 - wallT, 2, z1 - 21, {
    rotationY: 3,
    materialOverride: mainMat,
  });

  // Guarantee continuous solid perimeter shell with recessed concrete/sandstone base course
  grid.fillBox(x0, 2, z0, x1, 4, z0 + wallT - 1, accentMat);
  grid.fillBox(x0, 2, frontZ, x1, 4, z1, accentMat);
  grid.fillBox(x0, 2, z0, x0 + wallT - 1, 4, z1, accentMat);
  grid.fillBox(x1 - wallT + 1, 2, z0, x1, 4, z1, accentMat);

  // Corner bastions for crisp brutalist silhouette
  const bastionY = 2 + wallH - 2;
  grid.fillBox(x0, 2, z0, x0 + wallT + 1, bastionY, z0 + wallT + 1, mainMat);
  grid.fillBox(x1 - wallT - 1, 2, z0, x1, bastionY, z0 + wallT + 1, mainMat);
  grid.fillBox(x0, 2, frontZ - 1, x0 + wallT + 1, bastionY, z1, mainMat);
  grid.fillBox(x1 - wallT - 1, 2, frontZ - 1, x1, bastionY, z1, mainMat);

  // Interior partition wall
  const partX = x0 + Math.floor(shellW * rng.range(0.38, 0.62));
  grid.fillBox(partX, 2, z0 + wallT, partX + 3, bastionY - 1, z1 - wallT, mainMat);
  // Cut doorway through partition
  grid.fillBox(
    partX,
    2,
    z0 + wallT + 4,
    partX + 3,
    Math.min(bastionY - 4, 13),
    Math.min(z1 - wallT - 2, z0 + wallT + 12),
    VoxelMaterial.Air
  );

  // Optional L-shaped courtyard cutout in one rear corner (removes roof & interior there)
  const cutW = Math.floor(shellW * 0.32);
  const cutD = Math.floor(shellD * 0.34);
  if (lShape) {
    grid.fillBox(x1 - cutW, 2, z0, x1, bastionY, z0 + cutD, VoxelMaterial.Air);
    // Rebuild inner L walls so the shell stays closed
    grid.fillBox(x1 - cutW - 3, 2, z0, x1 - cutW, bastionY, z0 + cutD + 3, mainMat);
    grid.fillBox(x1 - cutW - 3, 2, z0 + cutD, x1, bastionY, z0 + cutD + 3, mainMat);
  }

  // Procedural rebar rib cages embedded inside concrete walls (with wide bypassable drillable bays!)
  const ribSpacing = rng.int(8, 10);
  const rebarZFront = frontZ + Math.floor(wallT / 2);
  const rebarZBack = z0 + Math.floor(wallT / 2);
  for (let x = x0 + 6; x <= x1 - 6; x += ribSpacing) {
    for (let y = 3; y < bastionY - 2; y++) {
      if (grid.get(x, y, rebarZFront) === mainMat) {
        grid.set(x, y, rebarZFront, VoxelMaterial.Rebar);
      }
      if (!lShape || x < x1 - cutW - 3) {
        if (grid.get(x, y, rebarZBack) === mainMat) {
          grid.set(x, y, rebarZBack, VoxelMaterial.Rebar);
        }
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
      stampIfAvailable(grid, modules, 'slab_ribbed', sx, roofY, sz, {
        materialOverride: mainMat,
      });
    }
  }
  // Bond solid roof cap
  grid.fillBox(x0, roofY + 1, z0, x1, Math.min(height - 3, roofY + 4), z1, mainMat);
  if (lShape) {
    grid.fillBox(x1 - cutW + 1, roofY, z0, x1, height - 1, z0 + cutD - 1, VoxelMaterial.Air);
  }

  // Roof style variations
  const roofDeckTop = Math.min(height - 3, roofY + 4);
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

  // Optional ArmoredSteel corner bastion collars & upper tie-band on reinforced variants
  if (armoredReinforce) {
    const collarY = Math.min(bastionY - 3, 12);
    grid.fillBox(x0, collarY, frontZ - 1, x0 + wallT + 1, collarY + 2, z1, VoxelMaterial.ArmoredSteel);
    grid.fillBox(x1 - wallT - 1, collarY, frontZ - 1, x1, collarY + 2, z1, VoxelMaterial.ArmoredSteel);
    grid.fillBox(x0, collarY, z0, x0 + wallT + 1, collarY + 2, z0 + wallT + 1, VoxelMaterial.ArmoredSteel);
    if (!lShape) {
      grid.fillBox(x1 - wallT - 1, collarY, z0, x1, collarY + 2, z0 + wallT + 1, VoxelMaterial.ArmoredSteel);
    }
  }

  // Weak sandstone strata band near base of exterior walls (bypassable around rebar)
  for (let y = 4; y <= 6; y++) {
    for (let z = z0; z <= z1; z++) {
      for (let x = x0; x <= x1; x++) {
        const m = grid.get(x, y, z) as VoxelMaterial;
        if (m === mainMat && rng.chance(0.55)) {
          grid.set(x, y, z, VoxelMaterial.Sandstone);
        }
      }
    }
  }

  // Optional rooftop Keystone / Core block
  if (rng.chance(0.6) && roofY + 9 < height) {
    const ksX = Math.max(x0 + 4, Math.min(x1 - 12, x0 + Math.floor(shellW * 0.3)));
    const ksZ = Math.max(z0 + 4, Math.min(z1 - 12, z0 + Math.floor(shellD * 0.55)));
    stampIfAvailable(grid, modules, 'keystone_cap', ksX, roofY + 3, ksZ, {
      materialOverride: VoxelMaterial.Keystone,
    });
    grid.fillBox(ksX + 2, roofY + 3, ksZ + 2, ksX + 7, Math.min(height - 2, roofY + 7), ksZ + 7, VoxelMaterial.Keystone);
  }

  // Exterior load zones along drillable front/side/back wall bases (skipping rebar)
  loadZones.push([x0 + 4, 5, frontZ + 2]);
  loadZones.push([x1 - 4, 5, frontZ + 2]);
  loadZones.push([x0 + 2, 5, z0 + Math.floor(shellD / 2)]);
  loadZones.push([x1 - 2, 5, z1 - 8]);

  grid.markAllDirty();

  const playerSpawn: [number, number, number] = [
    0,
    2 * VOXEL_SIZE,
    (depth * 0.5) * VOXEL_SIZE + 4.2,
  ];

  return { grid, loadZones, playerSpawn };
}
