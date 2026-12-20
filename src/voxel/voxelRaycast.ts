import { VOXEL_SIZE, VoxelMaterial } from '../core';
import type { VoxelGrid } from './voxelGrid';

export interface VoxelRayHit {
  x: number;
  y: number;
  z: number;
  normal: [number, number, number];
  distance: number;
  worldPos: [number, number, number];
  material: VoxelMaterial;
}

/**
 * Fast 3D Amanatides-Woo DDA voxel raycaster.
 * Casts a ray from `origin` along `direction` (normalized internally)
 * up to `maxDistanceM` meters and returns the first non-air voxel hit.
 */
export function raycastVoxels(
  grid: VoxelGrid,
  origin: [number, number, number],
  direction: [number, number, number],
  maxDistanceM: number
): VoxelRayHit | null {
  if (maxDistanceM <= 0) return null;

  const dirLen = Math.hypot(direction[0], direction[1], direction[2]);
  if (dirLen < 1e-8) return null;

  const dx = direction[0] / dirLen;
  const dy = direction[1] / dirLen;
  const dz = direction[2] / dirLen;

  const ox = origin[0];
  const oy = origin[1];
  const oz = origin[2];

  const minWX = grid.originX;
  const minWY = grid.originY;
  const minWZ = grid.originZ;
  const maxWX = minWX + grid.width * VOXEL_SIZE;
  const maxWY = minWY + grid.height * VOXEL_SIZE;
  const maxWZ = minWZ + grid.depth * VOXEL_SIZE;

  // Clip ray to grid AABB to handle origins outside the grid cleanly
  let tEnter = 0;
  let tExit = maxDistanceM;
  let nx = 0;
  let ny = 0;
  let nz = 0;

  // X slab
  if (Math.abs(dx) < 1e-8) {
    if (ox < minWX || ox >= maxWX) return null;
  } else {
    const inv = 1 / dx;
    let t1 = (minWX - ox) * inv;
    let t2 = (maxWX - ox) * inv;
    let n1 = -1;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
      n1 = 1;
    }
    if (t1 > tEnter) {
      tEnter = t1;
      nx = n1;
      ny = 0;
      nz = 0;
    }
    if (t2 < tExit) tExit = t2;
    if (tEnter > tExit) return null;
  }

  // Y slab
  if (Math.abs(dy) < 1e-8) {
    if (oy < minWY || oy >= maxWY) return null;
  } else {
    const inv = 1 / dy;
    let t1 = (minWY - oy) * inv;
    let t2 = (maxWY - oy) * inv;
    let n1 = -1;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
      n1 = 1;
    }
    if (t1 > tEnter) {
      tEnter = t1;
      nx = 0;
      ny = n1;
      nz = 0;
    }
    if (t2 < tExit) tExit = t2;
    if (tEnter > tExit) return null;
  }

  // Z slab
  if (Math.abs(dz) < 1e-8) {
    if (oz < minWZ || oz >= maxWZ) return null;
  } else {
    const inv = 1 / dz;
    let t1 = (minWZ - oz) * inv;
    let t2 = (maxWZ - oz) * inv;
    let n1 = -1;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
      n1 = 1;
    }
    if (t1 > tEnter) {
      tEnter = t1;
      nx = 0;
      ny = 0;
      nz = n1;
    }
    if (t2 < tExit) tExit = t2;
    if (tEnter > tExit) return null;
  }

  if (tEnter > maxDistanceM) return null;

  // Start slightly inside the AABB if clipped from outside
  const eps = 1e-5;
  const sx = ox + dx * (tEnter > 0 ? tEnter + eps : 0);
  const sy = oy + dy * (tEnter > 0 ? tEnter + eps : 0);
  const sz = oz + dz * (tEnter > 0 ? tEnter + eps : 0);

  let vx = Math.max(0, Math.min(grid.width - 1, Math.floor((sx - minWX) / VOXEL_SIZE)));
  let vy = Math.max(0, Math.min(grid.height - 1, Math.floor((sy - minWY) / VOXEL_SIZE)));
  let vz = Math.max(0, Math.min(grid.depth - 1, Math.floor((sz - minWZ) / VOXEL_SIZE)));

  const stepX = dx > 0 ? 1 : dx < 0 ? -1 : 0;
  const stepY = dy > 0 ? 1 : dy < 0 ? -1 : 0;
  const stepZ = dz > 0 ? 1 : dz < 0 ? -1 : 0;

  const tDeltaX = stepX !== 0 ? Math.abs(VOXEL_SIZE / dx) : Infinity;
  const tDeltaY = stepY !== 0 ? Math.abs(VOXEL_SIZE / dy) : Infinity;
  const tDeltaZ = stepZ !== 0 ? Math.abs(VOXEL_SIZE / dz) : Infinity;

  const nextBoundX = minWX + (vx + (stepX > 0 ? 1 : 0)) * VOXEL_SIZE;
  const nextBoundY = minWY + (vy + (stepY > 0 ? 1 : 0)) * VOXEL_SIZE;
  const nextBoundZ = minWZ + (vz + (stepZ > 0 ? 1 : 0)) * VOXEL_SIZE;

  let tMaxX = stepX !== 0 ? (nextBoundX - ox) / dx : Infinity;
  let tMaxY = stepY !== 0 ? (nextBoundY - oy) / dy : Infinity;
  let tMaxZ = stepZ !== 0 ? (nextBoundZ - oz) / dz : Infinity;

  let t = tEnter;
  const maxSteps = grid.width + grid.height + grid.depth + 4;

  for (let i = 0; i < maxSteps; i++) {
    if (!grid.inBounds(vx, vy, vz)) return null;

    const mat = grid.get(vx, vy, vz);
    if (mat !== VoxelMaterial.Air) {
      return {
        x: vx,
        y: vy,
        z: vz,
        normal: [nx, ny, nz],
        distance: t,
        worldPos: [ox + dx * t, oy + dy * t, oz + dz * t],
        material: mat,
      };
    }

    if (tMaxX < tMaxY) {
      if (tMaxX < tMaxZ) {
        t = tMaxX;
        if (t > maxDistanceM) return null;
        vx += stepX;
        tMaxX += tDeltaX;
        nx = -stepX;
        ny = 0;
        nz = 0;
      } else {
        t = tMaxZ;
        if (t > maxDistanceM) return null;
        vz += stepZ;
        tMaxZ += tDeltaZ;
        nx = 0;
        ny = 0;
        nz = -stepZ;
      }
    } else {
      if (tMaxY < tMaxZ) {
        t = tMaxY;
        if (t > maxDistanceM) return null;
        vy += stepY;
        tMaxY += tDeltaY;
        nx = 0;
        ny = -stepY;
        nz = 0;
      } else {
        t = tMaxZ;
        if (t > maxDistanceM) return null;
        vz += stepZ;
        tMaxZ += tDeltaZ;
        nx = 0;
        ny = 0;
        nz = -stepZ;
      }
    }
  }

  return null;
}
