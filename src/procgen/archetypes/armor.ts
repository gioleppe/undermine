import {
  MATERIALS,
  SUPPORT_RATIO_MIN,
  VoxelMaterial,
  type LevelRegion,
} from '../../core';
import type { VoxelGrid } from '../../voxel/voxelGrid';
import { makeRegion, replaceMaterialInBox } from './common';

// ---------------------------------------------------------------------------
// Armor helpers shared by the six "classic" builders (arch, pavilion, bunker,
// bridge, tower, fortress).
//
// Heavy armor recipe: every primary load path gets a continuous Armored Steel
// spine from the bedrock (y = 2) up into the mass it carries, sized so that the
// spines alone hold everything above the drill reach band (y > HEAVY_REACH_Y)
// with some margin. Where a structure stands on continuous walls, the walls get
// a low "gallery" (embrasure slit / loggia) so only the spined pillars cross it:
// concrete walls can never be overloaded by a handful of C4 breaches, pillars can.
// ---------------------------------------------------------------------------

/** Highest layer the player drills from the yard (mirrors SIM_DRILL_REACH_Y). */
export const HEAVY_REACH_Y = 22;

/** Strength of one Armored Steel voxel in the stress model (density × 40). */
const STEEL_STRENGTH = MATERIALS[VoxelMaterial.ArmoredSteel].density * 40;

export type PlanBox = { x0: number; z0: number; x1: number; z1: number };

/** Density-weighted mass of every structural voxel at y >= yMin. */
export function massAbove(grid: VoxelGrid, yMin: number): number {
  let mass = 0;
  const layer = grid.width * grid.depth;
  const mats = grid.materials;
  for (let i = Math.max(2, yMin) * layer; i < mats.length; i++) {
    const m = mats[i];
    if (m === VoxelMaterial.Air || m === VoxelMaterial.Bedrock) continue;
    mass += MATERIALS[m as VoxelMaterial].density;
  }
  return mass;
}

/**
 * Side length of `count` square steel spines so that, together, they carry
 * `mass` (density units) with `margin` over the stress threshold.
 */
export function steelSpineSide(mass: number, count: number, margin = 1.45, min = 2, max = 4): number {
  const voxelsNeeded = (SUPPORT_RATIO_MIN * mass * margin) / STEEL_STRENGTH / Math.max(1, count);
  return Math.max(min, Math.min(max, Math.ceil(Math.sqrt(voxelsNeeded))));
}

/**
 * Spine side for `count` pillars of `pillarArea` voxels crossing a gallery: the steel
 * alone must carry `massUp` (everything above the drill reach band) and the intact
 * pillars (steel + concrete jacket) must carry `massGallery` (everything above the
 * gallery) at rest.
 */
export function gallerySpineSide(
  massUp: number,
  massGallery: number,
  count: number,
  pillarArea: number,
  max = 4
): number {
  const jacket = MATERIALS[VoxelMaterial.Concrete].density * 8;
  let side = steelSpineSide(massUp, count, 1.45, 2, max);
  while (
    side < max &&
    count * (STEEL_STRENGTH * side * side + jacket * (pillarArea - side * side)) <
      SUPPORT_RATIO_MIN * massGallery * 1.15
  ) {
    side++;
  }
  return side;
}

/** Vertical s×s Armored Steel spine with its min corner at (x0, z0), from y0 to y1. */
export function addSteelSpine(
  grid: VoxelGrid,
  x0: number,
  z0: number,
  side: number,
  y0: number,
  y1: number
): void {
  grid.fillBox(x0, y0, z0, x0 + side - 1, y1, z0 + side - 1, VoxelMaterial.ArmoredSteel);
}

/** Spine centred on a plan box (pillar / pier footprint). Returns its min corner. */
export function addCenteredSpine(
  grid: VoxelGrid,
  box: PlanBox,
  side: number,
  y0: number,
  y1: number
): [number, number] {
  const sx = Math.floor((box.x0 + box.x1 + 1 - side) / 2);
  const sz = Math.floor((box.z0 + box.z1 + 1 - side) / 2);
  addSteelSpine(grid, sx, sz, side, y0, y1);
  return [sx, sz];
}

/**
 * Cuts a horizontal gallery (y0..y1) through everything inside `area`, except the
 * `pillars`, which are (re)filled solid with `jacket` so they read as piers.
 */
export function cutGallery(
  grid: VoxelGrid,
  area: PlanBox,
  y0: number,
  y1: number,
  pillars: readonly PlanBox[],
  jacket: VoxelMaterial
): void {
  grid.fillBox(area.x0, y0, area.z0, area.x1, y1, area.z1, VoxelMaterial.Air);
  for (const p of pillars) grid.fillBox(p.x0, y0, p.z0, p.x1, y1, p.z1, jacket);
}

/** Turns every Armored Steel voxel into `to` (armor level 'none'). */
export function stripArmoredSteel(grid: VoxelGrid, to: VoxelMaterial): void {
  replaceMaterialInBox(
    grid,
    0,
    0,
    0,
    grid.width - 1,
    grid.height - 1,
    grid.depth - 1,
    VoxelMaterial.ArmoredSteel,
    to
  );
}

/** `target` region spanning every structural voxel of the grid. */
export function structureTargetRegion(grid: VoxelGrid, label: string): LevelRegion {
  let minX = grid.width;
  let minY = grid.height;
  let minZ = grid.depth;
  let maxX = 0;
  let maxY = 0;
  let maxZ = 0;
  for (let y = 2; y < grid.height; y++) {
    for (let z = 0; z < grid.depth; z++) {
      for (let x = 0; x < grid.width; x++) {
        const m = grid.get(x, y, z);
        if (m === VoxelMaterial.Air || m === VoxelMaterial.Bedrock) continue;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (z < minZ) minZ = z;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
        if (z > maxZ) maxZ = z;
      }
    }
  }
  return makeRegion('target', 'target', label, [minX, minY, minZ], [maxX, maxY, maxZ]);
}
