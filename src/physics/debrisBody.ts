import * as THREE from 'three';
import type RAPIER from '@dimforge/rapier3d-compat';
import { MATERIALS, VOXEL_SIZE, VoxelMaterial } from '../core';
import { buildClusterGeometry } from '../voxel/greedyMesher';
import type { VoxelGrid } from '../voxel/voxelGrid';
import type { DetachedClusterData } from './connectivity';
import {
  greedyMergeOccupancyToBoxes,
  type RapierPhysicsWorld,
} from './rapierWorld';

export const MAX_COLLIDER_BOXES_PER_BODY = 24;
export const MAX_SHATTER_GENERATION = 3;
export const MIN_SHATTER_VOXELS = 10;

let sharedDebrisMaterial: THREE.MeshStandardMaterial | null = null;

function getSharedDebrisMaterial(): THREE.MeshStandardMaterial {
  if (!sharedDebrisMaterial) {
    sharedDebrisMaterial = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.88,
      metalness: 0.08,
    });
  }
  return sharedDebrisMaterial;
}

export interface ClusterVoxelEntry {
  x: number;
  y: number;
  z: number;
  material: VoxelMaterial;
}

export interface DebrisBodyOptions {
  id: number;
  cluster: DetachedClusterData;
  grid: VoxelGrid;
  world: RapierPhysicsWorld;
  scene: THREE.Scene;
  generation?: number;
  linearVelocity?: [number, number, number];
  angularVelocity?: [number, number, number];
  maxColliderBoxes?: number;
  castShadow?: boolean;
}

function buildClusterBoxes(
  cluster: DetachedClusterData,
  voxels: ClusterVoxelEntry[],
  maxColliderBoxes: number = MAX_COLLIDER_BOXES_PER_BODY
): ReturnType<typeof greedyMergeOccupancyToBoxes> {
  const sizeX = cluster.maxX - cluster.minX + 1;
  const sizeY = cluster.maxY - cluster.minY + 1;
  const sizeZ = cluster.maxZ - cluster.minZ + 1;
  const [cx, cy, cz] = cluster.centerVoxel;

  const offsetX = cluster.minX - (cx + 0.5);
  const offsetY = cluster.minY - (cy + 0.5);
  const offsetZ = cluster.minZ - (cz + 0.5);

  const cellCount = sizeX * sizeY * sizeZ;

  // If the bounding box is reasonably small, merge at exact voxel resolution.
  if (cellCount <= 32768) {
    const occ = new Uint8Array(cellCount);
    const strideZ = sizeX;
    const strideY = sizeX * sizeZ;

    for (let i = 0; i < voxels.length; i++) {
      const v = voxels[i];
      const lx = v.x - cluster.minX;
      const ly = v.y - cluster.minY;
      const lz = v.z - cluster.minZ;
      occ[lx + lz * strideZ + ly * strideY] = 1;
    }

    return greedyMergeOccupancyToBoxes(
      occ,
      sizeX,
      sizeY,
      sizeZ,
      offsetX,
      offsetY,
      offsetZ,
      maxColliderBoxes
    );
  }

  // Coarse 2x2x2 downsampling for very large clusters to keep merging fast.
  const scale = 2;
  const cSizeX = Math.ceil(sizeX / scale);
  const cSizeY = Math.ceil(sizeY / scale);
  const cSizeZ = Math.ceil(sizeZ / scale);
  const occ = new Uint8Array(cSizeX * cSizeY * cSizeZ);
  const strideZ = cSizeX;
  const strideY = cSizeX * cSizeZ;

  for (let i = 0; i < voxels.length; i++) {
    const v = voxels[i];
    const lx = ((v.x - cluster.minX) / scale) | 0;
    const ly = ((v.y - cluster.minY) / scale) | 0;
    const lz = ((v.z - cluster.minZ) / scale) | 0;
    occ[lx + lz * strideZ + ly * strideY] = 1;
  }

  const coarseBoxes = greedyMergeOccupancyToBoxes(
    occ,
    cSizeX,
    cSizeY,
    cSizeZ,
    0,
    0,
    0,
    maxColliderBoxes
  );

  return coarseBoxes.map((b) => ({
    cx: offsetX + b.cx * scale,
    cy: offsetY + b.cy * scale,
    cz: offsetZ + b.cz * scale,
    hx: b.hx * scale,
    hy: b.hy * scale,
    hz: b.hz * scale,
  }));
}

function buildClusterDataFromVoxels(
  voxels: ClusterVoxelEntry[],
  grid: VoxelGrid
): DetachedClusterData | null {
  const count = voxels.length;
  if (count === 0) return null;

  const indices = new Int32Array(count);
  const materials = new Uint8Array(count);
  const matCounts = new Int32Array(7);

  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  let sumX = 0;
  let sumY = 0;
  let sumZ = 0;
  let mass = 0;
  let coreVoxelCount = 0;

  for (let i = 0; i < count; i++) {
    const v = voxels[i];
    indices[i] = grid.index(v.x, v.y, v.z);
    materials[i] = v.material;

    if (v.x < minX) minX = v.x;
    if (v.y < minY) minY = v.y;
    if (v.z < minZ) minZ = v.z;
    if (v.x > maxX) maxX = v.x;
    if (v.y > maxY) maxY = v.y;
    if (v.z > maxZ) maxZ = v.z;

    sumX += v.x;
    sumY += v.y;
    sumZ += v.z;
    mass += MATERIALS[v.material]?.density ?? 1.0;
    if (v.material < 7) {
      matCounts[v.material]++;
    }
    if (v.material === VoxelMaterial.Keystone) {
      coreVoxelCount++;
    }
  }

  let dominantMaterial = VoxelMaterial.Concrete;
  let bestCount = -1;
  for (let m = 2; m < 7; m++) {
    if (matCounts[m] > bestCount) {
      bestCount = matCounts[m];
      dominantMaterial = m as VoxelMaterial;
    }
  }

  return {
    indices,
    materials,
    voxelCount: count,
    minX,
    minY,
    minZ,
    maxX,
    maxY,
    maxZ,
    centerVoxel: [sumX / count, sumY / count, sumZ / count],
    mass,
    coreVoxelCount,
    dominantMaterial,
  };
}

export class DebrisBody {
  readonly id: number;
  readonly voxelCount: number;
  readonly coreVoxelCount: number;
  readonly dominantMaterial: VoxelMaterial;
  readonly initialY: number;
  readonly generation: number;
  readonly massKg: number;
  readonly body: RAPIER.RigidBody;
  readonly mesh: THREE.Mesh;
  readonly voxels: ClusterVoxelEntry[];
  /** Cluster centroid (voxel coordinates) = the rigid body's local origin. */
  private readonly localCentre: [number, number, number];

  settledTime = 0;
  /** True once the rigid body was removed from the physics world. */
  disposed = false;
  private readonly lastPosition: [number, number, number] = [0, 0, 0];
  countedAsCollapsed = false;
  countedCoresDropped = false;
  shattered = false;
  age = 0;
  hasShatteredCount = 0;
  prevVelocityY = 0;
  lastImpactSpeed = 0;
  impactAudioCooldown = 0;
  crumbleShedCooldown = 0.16;
  crushTerrainCooldown = 0;

  private readonly geometry: THREE.BufferGeometry;

  constructor(options: DebrisBodyOptions) {
    const {
      id,
      cluster,
      grid,
      world,
      scene,
      generation = 0,
      linearVelocity,
      angularVelocity,
      maxColliderBoxes = MAX_COLLIDER_BOXES_PER_BODY,
      castShadow = true,
    } = options;

    this.id = id;
    this.voxelCount = cluster.voxelCount;
    this.coreVoxelCount = cluster.coreVoxelCount;
    this.dominantMaterial = cluster.dominantMaterial;
    this.generation = generation;

    const voxels: ClusterVoxelEntry[] = new Array(cluster.voxelCount);
    for (let i = 0; i < cluster.voxelCount; i++) {
      const [x, y, z] = grid.coordsFromIndex(cluster.indices[i]);
      voxels[i] = {
        x,
        y,
        z,
        material: cluster.materials[i] as VoxelMaterial,
      };
    }
    this.voxels = voxels;

    const [cx, cy, cz] = cluster.centerVoxel;
    this.localCentre = [cx, cy, cz];
    const worldPos = grid.voxelToWorld(cx, cy, cz);
    this.initialY = worldPos[1];

    // Scale cluster voxel density mass into realistic rigid-body kg.
    this.massKg = Math.max(0.5, cluster.mass * 0.25);

    const boxes = buildClusterBoxes(cluster, voxels, maxColliderBoxes);
    const contactThreshold = Math.max(8, this.massKg * 8);

    const body = world.addDynamicCluster({
      position: worldPos,
      boxes,
      mass: this.massKg,
      linearVelocity,
      angularVelocity,
      contactForceThreshold: contactThreshold,
    });

    if (!body) {
      throw new Error('Failed to create Rapier rigid body for debris cluster');
    }
    this.body = body;

    // Align greedy-meshed geometry so cluster centroid sits at local (0, 0, 0).
    const originOffset: [number, number, number] = [
      -(cx + 0.5) * VOXEL_SIZE,
      -(cy + 0.5) * VOXEL_SIZE,
      -(cz + 0.5) * VOXEL_SIZE,
    ];
    this.geometry = buildClusterGeometry(voxels, originOffset);

    this.mesh = new THREE.Mesh(this.geometry, getSharedDebrisMaterial());
    this.mesh.castShadow = castShadow;
    this.mesh.receiveShadow = true;
    this.mesh.name = `debris_${id}`;
    scene.add(this.mesh);
    this.syncTransform();
  }

  syncTransform(): void {
    if (this.disposed) return;
    const t = this.body.translation();
    const r = this.body.rotation();
    this.lastPosition[0] = t.x;
    this.lastPosition[1] = t.y;
    this.lastPosition[2] = t.z;
    this.mesh.position.set(t.x, t.y, t.z);
    this.mesh.quaternion.set(r.x, r.y, r.z, r.w);
  }

  getWorldPosition(): [number, number, number] {
    // A removed rigid body must never be queried: Rapier traps on stale handles.
    if (this.disposed) return [this.lastPosition[0], this.lastPosition[1], this.lastPosition[2]];
    const t = this.body.translation();
    return [t.x, t.y, t.z];
  }

  /**
   * World-space centre of the body's lowest voxels (within ~2 voxels of its lowest point):
   * where a tumbling chunk actually strikes what it lands on.
   */
  getLowestPoint(): [number, number, number] {
    if (this.disposed || this.voxels.length === 0) return this.getWorldPosition();
    const t = this.body.translation();
    const r = this.body.rotation();
    // Rotation matrix rows from the unit quaternion.
    const { x: qx, y: qy, z: qz, w: qw } = r;
    const m00 = 1 - 2 * (qy * qy + qz * qz), m01 = 2 * (qx * qy - qz * qw), m02 = 2 * (qx * qz + qy * qw);
    const m10 = 2 * (qx * qy + qz * qw), m11 = 1 - 2 * (qx * qx + qz * qz), m12 = 2 * (qy * qz - qx * qw);
    const m20 = 2 * (qx * qz - qy * qw), m21 = 2 * (qy * qz + qx * qw), m22 = 1 - 2 * (qx * qx + qy * qy);
    const [cx, cy, cz] = this.localCentre;
    const n = this.voxels.length;
    const step = Math.max(1, Math.floor(n / 4000));
    const ys: number[] = [];
    let minY = Infinity;
    for (let i = 0; i < n; i += step) {
      const v = this.voxels[i];
      const lx = (v.x - cx) * VOXEL_SIZE;
      const ly = (v.y - cy) * VOXEL_SIZE;
      const lz = (v.z - cz) * VOXEL_SIZE;
      const wy = m10 * lx + m11 * ly + m12 * lz;
      ys.push(wy);
      if (wy < minY) minY = wy;
    }
    let sx = 0, sy = 0, sz = 0, k = 0;
    for (let i = 0, j = 0; i < n; i += step, j++) {
      if (ys[j] > minY + 2 * VOXEL_SIZE) continue;
      const v = this.voxels[i];
      const lx = (v.x - cx) * VOXEL_SIZE;
      const ly = (v.y - cy) * VOXEL_SIZE;
      const lz = (v.z - cz) * VOXEL_SIZE;
      sx += m00 * lx + m01 * ly + m02 * lz;
      sy += ys[j];
      sz += m20 * lx + m21 * ly + m22 * lz;
      k++;
    }
    return [t.x + sx / k, t.y + sy / k, t.z + sz / k];
  }

  getLinearVelocity(): [number, number, number] {
    if (this.disposed) return [0, 0, 0];
    const v = this.body.linvel();
    return [v.x, v.y, v.z];
  }

  getShatterThresholdForce(): number {
    const spec = MATERIALS[this.dominantMaterial] ?? MATERIALS[VoxelMaterial.Concrete];
    // Sandstone shatters more easily; stone/rebar require much heavier impacts.
    const hardnessFactor = 0.52 + spec.hardness * 1.05;
    return Math.max(30, this.massKg * 28 * hardnessFactor);
  }

  /**
   * Returns true if this cluster is eligible to shatter given the measured impact force
   * or sudden downward velocity drop.
   */
  shouldShatter(
    impactForce: number,
    velocityDrop: number,
    maxGeneration: number = MAX_SHATTER_GENERATION
  ): boolean {
    if (this.shattered) return false;
    if (this.generation >= maxGeneration) return false;
    if (this.voxelCount < MIN_SHATTER_VOXELS) return false;
    if (this.age < 0.14) return false;

    const forceThreshold = this.getShatterThresholdForce();
    if (impactForce >= forceThreshold) {
      return true;
    }

    // Fallback: sudden deceleration of a heavy falling slab.
    const spec = MATERIALS[this.dominantMaterial] ?? MATERIALS[VoxelMaterial.Concrete];
    const minVelDrop = 2.6 + spec.hardness * 2.4;
    if (this.voxelCount >= 32 && velocityDrop >= minVelDrop) {
      return true;
    }

    return false;
  }

  /**
   * Splits this cluster into 2–4 spatial sub-clusters along its longest axis (and
   * optionally the second axis for large clusters).
   */
  splitForShatter(grid: VoxelGrid): DetachedClusterData[] {
    if (this.voxels.length < MIN_SHATTER_VOXELS) return [];

    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;

    for (let i = 0; i < this.voxels.length; i++) {
      const v = this.voxels[i];
      if (v.x < minX) minX = v.x;
      if (v.y < minY) minY = v.y;
      if (v.z < minZ) minZ = v.z;
      if (v.x > maxX) maxX = v.x;
      if (v.y > maxY) maxY = v.y;
      if (v.z > maxZ) maxZ = v.z;
    }

    const spanX = maxX - minX + 1;
    const spanY = maxY - minY + 1;
    const spanZ = maxZ - minZ + 1;

    // Determine primary and secondary split axes.
    const axes: Array<{ axis: 'x' | 'y' | 'z'; span: number; mid: number }> = [
      { axis: 'x', span: spanX, mid: (minX + maxX) * 0.5 },
      { axis: 'y', span: spanY, mid: (minY + maxY) * 0.5 },
      { axis: 'z', span: spanZ, mid: (minZ + maxZ) * 0.5 },
    ];
    axes.sort((a, b) => b.span - a.span);

    const primary = axes[0];
    const secondary = axes[1];
    const splitIntoFour = this.voxels.length >= 64 && secondary.span >= 3;

    const buckets: ClusterVoxelEntry[][] = splitIntoFour
      ? [[], [], [], []]
      : [[], []];

    for (let i = 0; i < this.voxels.length; i++) {
      const v = this.voxels[i];
      const hi1 = v[primary.axis] > primary.mid ? 1 : 0;
      if (splitIntoFour) {
        const hi2 = v[secondary.axis] > secondary.mid ? 2 : 0;
        buckets[hi1 | hi2].push(v);
      } else {
        buckets[hi1].push(v);
      }
    }

    const results: DetachedClusterData[] = [];
    for (let b = 0; b < buckets.length; b++) {
      const piece = buildClusterDataFromVoxels(buckets[b], grid);
      if (piece && piece.voxelCount >= 2) {
        results.push(piece);
      }
    }

    return results;
  }

  dispose(world: RapierPhysicsWorld, scene: THREE.Scene): void {
    if (this.disposed) return;
    this.disposed = true;
    world.removeBody(this.body);
    scene.remove(this.mesh);
    this.geometry.dispose();
  }
}
