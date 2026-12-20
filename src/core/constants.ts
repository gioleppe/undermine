export const VOXEL_SIZE = 0.15;
export const CHUNK_SIZE = 16;

export const MAX_GRID_X = 96;
export const MAX_GRID_Y = 72;
export const MAX_GRID_Z = 96;
export const MAX_SOLID_VOXELS = 80000;

/**
 * Minimum ratio of horizontal support cross-section (in voxel area units)
 * to density-weighted supported mass above a neck before triggering a
 * stress telegraph and automatic fracture.
 */
export const SUPPORT_RATIO_MIN = 0.08;

/** Duration in seconds of the visual/audio stress warning before fracture. */
export const STRESS_TELEGRAPH_DURATION = 0.4;

/** Height threshold in meters below which detached Keystone/Core voxels count as dropped. */
export const CORE_DROP_HEIGHT_M = 2.5;

export const VOXBIN_MAGIC = 'VOXB';
export const VOXBIN_HEADER_SIZE = 12;
export const VOXBIN_VERSION = 1;

export function voxelIndex(
  x: number,
  y: number,
  z: number,
  width: number,
  depth: number
): number {
  return x + z * width + y * width * depth;
}
