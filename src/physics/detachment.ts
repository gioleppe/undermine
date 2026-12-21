import type * as THREE from 'three';
import {
  CORE_DROP_HEIGHT_M,
  STRESS_TELEGRAPH_DURATION,
  SUPPORT_RATIO_MIN,
  VoxelMaterial,
  gameEvents,
} from '../core';
import type { VoxelGrid } from '../voxel/voxelGrid';
import {
  analyzeStructuralStress,
  findConnectivity,
  type DetachedClusterData,
} from './connectivity';
import { DebrisBody } from './debrisBody';
import { RapierPhysicsWorld } from './rapierWorld';

export interface ActiveStressTelegraph {
  id: number;
  neckVoxels: number[];
  supportedVoxelCount: number;
  supportRatio: number;
  worldCenter: [number, number, number];
  remaining: number;
}

export interface DetachmentUpdateResult {
  newlyCollapsedVoxels: number;
  newlyDroppedCores: number;
  activeBodyCount: number;
  activeTelegraphCount: number;
}

export interface DetachmentSystemOptions {
  supportRatioMin?: number;
  mobile?: boolean;
}

const MAX_DYNAMIC_BODIES_DESKTOP = 40;
const MAX_DYNAMIC_BODIES_MOBILE = 20;
const MAX_COLLIDER_BOXES_DESKTOP = 16;
const MAX_COLLIDER_BOXES_MOBILE = 8;
const MAX_SHATTERS_PER_FRAME_DESKTOP = 2;
const MAX_SHATTERS_PER_FRAME_MOBILE = 1;
const MAX_SHATTER_GEN_DESKTOP = 3;
const MAX_SHATTER_GEN_MOBILE = 2;
const MAX_TERRAIN_CRUSHES_DESKTOP = 2;
const MAX_TERRAIN_CRUSHES_MOBILE = 1;
const MIN_DEBRIS_BODY_VOXELS = 3;
const COLLAPSE_DROP_DELTA_M = 0.65;
const COLLAPSE_SETTLE_SECONDS = 0.45;
const SETTLED_SPEED_SQ = 0.25 * 0.25;
const MAX_DEBRIS_AGE_SECONDS = 60;
/** Clusters at least this big tip over toward the side that lost its support (see `toppleVelocity`). */
const TOPPLE_MIN_VOXELS = 60;
/** Horizontal offset (m) between the release point and the centre of mass below which a cluster drops straight. */
const TOPPLE_MIN_OFFSET_M = 0.3;
const TOPPLE_MIN_RAD_S = 0.25;
const TOPPLE_MAX_RAD_S = 0.9;

/**
 * Initial motion of a freshly detached cluster that was released at `release` (where its last
 * support was cut / failed). A structure leaning on one side pivots about that support: its
 * centre of mass swings away from the release point, so it falls toward the side that was cut
 * first (notch-and-fell). Returns null for small or centred clusters (they drop straight).
 */
export function toppleVelocity(
  com: [number, number, number],
  release: [number, number, number],
  voxelCount: number
): { linear: [number, number, number]; angular: [number, number, number] } | null {
  if (voxelCount < TOPPLE_MIN_VOXELS) return null;
  const rx = com[0] - release[0];
  const ry = com[1] - release[1];
  const rz = com[2] - release[2];
  const dist = Math.hypot(rx, rz);
  if (dist < TOPPLE_MIN_OFFSET_M || ry <= 0) return null;
  const dx = rx / dist;
  const dz = rz / dist;
  // Leaning further out over the pivot (relative to the height of the mass) tips faster.
  const w = Math.min(TOPPLE_MAX_RAD_S, Math.max(TOPPLE_MIN_RAD_S, 0.2 + (0.9 * dist) / Math.max(0.5, ry)));
  // Rotation about the horizontal axis up × dir: the top moves toward +dir.
  const ax = dz * w;
  const az = -dx * w;
  // Centre-of-mass velocity of a rigid rotation about the release point: ω × r.
  const linear: [number, number, number] = [-az * ry, az * rx - ax * rz, ax * ry];
  return { linear, angular: [ax, 0, az] };
}

export class DetachmentSystem {
  readonly physicsWorld: RapierPhysicsWorld;
  private readonly scene: THREE.Scene;
  private readonly bodies: DebrisBody[] = [];
  private readonly bodyByHandle = new Map<number, DebrisBody>();
  private readonly telegraphs: ActiveStressTelegraph[] = [];
  private readonly telegraphedVoxels = new Set<number>();

  private readonly mobile: boolean;
  private readonly maxDynamicBodies: number;
  private readonly maxColliderBoxes: number;
  private readonly maxShattersPerFrame: number;
  private readonly maxShatterGeneration: number;
  private readonly maxTerrainCrushesPerFrame: number;

  private nextClusterId = 1;
  private nextTelegraphId = 1;
  private supportRatioMin: number;
  private pendingCollapsedVoxels = 0;
  private pendingDroppedCores = 0;

  constructor(
    scene: THREE.Scene,
    physicsWorld: RapierPhysicsWorld,
    supportRatioMinOrOptions: number | DetachmentSystemOptions = SUPPORT_RATIO_MIN
  ) {
    this.scene = scene;
    this.physicsWorld = physicsWorld;
    if (typeof supportRatioMinOrOptions === 'number') {
      this.supportRatioMin = supportRatioMinOrOptions;
      this.mobile = false;
    } else {
      this.supportRatioMin = supportRatioMinOrOptions.supportRatioMin ?? SUPPORT_RATIO_MIN;
      this.mobile = supportRatioMinOrOptions.mobile ?? false;
    }
    this.maxDynamicBodies = this.mobile
      ? MAX_DYNAMIC_BODIES_MOBILE
      : MAX_DYNAMIC_BODIES_DESKTOP;
    this.maxColliderBoxes = this.mobile
      ? MAX_COLLIDER_BOXES_MOBILE
      : MAX_COLLIDER_BOXES_DESKTOP;
    this.maxShattersPerFrame = this.mobile
      ? MAX_SHATTERS_PER_FRAME_MOBILE
      : MAX_SHATTERS_PER_FRAME_DESKTOP;
    this.maxShatterGeneration = this.mobile
      ? MAX_SHATTER_GEN_MOBILE
      : MAX_SHATTER_GEN_DESKTOP;
    this.maxTerrainCrushesPerFrame = this.mobile
      ? MAX_TERRAIN_CRUSHES_MOBILE
      : MAX_TERRAIN_CRUSHES_DESKTOP;
  }

  getActiveBodies(): readonly DebrisBody[] {
    return this.bodies;
  }

  getUncountedActiveTotals(): { voxels: number; cores: number } {
    let voxels = 0;
    let cores = 0;
    for (let i = 0; i < this.bodies.length; i++) {
      const b = this.bodies[i];
      if (!b.countedAsCollapsed) voxels += b.voxelCount;
      if (!b.countedCoresDropped) cores += b.coreVoxelCount;
    }
    return { voxels, cores };
  }

  getActiveTelegraphs(): readonly ActiveStressTelegraph[] {
    return this.telegraphs;
  }

  /**
   * Call whenever voxels are broken or modified in the grid.
   * Immediately detaches disconnected clusters and queues stress telegraphs
   * for any newly over-stressed structural necks.
   */
  onVoxelsChanged(grid: VoxelGrid, releasePoint?: [number, number, number]): DetachedClusterData[] {
    this.physicsWorld.markTerrainDirty();
    const detached = this.checkAndDetach(grid, releasePoint);
    this.queueStressTelegraphs(grid);
    return detached;
  }

  /**
   * Runs connectivity flood-fill, removes disconnected clusters from the grid,
   * spawns dynamic DebrisBodies, and emits `physics:detached`.
   * `releasePoint` (world space): where support was just removed; big clusters tip away from it.
   */
  checkAndDetach(grid: VoxelGrid, releasePoint?: [number, number, number]): DetachedClusterData[] {
    const result = findConnectivity(grid);
    if (result.detachedClusters.length === 0) {
      return [];
    }

    const spawned: DetachedClusterData[] = [];

    for (let i = 0; i < result.detachedClusters.length; i++) {
      const cluster = result.detachedClusters[i];

      // Remove detached voxels from the static voxel grid first.
      for (let k = 0; k < cluster.indices.length; k++) {
        const idx = cluster.indices[k];
        const [vx, vy, vz] = grid.coordsFromIndex(idx);
        grid.set(vx, vy, vz, VoxelMaterial.Air);
      }

      const [cx, cy, cz] = cluster.centerVoxel;
      const worldCenter = grid.voxelToWorld(cx, cy, cz);
      const clusterId = this.nextClusterId++;

      // Emit detachment event immediately so audio/FX/goals react on the exact frame.
      gameEvents.emit('physics:detached', {
        clusterId,
        voxelCount: cluster.voxelCount,
        mass: cluster.mass,
        worldCenter,
        dominantMaterial: cluster.dominantMaterial,
        coreVoxelCount: cluster.coreVoxelCount,
      });

      if (cluster.voxelCount < MIN_DEBRIS_BODY_VOXELS) {
        // Tiny 1-2 voxel fragments crumble immediately into particles without allocating a full rigid body.
        this.pendingCollapsedVoxels += cluster.voxelCount;
        this.pendingDroppedCores += cluster.coreVoxelCount;
        gameEvents.emit('physics:crumble', {
          worldPos: worldCenter,
          material: cluster.dominantMaterial,
          speed: 3.0,
        });
      } else {
        const topple = releasePoint ? toppleVelocity(worldCenter, releasePoint, cluster.voxelCount) : null;
        const body = topple
          ? this.spawnDebrisBody(cluster, grid, clusterId, 0, topple.linear, topple.angular)
          : this.spawnDebrisBody(cluster, grid, clusterId, 0, [
              (Math.random() - 0.5) * 0.25,
              -0.35,
              (Math.random() - 0.5) * 0.25,
            ]);
        if (!body) {
          this.pendingCollapsedVoxels += cluster.voxelCount;
          this.pendingDroppedCores += cluster.coreVoxelCount;
        }
      }

      spawned.push(cluster);
    }

    this.physicsWorld.markTerrainDirty();
    return spawned;
  }

  private queueStressTelegraphs(grid: VoxelGrid): void {
    const stress = analyzeStructuralStress(grid, this.supportRatioMin);
    if (stress.failures.length === 0) return;

    for (let i = 0; i < stress.failures.length; i++) {
      const failure = stress.failures[i];

      // Skip if this neck overlaps an already-active telegraph.
      let alreadyTracked = false;
      for (let k = 0; k < failure.neckVoxels.length; k++) {
        if (this.telegraphedVoxels.has(failure.neckVoxels[k])) {
          alreadyTracked = true;
          break;
        }
      }
      if (alreadyTracked) continue;

      const id = this.nextTelegraphId++;
      for (let k = 0; k < failure.neckVoxels.length; k++) {
        this.telegraphedVoxels.add(failure.neckVoxels[k]);
      }

      this.telegraphs.push({
        id,
        neckVoxels: failure.neckVoxels,
        supportedVoxelCount: failure.supportedVoxelCount,
        supportRatio: failure.supportRatio,
        worldCenter: failure.worldCenter,
        remaining: STRESS_TELEGRAPH_DURATION,
      });

      grid.highlightStressVoxels(failure.neckVoxels, true);

      gameEvents.emit('physics:stress', {
        id,
        worldCenter: failure.worldCenter,
        neckVoxels: failure.neckVoxels,
        supportedVoxelCount: failure.supportedVoxelCount,
        supportRatio: failure.supportRatio,
        duration: STRESS_TELEGRAPH_DURATION,
      });
    }
  }

  private spawnDebrisBody(
    cluster: DetachedClusterData,
    grid: VoxelGrid,
    clusterId: number,
    generation: number,
    linearVelocity?: [number, number, number],
    angularVelocity?: [number, number, number]
  ): DebrisBody | null {
    if (!this.physicsWorld.isReady()) return null;

    // Enforce body cap by evicting oldest settled/small body if needed.
    if (this.bodies.length >= this.maxDynamicBodies) {
      let evictIndex = -1;
      let bestScore = -1;
      for (let i = 0; i < this.bodies.length; i++) {
        const b = this.bodies[i];
        const score = b.age + (b.countedAsCollapsed ? 20 : 0) + b.settledTime * 5;
        if (score > bestScore) {
          bestScore = score;
          evictIndex = i;
        }
      }
      if (evictIndex >= 0) {
        const evicted = this.bodies.splice(evictIndex, 1)[0];
        if (!evicted.countedAsCollapsed) {
          this.pendingCollapsedVoxels += evicted.voxelCount;
        }
        if (!evicted.countedCoresDropped && evicted.coreVoxelCount > 0) {
          this.pendingDroppedCores += evicted.coreVoxelCount;
        }
        this.bodyByHandle.delete(evicted.body.handle);
        evicted.dispose(this.physicsWorld, this.scene);
      }
    }

    try {
      const debris = new DebrisBody({
        id: clusterId,
        cluster,
        grid,
        world: this.physicsWorld,
        scene: this.scene,
        generation,
        linearVelocity: linearVelocity ?? [0, 0, 0],
        angularVelocity: angularVelocity ?? [
          (Math.random() - 0.5) * 0.6,
          (Math.random() - 0.5) * 0.3,
          (Math.random() - 0.5) * 0.6,
        ],
        maxColliderBoxes: this.maxColliderBoxes,
        castShadow: !this.mobile && cluster.voxelCount >= 80,
      });

      this.bodies.push(debris);
      this.bodyByHandle.set(debris.body.handle, debris);
      return debris;
    } catch (err) {
      console.warn('[DetachmentSystem] Failed to spawn debris body:', err);
      return null;
    }
  }

  update(dt: number, grid: VoxelGrid): DetachmentUpdateResult {
    let newlyCollapsedVoxels = this.pendingCollapsedVoxels;
    let newlyDroppedCores = this.pendingDroppedCores;
    this.pendingCollapsedVoxels = 0;
    this.pendingDroppedCores = 0;

    // 1. Advance active stress telegraphs and fracture expired necks.
    let fracturedAny = false;
    const neckSum: [number, number, number, number] = [0, 0, 0, 0];
    for (let i = this.telegraphs.length - 1; i >= 0; i--) {
      const tel = this.telegraphs[i];
      tel.remaining -= dt;
      if (tel.remaining > 0) continue;

      this.telegraphs.splice(i, 1);
      grid.highlightStressVoxels(tel.neckVoxels, false);

      for (let k = 0; k < tel.neckVoxels.length; k++) {
        const idx = tel.neckVoxels[k];
        this.telegraphedVoxels.delete(idx);
        const mat = grid.materials[idx] as VoxelMaterial;
        if (mat !== VoxelMaterial.Air && mat !== VoxelMaterial.Bedrock) {
          const [vx, vy, vz] = grid.coordsFromIndex(idx);
          grid.set(vx, vy, vz, VoxelMaterial.Air);
          fracturedAny = true;
          neckSum[0] += vx;
          neckSum[1] += vy;
          neckSum[2] += vz;
          neckSum[3]++;
          gameEvents.emit('voxel:broken', {
            x: vx,
            y: vy,
            z: vz,
            material: mat,
            worldPos: grid.voxelToWorld(vx, vy, vz),
            byPlayer: false,
            cause: 'collapse',
          });
        }
      }
    }

    if (fracturedAny) {
      const n = Math.max(1, neckSum[3]);
      this.onVoxelsChanged(grid, grid.voxelToWorld(neckSum[0] / n, neckSum[1] / n, neckSum[2] / n));
    }

    // 2. Sync terrain colliders if dirty, then step physics.
    if (this.physicsWorld.isReady()) {
      this.physicsWorld.syncTerrainColliders(grid);
      this.physicsWorld.step(dt);
    }

    // 3. Gather peak impact force per dynamic body from Rapier contact events.
    const peakForceByBody = new Map<DebrisBody, number>();
    const impulses = this.physicsWorld.getContactImpulses();
    for (let i = 0; i < impulses.length; i++) {
      const ev = impulses[i];
      const bodyA = this.physicsWorld.getBodyByColliderHandle(ev.handleA);
      if (bodyA) {
        const debrisA = this.bodyByHandle.get(bodyA.handle);
        if (debrisA) {
          const prev = peakForceByBody.get(debrisA) ?? 0;
          if (ev.totalForceMagnitude > prev) {
            peakForceByBody.set(debrisA, ev.totalForceMagnitude);
          }
        }
      }
      const bodyB = this.physicsWorld.getBodyByColliderHandle(ev.handleB);
      if (bodyB) {
        const debrisB = this.bodyByHandle.get(bodyB.handle);
        if (debrisB) {
          const prev = peakForceByBody.get(debrisB) ?? 0;
          if (ev.totalForceMagnitude > prev) {
            peakForceByBody.set(debrisB, ev.totalForceMagnitude);
          }
        }
      }
    }

    // 4. Sync transforms, score collapsed mass/cores, shed crumble, crush weak terrain, and detect shatters.
    const toShatter: Array<{ debris: DebrisBody; impactForce: number }> = [];
    let terrainCrushedAny = false;
    let terrainCrushesThisFrame = 0;
    const crushSum: [number, number, number, number] = [0, 0, 0, 0];

    for (let i = this.bodies.length - 1; i >= 0; i--) {
      const debris = this.bodies[i];
      debris.age += dt;
      if (debris.impactAudioCooldown > 0) debris.impactAudioCooldown = Math.max(0, debris.impactAudioCooldown - dt);
      if (debris.crumbleShedCooldown > 0) debris.crumbleShedCooldown = Math.max(0, debris.crumbleShedCooldown - dt);
      if (debris.crushTerrainCooldown > 0) debris.crushTerrainCooldown = Math.max(0, debris.crushTerrainCooldown - dt);
      debris.syncTransform();

      const [wx, wy, wz] = debris.getWorldPosition();
      const [vx, vy, vz] = debris.getLinearVelocity();
      const speedSq = vx * vx + vy * vy + vz * vz;
      const speed = Math.sqrt(speedSq);

      const velDrop = Math.max(0, Math.abs(debris.prevVelocityY) - Math.abs(vy));
      debris.prevVelocityY = vy;

      if (speedSq < SETTLED_SPEED_SQ) {
        debris.settledTime += dt;
      } else {
        debris.settledTime = 0;
      }

      // Mid-air & tumbling crumble shedding on fast-moving chunks
      if (debris.voxelCount >= 12 && speed > 2.2 && debris.age > 0.12 && debris.crumbleShedCooldown <= 0) {
        debris.crumbleShedCooldown = 0.16 + Math.random() * 0.18;
        const spread = Math.min(1.4, Math.cbrt(debris.voxelCount) * 0.16);
        gameEvents.emit('physics:crumble', {
          worldPos: [
            wx + (Math.random() - 0.5) * spread,
            wy + (Math.random() - 0.5) * spread * 0.7,
            wz + (Math.random() - 0.5) * spread,
          ],
          material: debris.dominantMaterial,
          speed,
        });
      }

      // Count collapsed mass once it drops meaningfully, settles, falls below core height, or has been detached for 2.5s.
      const hasCollapsed =
        debris.initialY - wy >= COLLAPSE_DROP_DELTA_M ||
        wy < CORE_DROP_HEIGHT_M ||
        debris.settledTime >= COLLAPSE_SETTLE_SECONDS ||
        debris.age >= 2.5;

      if (!debris.countedAsCollapsed && hasCollapsed) {
        debris.countedAsCollapsed = true;
        newlyCollapsedVoxels += debris.voxelCount;
      }

      if (!debris.countedCoresDropped && debris.coreVoxelCount > 0 && hasCollapsed) {
        debris.countedCoresDropped = true;
        newlyDroppedCores += debris.coreVoxelCount;
      }

      const impactForce = peakForceByBody.get(debris) ?? 0;

      // Heavy falling chunks can crush/damage static weak voxels on hard impact (chain demolition)
      if (
        terrainCrushesThisFrame < this.maxTerrainCrushesPerFrame &&
        debris.voxelCount >= 28 &&
        debris.massKg >= 10 &&
        debris.crushTerrainCooldown <= 0 &&
        debris.age > 0.18 &&
        (impactForce >= debris.massKg * 18 || velDrop >= 2.8)
      ) {
        terrainCrushesThisFrame++;
        debris.crushTerrainCooldown = 0.35;
        const crushRadius = Math.min(0.95, 0.38 + Math.cbrt(debris.voxelCount) * 0.08);
        const crushDamage = Math.min(180, 45 + debris.massKg * 1.6);
        // Non-piercing carve: Armored Steel is immune to debris crush (only C4 breaches it).
        // Crush where the chunk strikes (its lowest point), not under its centre of mass:
        // a toppling tower lands on whatever its leading edge hits.
        const [lx, ly, lz] = debris.getLowestPoint();
        const hits = grid.carveSphere(lx, Math.max(0.25, ly - crushRadius * 0.3), lz, crushRadius, crushDamage);
        for (let h = 0; h < hits.length; h++) {
          const hit = hits[h];
          if (hit.broken) {
            terrainCrushedAny = true;
            crushSum[0] += hit.worldPos[0];
            crushSum[1] += hit.worldPos[1];
            crushSum[2] += hit.worldPos[2];
            crushSum[3]++;
            gameEvents.emit('voxel:broken', {
              x: hit.x,
              y: hit.y,
              z: hit.z,
              material: hit.material,
              worldPos: hit.worldPos,
              byPlayer: false,
              cause: 'collapse',
            });
          }
        }
      }

      if (
        toShatter.length < this.maxShattersPerFrame &&
        debris.shouldShatter(impactForce, velDrop, this.maxShatterGeneration)
      ) {
        debris.shattered = true;
        toShatter.push({ debris, impactForce });
      } else if (
        debris.impactAudioCooldown <= 0 &&
        debris.age > 0.1 &&
        (impactForce >= debris.massKg * 8 || velDrop >= 1.25)
      ) {
        // Non-shattering bounce/tumble impact sound & dust
        debris.impactAudioCooldown = 0.14 + Math.random() * 0.08;
        const intensity = Math.min(
          1,
          Math.max(
            impactForce / Math.max(1, debris.massKg * 32),
            velDrop / 5.5
          )
        );
        if (intensity >= 0.14) {
          gameEvents.emit('physics:impact', {
            clusterId: debris.id,
            worldPos: [wx, wy, wz],
            material: debris.dominantMaterial,
            intensity,
            massKg: debris.massKg,
          });
        }
      } else if (
        debris.age > MAX_DEBRIS_AGE_SECONDS &&
        debris.countedAsCollapsed &&
        debris.settledTime > 8
      ) {
        // Keep the rendered mesh or recycle very old settled rubble if needed.
        // Here we leave settled rubble until body cap is reached to preserve visual aftermath.
        void wx;
        void wz;
      }
    }

    if (terrainCrushedAny) {
      const n = Math.max(1, crushSum[3]);
      this.onVoxelsChanged(grid, [crushSum[0] / n, crushSum[1] / n, crushSum[2] / n]);
    }

    // 5. Process impact shatters outside main iteration (throttled per frame for mobile stability).
    for (let s = 0; s < toShatter.length; s++) {
      const { debris, impactForce } = toShatter[s];

      // An earlier shatter this frame may have evicted this body to respect the body cap
      // (spawnDebrisBody). It is already disposed and credited: touching its rigid body
      // would trap inside the Rapier WASM and poison the whole physics world.
      const idx = this.bodies.indexOf(debris);
      if (idx < 0 || debris.disposed) continue;

      const pieces = debris.splitForShatter(grid);
      const pos = debris.getWorldPosition();
      const linVel = debris.getLinearVelocity();

      // Transfer already-counted flags to avoid double counting collapsed voxels/cores.
      const parentCountedCollapsed = debris.countedAsCollapsed;
      const parentCountedCores = debris.countedCoresDropped;

      this.bodies.splice(idx, 1);
      this.bodyByHandle.delete(debris.body.handle);
      debris.dispose(this.physicsWorld, this.scene);

      let spawnedCount = 0;
      let spawnedVoxels = 0;
      let spawnedCores = 0;
      for (let p = 0; p < pieces.length; p++) {
        const piece = pieces[p];
        if (piece.voxelCount < MIN_DEBRIS_BODY_VOXELS) continue;
        const angle = (p / Math.max(1, pieces.length)) * Math.PI * 2;
        const spread = 0.8 + Math.random() * 0.8;
        const child = this.spawnDebrisBody(
          piece,
          grid,
          this.nextClusterId++,
          debris.generation + 1,
          [
            linVel[0] * 0.5 + Math.cos(angle) * spread,
            Math.max(0.6, Math.abs(linVel[1]) * 0.25 + 0.5),
            linVel[2] * 0.5 + Math.sin(angle) * spread,
          ],
          [
            (Math.random() - 0.5) * 4.0,
            (Math.random() - 0.5) * 3.0,
            (Math.random() - 0.5) * 4.0,
          ]
        );
        if (child) {
          child.countedAsCollapsed = parentCountedCollapsed;
          child.countedCoresDropped = parentCountedCores;
          spawnedCount++;
          spawnedVoxels += piece.voxelCount;
          spawnedCores += piece.coreVoxelCount;
        }
      }

      // Credit any voxels/cores from unspawned shards so collapse totals never leak.
      if (!parentCountedCollapsed && debris.voxelCount > spawnedVoxels) {
        newlyCollapsedVoxels += debris.voxelCount - spawnedVoxels;
      }
      if (!parentCountedCores && debris.coreVoxelCount > spawnedCores) {
        newlyDroppedCores += debris.coreVoxelCount - spawnedCores;
      }

      const intensity = Math.min(1, Math.max(0.25, impactForce / 200));
      gameEvents.emit('physics:shatter', {
        clusterId: debris.id,
        worldPos: pos,
        material: debris.dominantMaterial,
        intensity,
        pieceCount: spawnedCount || pieces.length,
      });
    }

    // Drain any pending credits accumulated during eviction/re-detachment this tick.
    if (this.pendingCollapsedVoxels > 0) {
      newlyCollapsedVoxels += this.pendingCollapsedVoxels;
      this.pendingCollapsedVoxels = 0;
    }
    if (this.pendingDroppedCores > 0) {
      newlyDroppedCores += this.pendingDroppedCores;
      this.pendingDroppedCores = 0;
    }

    return {
      newlyCollapsedVoxels,
      newlyDroppedCores,
      activeBodyCount: this.bodies.length,
      activeTelegraphCount: this.telegraphs.length,
    };
  }

  /**
   * Computes a gentle knockback push vector for the player when standing near
   * falling debris bodies.
   */
  getKnockbackAt(
    playerPos: [number, number, number],
    radius: number = 1.6
  ): [number, number, number] {
    let pushX = 0;
    let pushY = 0;
    let pushZ = 0;
    const radiusSq = radius * radius;

    for (let i = 0; i < this.bodies.length; i++) {
      const debris = this.bodies[i];
      const [bx, by, bz] = debris.getWorldPosition();
      const dx = playerPos[0] - bx;
      const dy = playerPos[1] - by;
      const dz = playerPos[2] - bz;
      const distSq = dx * dx + dy * dy + dz * dz;
      if (distSq > radiusSq || distSq < 1e-4) continue;

      const [vx, vy, vz] = debris.getLinearVelocity();
      const speed = Math.sqrt(vx * vx + vy * vy + vz * vz);
      if (speed < 0.8) continue;

      const dist = Math.sqrt(distSq);
      const falloff = 1 - dist / radius;
      const strength = Math.min(4.5, falloff * speed * 0.45);
      pushX += (dx / dist) * strength;
      pushY += Math.max(0, 0.35 * strength);
      pushZ += (dz / dist) * strength;
    }

    return [pushX, pushY, pushZ];
  }

  /**
   * Pushes active debris bodies away from a blast centre (C4 shock wave).
   * `strength` is a velocity change in m/s at the centre, falling off linearly to 0 at `radius`.
   */
  applyRadialImpulse(
    center: [number, number, number],
    radius: number,
    strength: number
  ): void {
    if (radius <= 0 || strength <= 0) return;
    const radiusSq = radius * radius;
    for (let i = 0; i < this.bodies.length; i++) {
      const debris = this.bodies[i];
      if (debris.disposed) continue;
      const [bx, by, bz] = debris.getWorldPosition();
      const dx = bx - center[0];
      const dy = by - center[1];
      const dz = bz - center[2];
      const distSq = dx * dx + dy * dy + dz * dz;
      if (distSq > radiusSq) continue;
      const dist = Math.sqrt(distSq);
      const falloff = 1 - dist / radius;
      // Big slabs get nudged, small rubble gets thrown.
      const dv = (strength * falloff) / (1 + debris.voxelCount / 400);
      const inv = dist > 1e-3 ? 1 / dist : 0;
      const nx = dx * inv;
      const ny = dist > 1e-3 ? dy * inv : 1;
      const nz = dz * inv;
      const m = debris.massKg;
      try {
        debris.body.applyImpulse(
          { x: nx * dv * m, y: (Math.max(0.25, ny) * dv + dv * 0.3) * m, z: nz * dv * m },
          true
        );
      } catch {
        // Body may have been removed this frame; ignore.
      }
    }
  }

  reset(grid?: VoxelGrid): void {
    if (grid) {
      for (let i = 0; i < this.telegraphs.length; i++) {
        grid.highlightStressVoxels(this.telegraphs[i].neckVoxels, false);
      }
    }
    this.telegraphs.length = 0;
    this.telegraphedVoxels.clear();

    for (let i = 0; i < this.bodies.length; i++) {
      this.bodies[i].dispose(this.physicsWorld, this.scene);
    }
    this.bodies.length = 0;
    this.bodyByHandle.clear();
    this.physicsWorld.clearDynamicBodies();
    this.physicsWorld.markTerrainDirty();
    this.nextClusterId = 1;
    this.nextTelegraphId = 1;
    this.pendingCollapsedVoxels = 0;
    this.pendingDroppedCores = 0;
  }

  dispose(): void {
    this.reset();
  }
}
