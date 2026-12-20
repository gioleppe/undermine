import RAPIER from '@dimforge/rapier3d-compat';
import { CHUNK_SIZE, VOXEL_SIZE, VoxelMaterial } from '../core';
import type { VoxelGrid } from '../voxel/voxelGrid';

export interface LocalBox {
  /** Center position relative to the voxel origin, in voxel units. */
  cx: number;
  cy: number;
  cz: number;
  /** Half-extents in voxel units. */
  hx: number;
  hy: number;
  hz: number;
}

export interface ContactImpulseEvent {
  handleA: number;
  handleB: number;
  totalForceMagnitude: number;
  maxForceMagnitude: number;
}

export interface DynamicClusterBodyOptions {
  /** World-space position of the rigid body origin. */
  position: [number, number, number];
  /** Compound box colliders in local voxel units (relative to body origin). */
  boxes: LocalBox[];
  /** Total rigid-body mass in kg. */
  mass: number;
  /** Initial linear velocity in m/s. */
  linearVelocity?: [number, number, number];
  /** Initial angular velocity in rad/s. */
  angularVelocity?: [number, number, number];
  /** Friction coefficient (default 0.65). */
  friction?: number;
  /** Restitution coefficient (default 0.12). */
  restitution?: number;
  /** Threshold above which contact force events are emitted. */
  contactForceThreshold?: number;
}

const FIXED_DT = 1 / 60;
const MAX_FRAME_DT = 0.05;
const MAX_SUBSTEPS_DESKTOP = 3;
const MAX_SUBSTEPS_MOBILE = 2;
const MAX_BOXES_PER_CHUNK = 16;

let rapierInitPromise: Promise<void> | null = null;

function ensureRapierInitialized(): Promise<void> {
  if (!rapierInitPromise) {
    rapierInitPromise = RAPIER.init();
  }
  return rapierInitPromise;
}

/**
 * Greedily merges occupied cells in a local 3D boolean/byte occupancy grid
 * into axis-aligned boxes (in local voxel coordinates), capped at `maxBoxes`.
 * If more boxes are generated than `maxBoxes`, the largest-volume boxes are retained.
 */
export function greedyMergeOccupancyToBoxes(
  occ: Uint8Array,
  sizeX: number,
  sizeY: number,
  sizeZ: number,
  originOffsetX: number,
  originOffsetY: number,
  originOffsetZ: number,
  maxBoxes: number
): LocalBox[] {
  const used = new Uint8Array(occ.length);
  const strideZ = sizeX;
  const strideY = sizeX * sizeZ;
  const boxes: Array<LocalBox & { volume: number }> = [];

  for (let y = 0; y < sizeY; y++) {
    for (let z = 0; z < sizeZ; z++) {
      for (let x = 0; x < sizeX; x++) {
        const startIdx = x + z * strideZ + y * strideY;
        if (occ[startIdx] === 0 || used[startIdx] !== 0) continue;

        // Expand along +X.
        let xEnd = x + 1;
        while (xEnd < sizeX) {
          const idx = xEnd + z * strideZ + y * strideY;
          if (occ[idx] === 0 || used[idx] !== 0) break;
          xEnd++;
        }

        // Expand along +Z.
        let zEnd = z + 1;
        while (zEnd < sizeZ) {
          let rowOk = true;
          const rowBase = zEnd * strideZ + y * strideY;
          for (let ix = x; ix < xEnd; ix++) {
            const idx = ix + rowBase;
            if (occ[idx] === 0 || used[idx] !== 0) {
              rowOk = false;
              break;
            }
          }
          if (!rowOk) break;
          zEnd++;
        }

        // Expand along +Y.
        let yEnd = y + 1;
        while (yEnd < sizeY) {
          let sliceOk = true;
          for (let iz = z; iz < zEnd && sliceOk; iz++) {
            const rowBase = iz * strideZ + yEnd * strideY;
            for (let ix = x; ix < xEnd; ix++) {
              const idx = ix + rowBase;
              if (occ[idx] === 0 || used[idx] !== 0) {
                sliceOk = false;
                break;
              }
            }
          }
          if (!sliceOk) break;
          yEnd++;
        }

        // Mark cells as used.
        for (let iy = y; iy < yEnd; iy++) {
          for (let iz = z; iz < zEnd; iz++) {
            const rowBase = iz * strideZ + iy * strideY;
            for (let ix = x; ix < xEnd; ix++) {
              used[ix + rowBase] = 1;
            }
          }
        }

        const dx = xEnd - x;
        const dy = yEnd - y;
        const dz = zEnd - z;
        const hx = dx * 0.5;
        const hy = dy * 0.5;
        const hz = dz * 0.5;
        boxes.push({
          cx: originOffsetX + x + hx,
          cy: originOffsetY + y + hy,
          cz: originOffsetZ + z + hz,
          hx,
          hy,
          hz,
          volume: dx * dy * dz,
        });
      }
    }
  }

  if (boxes.length > maxBoxes) {
    boxes.sort((a, b) => b.volume - a.volume);
    boxes.length = maxBoxes;
  }

  return boxes.map(({ cx, cy, cz, hx, hy, hz }) => ({
    cx,
    cy,
    cz,
    hx,
    hy,
    hz,
  }));
}

export class RapierPhysicsWorld {
  private readonly maxSubsteps: number;
  private world: RAPIER.World | null = null;
  private eventQueue: RAPIER.EventQueue | null = null;
  private groundBody: RAPIER.RigidBody | null = null;
  private terrainBody: RAPIER.RigidBody | null = null;
  private terrainColliders: RAPIER.Collider[] = [];
  private dynamicBodies = new Set<RAPIER.RigidBody>();
  private bodyByColliderHandle = new Map<number, RAPIER.RigidBody>();
  private colliderHandlesByBody = new Map<number, number[]>();
  private contactImpulses: ContactImpulseEvent[] = [];
  private accumulator = 0;
  private terrainDirty = true;
  private initialized = false;
  private disposed = false;

  constructor(options?: { mobile?: boolean }) {
    this.maxSubsteps = options?.mobile ? MAX_SUBSTEPS_MOBILE : MAX_SUBSTEPS_DESKTOP;
  }

  async init(): Promise<void> {
    if (this.initialized) return;
    await ensureRapierInitialized();
    if (this.disposed) return;

    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
    world.timestep = FIXED_DT;
    this.world = world;
    this.eventQueue = new RAPIER.EventQueue(true);

    // Static quarry floor plane at y = 0.
    const groundDesc = RAPIER.RigidBodyDesc.fixed();
    this.groundBody = world.createRigidBody(groundDesc);
    const groundCollider = RAPIER.ColliderDesc.cuboid(250, 0.5, 250)
      .setTranslation(0, -0.5, 0)
      .setFriction(0.8)
      .setRestitution(0.08);
    world.createCollider(groundCollider, this.groundBody);

    // Dedicated static body hosting merged chunk colliders for remaining voxel terrain.
    this.terrainBody = world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
    this.initialized = true;
    this.terrainDirty = true;
  }

  isReady(): boolean {
    return this.initialized && !this.disposed && this.world !== null;
  }

  markTerrainDirty(): void {
    this.terrainDirty = true;
  }

  /**
   * Rebuilds static terrain colliders from the current VoxelGrid if dirty.
   * Uses chunk-level greedy AABB merging for fast collision with falling debris.
   */
  syncTerrainColliders(grid: VoxelGrid, force = false): void {
    if (!this.world || !this.terrainBody) return;
    if (!this.terrainDirty && !force) return;
    this.terrainDirty = false;

    // Remove previous static terrain colliders.
    for (let i = 0; i < this.terrainColliders.length; i++) {
      this.world.removeCollider(this.terrainColliders[i], false);
    }
    this.terrainColliders.length = 0;

    const w = grid.width;
    const h = grid.height;
    const d = grid.depth;
    const materials = grid.materials;
    const strideZ = w;
    const strideY = w * d;

    const chunksX = Math.ceil(w / CHUNK_SIZE);
    const chunksY = Math.ceil(h / CHUNK_SIZE);
    const chunksZ = Math.ceil(d / CHUNK_SIZE);

    const occ = new Uint8Array(CHUNK_SIZE * CHUNK_SIZE * CHUNK_SIZE);

    for (let cy = 0; cy < chunksY; cy++) {
      const y0 = cy * CHUNK_SIZE;
      const sy = Math.min(CHUNK_SIZE, h - y0);
      for (let cz = 0; cz < chunksZ; cz++) {
        const z0 = cz * CHUNK_SIZE;
        const sz = Math.min(CHUNK_SIZE, d - z0);
        for (let cx = 0; cx < chunksX; cx++) {
          const x0 = cx * CHUNK_SIZE;
          const sx = Math.min(CHUNK_SIZE, w - x0);

          let hasSolid = false;
          let oi = 0;
          for (let ly = 0; ly < sy; ly++) {
            const wy = y0 + ly;
            const yBase = wy * strideY;
            for (let lz = 0; lz < sz; lz++) {
              const wz = z0 + lz;
              const zBase = yBase + wz * strideZ;
              for (let lx = 0; lx < sx; lx++) {
                const mat = materials[zBase + x0 + lx];
                if (mat !== VoxelMaterial.Air) {
                  occ[oi++] = 1;
                  hasSolid = true;
                } else {
                  occ[oi++] = 0;
                }
              }
            }
          }

          if (!hasSolid) continue;

          // If chunk is dense enough to act as a solid block, merge with greedy AABBs.
          const boxes = greedyMergeOccupancyToBoxes(
            occ,
            sx,
            sy,
            sz,
            x0,
            y0,
            z0,
            MAX_BOXES_PER_CHUNK
          );

          for (let b = 0; b < boxes.length; b++) {
            const box = boxes[b];
            const tx = grid.originX + box.cx * VOXEL_SIZE;
            const ty = grid.originY + box.cy * VOXEL_SIZE;
            const tz = grid.originZ + box.cz * VOXEL_SIZE;
            const hx = Math.max(0.02, box.hx * VOXEL_SIZE);
            const hy = Math.max(0.02, box.hy * VOXEL_SIZE);
            const hz = Math.max(0.02, box.hz * VOXEL_SIZE);

            const colDesc = RAPIER.ColliderDesc.cuboid(hx, hy, hz)
              .setTranslation(tx, ty, tz)
              .setFriction(0.75)
              .setRestitution(0.08);
            const col = this.world.createCollider(colDesc, this.terrainBody);
            this.terrainColliders.push(col);
          }
        }
      }
    }
  }

  addDynamicCluster(options: DynamicClusterBodyOptions): RAPIER.RigidBody | null {
    if (!this.world) return null;

    const {
      position,
      boxes,
      mass,
      linearVelocity,
      angularVelocity,
      friction = 0.68,
      restitution = 0.12,
      contactForceThreshold = 15,
    } = options;

    if (
      !Number.isFinite(position[0]) ||
      !Number.isFinite(position[1]) ||
      !Number.isFinite(position[2])
    ) {
      return null;
    }

    const safeMass = Number.isFinite(mass) ? Math.max(0.25, mass) : 1.0;
    const safeBoxes: LocalBox[] =
      boxes.length > 0
        ? boxes
        : [{ cx: 0, cy: 0, cz: 0, hx: 0.5, hy: 0.5, hz: 0.5 }];

    const bodyDesc = RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(position[0], position[1], position[2])
      .setLinearDamping(0.1)
      .setAngularDamping(0.18)
      .setCcdEnabled(false);

    if (
      linearVelocity &&
      Number.isFinite(linearVelocity[0]) &&
      Number.isFinite(linearVelocity[1]) &&
      Number.isFinite(linearVelocity[2])
    ) {
      bodyDesc.setLinvel(linearVelocity[0], linearVelocity[1], linearVelocity[2]);
    }
    if (
      angularVelocity &&
      Number.isFinite(angularVelocity[0]) &&
      Number.isFinite(angularVelocity[1]) &&
      Number.isFinite(angularVelocity[2])
    ) {
      bodyDesc.setAngvel({
        x: angularVelocity[0],
        y: angularVelocity[1],
        z: angularVelocity[2],
      });
    }

    const body = this.world.createRigidBody(bodyDesc);
    const totalBoxVolume = Math.max(
      0.001,
      safeBoxes.reduce(
        (sum, b) => sum + Math.max(0.001, b.hx * b.hy * b.hz * 8),
        0
      )
    );

    const handles: number[] = [];
    for (let i = 0; i < safeBoxes.length; i++) {
      const b = safeBoxes[i];
      const boxVol = Math.max(0.001, b.hx * b.hy * b.hz * 8);
      const colMass = Math.max(0.05, safeMass * (boxVol / totalBoxVolume));

      const colDesc = RAPIER.ColliderDesc.cuboid(
        Math.max(0.025, b.hx * VOXEL_SIZE),
        Math.max(0.025, b.hy * VOXEL_SIZE),
        Math.max(0.025, b.hz * VOXEL_SIZE)
      )
        .setTranslation(
          b.cx * VOXEL_SIZE,
          b.cy * VOXEL_SIZE,
          b.cz * VOXEL_SIZE
        )
        .setMass(colMass)
        .setFriction(friction)
        .setRestitution(restitution)
        .setActiveEvents(RAPIER.ActiveEvents.CONTACT_FORCE_EVENTS)
        .setContactForceEventThreshold(contactForceThreshold);

      const collider = this.world.createCollider(colDesc, body);
      handles.push(collider.handle);
      this.bodyByColliderHandle.set(collider.handle, body);
    }

    this.dynamicBodies.add(body);
    this.colliderHandlesByBody.set(body.handle, handles);
    return body;
  }

  getBodyByColliderHandle(handle: number): RAPIER.RigidBody | undefined {
    return this.bodyByColliderHandle.get(handle);
  }

  removeBody(body: RAPIER.RigidBody): void {
    if (!this.world) return;
    if (!this.dynamicBodies.has(body)) return;

    const handles = this.colliderHandlesByBody.get(body.handle);
    if (handles) {
      for (let i = 0; i < handles.length; i++) {
        this.bodyByColliderHandle.delete(handles[i]);
      }
      this.colliderHandlesByBody.delete(body.handle);
    }
    this.dynamicBodies.delete(body);
    this.world.removeRigidBody(body);
  }

  clearDynamicBodies(): void {
    if (!this.world) return;
    for (const body of this.dynamicBodies) {
      this.world.removeRigidBody(body);
    }
    this.dynamicBodies.clear();
    this.bodyByColliderHandle.clear();
    this.colliderHandlesByBody.clear();
    this.contactImpulses.length = 0;
  }

  step(dt: number): void {
    if (!this.world || !this.eventQueue) return;

    this.contactImpulses.length = 0;
    const clampedDt = Math.min(Math.max(0, dt), MAX_FRAME_DT);
    this.accumulator += clampedDt;

    let steps = 0;
    while (this.accumulator >= FIXED_DT && steps < this.maxSubsteps) {
      try {
        this.world.step(this.eventQueue);
        this.eventQueue.drainContactForceEvents((event) => {
          this.contactImpulses.push({
            handleA: event.collider1(),
            handleB: event.collider2(),
            totalForceMagnitude: event.totalForceMagnitude(),
            maxForceMagnitude: event.maxForceMagnitude(),
          });
        });
      } catch (err) {
        console.warn('[RapierPhysicsWorld] step error:', err);
        this.accumulator = 0;
        break;
      }
      this.accumulator -= FIXED_DT;
      steps++;
    }
  }

  getContactImpulses(): readonly ContactImpulseEvent[] {
    return this.contactImpulses;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearDynamicBodies();
    this.terrainColliders.length = 0;
    if (this.eventQueue) {
      this.eventQueue.free();
      this.eventQueue = null;
    }
    if (this.world) {
      this.world.free();
      this.world = null;
    }
    this.groundBody = null;
    this.terrainBody = null;
    this.initialized = false;
  }
}
