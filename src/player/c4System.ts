import * as THREE from 'three';
import {
  EventBus,
  VoxelMaterial,
  gameEvents,
  getActiveUpgrades,
  getMaterialSpec,
  type ActiveUpgrades,
  type LevelLoadout,
} from '../core';
import { raycastVoxels, type VoxelGrid } from '../voxel';

// ── Tuning ────────────────────────────────────────────────────────────────────
export const C4_MAX_PLANT_DISTANCE_M = 7.5;
/** Breach radius: everything except Bedrock inside it is destroyed (Armored Steel included). */
export const C4_BREACH_RADIUS_M = 1.05;
export const C4_SHAPED_BREACH_MULT = 1.3;
/** Shock shell outer radius as a multiple of the breach radius. */
export const C4_SHOCK_RADIUS_MULT = 1.7;
export const C4_TECTONIC_SHOCK_RADIUS_MULT = 2.05;
/** Shock damage at the inner edge of the shell; falls off linearly to C4_SHOCK_EDGE_FACTOR at the rim. */
export const C4_SHOCK_DAMAGE = 120;
export const C4_TECTONIC_SHOCK_DAMAGE_MULT = 1.25;
export const C4_SHOCK_EDGE_FACTOR = 0.15;
/** The blast centre is pushed this far into the surface the charge is stuck to. */
export const C4_EMBED_DEPTH_M = 0.12;
/** Delay between pressing DET and the first charge firing. */
export const C4_FUSE_SEC = 0.35;
/** Delay between successive charges in a sequence (planting order). */
export const C4_SEQUENCE_INTERVAL_SEC = 0.2;

/** Free-play (recharging pack) numbers. */
export const C4_BASE_MAX_CHARGES = 3;
export const C4_SHAPED_MAX_CHARGES = 4;
export const C4_BASE_RECHARGE_SEC = 10;
export const C4_SHAPED_RECHARGE_SEC = 7;

/** Max `voxel:damaged` events emitted per blast for shell feedback (keeps FX/audio cheap). */
const MAX_SHELL_FEEDBACK_EVENTS = 24;

/**
 * - `disabled`: no C4 this level (free play without the upgrade, or a loadout with 0 charges).
 * - `recharge`: free-play pack, recharging, requires the `c4Charges` upgrade.
 * - `fixed`:    level loadout, fixed number of charges, no recharge.
 */
export type C4Mode = 'disabled' | 'recharge' | 'fixed';

export interface C4State {
  /** C4 can be used on this level at all. */
  unlocked: boolean;
  mode: C4Mode;
  /** Charges in hand (not planted, not spent). */
  availableCharges: number;
  /** Pack size (recharge) or total charges issued for the level (fixed). */
  maxCharges: number;
  /** Charges planted, including those armed in a running detonation sequence. */
  plantedCount: number;
  /** Fixed loadouts: charges already detonated. Always 0 in recharge mode. */
  spentCount: number;
  /** Recharge mode: progress of the next charge (1 when the pack is full). */
  rechargeProgress: number;
  /** A detonation sequence is running (planting / detonating is blocked). */
  sequenceActive: boolean;
}

export type C4PlantResult =
  | 'planted'
  | 'disabled'
  | 'empty'
  | 'sequence_running'
  | 'no_target';

export interface C4UpdateResult {
  /** Charges that fired this frame (0 or 1). */
  detonations: number;
  /** Voxels broken by those charges. */
  brokenCount: number;
  /** Idle charges removed because the voxel they were stuck to disappeared. */
  refunded: number;
}

interface PlantedCharge {
  mesh: THREE.Group;
  ledMat: THREE.MeshBasicMaterial;
  radiusMesh: THREE.Mesh;
  /** Blast centre (slightly embedded into the surface). */
  worldPos: [number, number, number];
  /** Surface point where the charge sits (for events / UI). */
  surfacePos: [number, number, number];
  /** Voxel the charge is stuck to. */
  anchor: [number, number, number];
  age: number;
  blinkPhase: number;
}

export function getC4BreachRadius(upgrades: ActiveUpgrades): number {
  return C4_BREACH_RADIUS_M * (upgrades.shapedC4 ? C4_SHAPED_BREACH_MULT : 1);
}

export function getC4ShockRadius(upgrades: ActiveUpgrades): number {
  return (
    getC4BreachRadius(upgrades) *
    (upgrades.tectonicResonator ? C4_TECTONIC_SHOCK_RADIUS_MULT : C4_SHOCK_RADIUS_MULT)
  );
}

/**
 * Number of charges issued for a level. `null` = free-play (recharging pack).
 * Shaped C4 adds +1 to any non-zero fixed loadout.
 */
export function resolveFixedCharges(
  loadout: LevelLoadout | undefined,
  upgrades: ActiveUpgrades
): number | null {
  if (!loadout || loadout.c4Charges === null || loadout.c4Charges === undefined) return null;
  const n = Math.max(0, Math.floor(loadout.c4Charges));
  return n > 0 && upgrades.shapedC4 ? n + 1 : n;
}

export class C4System {
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.Camera;
  private readonly eventBus: EventBus;
  private grid: VoxelGrid | null;

  private loadout: LevelLoadout | undefined;

  /** Planted, idle charges (planting order). */
  private readonly planted: PlantedCharge[] = [];
  /** Charges armed in the running detonation sequence (firing order). */
  private readonly queue: PlantedCharge[] = [];
  private sequenceTimer = 0;
  private sequenceLength = 0;
  private sequenceFired = 0;

  /** Recharge mode: charges in hand. */
  private availableCharges = 0;
  private rechargeTimer = 0;
  private initializedUnlock = false;
  /** Fixed mode: charges detonated. */
  private spentCount = 0;

  private readonly tmpOrigin = new THREE.Vector3();
  private readonly tmpDir = new THREE.Vector3();
  private readonly tmpNormal = new THREE.Vector3();
  private readonly tmpUp = new THREE.Vector3(0, 0, 1);

  private readonly brickGeo: THREE.BoxGeometry;
  private readonly strapGeo: THREE.BoxGeometry;
  private readonly capGeo: THREE.BoxGeometry;
  private readonly ledGeo: THREE.SphereGeometry;
  private readonly radiusGeo: THREE.SphereGeometry;
  private readonly brickMat: THREE.MeshStandardMaterial;
  private readonly strapMat: THREE.MeshStandardMaterial;
  private readonly capMat: THREE.MeshStandardMaterial;
  private readonly radiusIdleMat: THREE.MeshBasicMaterial;
  private readonly radiusArmedMat: THREE.MeshBasicMaterial;

  constructor(
    scene: THREE.Scene,
    camera: THREE.Camera,
    grid: VoxelGrid | null,
    eventBus: EventBus = gameEvents
  ) {
    this.scene = scene;
    this.camera = camera;
    this.grid = grid;
    this.eventBus = eventBus;

    this.brickGeo = new THREE.BoxGeometry(0.24, 0.14, 0.08);
    this.strapGeo = new THREE.BoxGeometry(0.255, 0.032, 0.088);
    this.capGeo = new THREE.BoxGeometry(0.08, 0.06, 0.03);
    this.ledGeo = new THREE.SphereGeometry(0.018, 8, 8);
    this.radiusGeo = new THREE.SphereGeometry(1, 18, 12);

    this.brickMat = new THREE.MeshStandardMaterial({
      color: 0x4b5340,
      roughness: 0.78,
      metalness: 0.12,
    });
    this.strapMat = new THREE.MeshStandardMaterial({
      color: 0x22262b,
      roughness: 0.5,
      metalness: 0.65,
    });
    this.capMat = new THREE.MeshStandardMaterial({
      color: 0xb91c1c,
      roughness: 0.4,
      metalness: 0.25,
    });
    this.radiusIdleMat = new THREE.MeshBasicMaterial({
      color: 0xffb347,
      wireframe: true,
      transparent: true,
      opacity: 0.16,
      depthWrite: false,
    });
    this.radiusArmedMat = new THREE.MeshBasicMaterial({
      color: 0xff3b2b,
      wireframe: true,
      transparent: true,
      opacity: 0.38,
      depthWrite: false,
    });

    this.syncUnlockState();
  }

  setGrid(grid: VoxelGrid | null): void {
    this.grid = grid;
  }

  /** Sets the current level's loadout (undefined / `c4Charges: null` = free play). Does not touch planted charges. */
  setLoadout(loadout: LevelLoadout | undefined): void {
    this.loadout = loadout ? { ...loadout } : undefined;
  }

  getLoadout(): LevelLoadout | undefined {
    return this.loadout ? { ...this.loadout } : undefined;
  }

  /** Removes every charge (planted or armed) and refills the pack / resets the fixed loadout. */
  clearCharges(): void {
    this.removeAll(this.planted);
    this.removeAll(this.queue);
    this.sequenceTimer = 0;
    this.sequenceLength = 0;
    this.sequenceFired = 0;
    this.rechargeTimer = 0;
    this.spentCount = 0;

    const upgrades = getActiveUpgrades();
    if (upgrades.c4Charges) {
      this.availableCharges = upgrades.shapedC4 ? C4_SHAPED_MAX_CHARGES : C4_BASE_MAX_CHARGES;
      this.initializedUnlock = true;
    } else {
      this.availableCharges = 0;
      this.initializedUnlock = false;
    }
  }

  isSequenceActive(): boolean {
    return this.queue.length > 0;
  }

  plant(): C4PlantResult {
    this.camera.getWorldPosition(this.tmpOrigin);
    this.camera.getWorldDirection(this.tmpDir);
    return this.plantFromRay(
      [this.tmpOrigin.x, this.tmpOrigin.y, this.tmpOrigin.z],
      [this.tmpDir.x, this.tmpDir.y, this.tmpDir.z]
    );
  }

  /**
   * Plants a charge on the first destructible voxel along a world-space ray (within reach).
   * `plant()` aims it from the camera; the debug API aims it from a scripted player position.
   */
  plantFromRay(origin: [number, number, number], dir: [number, number, number]): C4PlantResult {
    const upgrades = getActiveUpgrades();
    const fixed = resolveFixedCharges(this.loadout, upgrades);
    if (fixed === null ? !upgrades.c4Charges : fixed <= 0) return 'disabled';
    if (!this.grid) return 'no_target';
    if (this.isSequenceActive()) return 'sequence_running';
    this.syncUnlockState();
    if (this.getAvailable(upgrades) <= 0) return 'empty';
    return this.plantAlongRay(origin, dir, upgrades, fixed);
  }

  private plantAlongRay(
    origin: [number, number, number],
    dir: [number, number, number],
    upgrades: ActiveUpgrades,
    fixed: number | null
  ): C4PlantResult {
    if (!this.grid) return 'no_target';
    const hit = raycastVoxels(this.grid, origin, dir, C4_MAX_PLANT_DISTANCE_M);

    if (!hit) return 'no_target';

    const spec = getMaterialSpec(hit.material);
    if (hit.material === VoxelMaterial.Bedrock || !spec.destructible) {
      return 'no_target';
    }

    const nx = hit.normal[0];
    const ny = hit.normal[1];
    const nz = hit.normal[2];
    const offset = 0.045;
    const meshPos: [number, number, number] = [
      hit.worldPos[0] + nx * offset,
      hit.worldPos[1] + ny * offset,
      hit.worldPos[2] + nz * offset,
    ];
    const blastPos: [number, number, number] = [
      hit.worldPos[0] - nx * C4_EMBED_DEPTH_M,
      hit.worldPos[1] - ny * C4_EMBED_DEPTH_M,
      hit.worldPos[2] - nz * C4_EMBED_DEPTH_M,
    ];

    const { group, ledMat } = this.createChargeMesh();
    group.position.set(meshPos[0], meshPos[1], meshPos[2]);

    this.tmpNormal.set(nx, ny, nz);
    if (this.tmpNormal.lengthSq() > 0.001) {
      this.tmpNormal.normalize();
      group.quaternion.setFromUnitVectors(this.tmpUp, this.tmpNormal);
    }

    const radiusMesh = new THREE.Mesh(this.radiusGeo, this.radiusIdleMat);
    const breach = getC4BreachRadius(upgrades);
    radiusMesh.position.set(blastPos[0], blastPos[1], blastPos[2]);
    radiusMesh.scale.setScalar(breach);
    radiusMesh.renderOrder = 2;

    this.scene.add(group);
    this.scene.add(radiusMesh);
    this.planted.push({
      mesh: group,
      ledMat,
      radiusMesh,
      worldPos: blastPos,
      surfacePos: [hit.worldPos[0], hit.worldPos[1], hit.worldPos[2]],
      anchor: [hit.x, hit.y, hit.z],
      age: 0,
      blinkPhase: Math.random() * Math.PI * 2,
    });

    if (fixed === null) {
      this.availableCharges = Math.max(0, this.availableCharges - 1);
    }

    this.eventBus.emit('c4:planted', {
      worldPos: [hit.worldPos[0], hit.worldPos[1], hit.worldPos[2]],
      plantedCount: this.planted.length,
      maxCharges: fixed ?? this.getPackSize(upgrades),
    });

    return 'planted';
  }

  /**
   * Arms every planted charge. They fire in planting order from `update()`:
   * the first after C4_FUSE_SEC, then one every C4_SEQUENCE_INTERVAL_SEC.
   * Returns the number of charges armed (0 if nothing planted or a sequence is already running).
   */
  detonateAll(): number {
    if (this.planted.length === 0 || !this.grid || this.isSequenceActive()) return 0;
    const armed = this.planted.splice(0, this.planted.length);
    for (let i = 0; i < armed.length; i++) {
      armed[i].radiusMesh.material = this.radiusArmedMat;
      this.queue.push(armed[i]);
    }
    this.sequenceTimer = C4_FUSE_SEC;
    this.sequenceLength = armed.length;
    this.sequenceFired = 0;
    return armed.length;
  }

  /**
   * Advances blinking, anchor checks, the detonation sequence and the recharge.
   * `active` = false (paused / overlay open) freezes everything.
   * At most one charge fires per call, so the caller can run its detachment pass after each blast.
   */
  update(dt: number, active = true): C4UpdateResult {
    const result: C4UpdateResult = { detonations: 0, brokenCount: 0, refunded: 0 };
    if (!active) return result;

    const safeDt = Math.max(0, Math.min(dt, 0.1));
    const upgrades = getActiveUpgrades();
    const fixed = resolveFixedCharges(this.loadout, upgrades);

    // 1. Idle charges whose anchor voxel vanished are removed and refunded.
    if (this.grid) {
      for (let i = this.planted.length - 1; i >= 0; i--) {
        const c = this.planted[i];
        if (this.grid.get(c.anchor[0], c.anchor[1], c.anchor[2]) !== VoxelMaterial.Air) continue;
        this.planted.splice(i, 1);
        this.disposeCharge(c);
        result.refunded++;
        if (fixed === null && upgrades.c4Charges) {
          this.availableCharges = Math.min(
            this.getPackSize(upgrades),
            this.availableCharges + 1
          );
        }
        this.eventBus.emit('c4:refunded', { worldPos: c.surfacePos, count: 1 });
      }
    }

    // 2. Detonation sequence. Armed charges keep firing even if their anchor is blasted away
    //    by an earlier charge (sympathetic detonation) — they were already committed.
    if (this.queue.length > 0) {
      this.sequenceTimer -= safeDt;
      if (this.sequenceTimer <= 0) {
        const charge = this.queue.shift()!;
        this.sequenceFired++;
        result.detonations = 1;
        result.brokenCount = this.fire(charge, upgrades);
        if (fixed !== null) this.spentCount++;
        this.sequenceTimer = this.queue.length > 0 ? C4_SEQUENCE_INTERVAL_SEC : 0;
        if (this.queue.length === 0) {
          this.sequenceLength = 0;
          this.sequenceFired = 0;
        }
      }
    }

    // 3. LEDs: slow blink when idle; armed charges blink faster as their turn approaches.
    for (let i = 0; i < this.planted.length; i++) {
      this.animateCharge(this.planted[i], safeDt, 2.2, false);
    }
    for (let i = 0; i < this.queue.length; i++) {
      const timeToFire = Math.max(0, this.sequenceTimer) + i * C4_SEQUENCE_INTERVAL_SEC;
      const urgency = 1 - Math.min(1, timeToFire / 0.8);
      this.animateCharge(this.queue[i], safeDt, 6 + urgency * 16, true);
    }

    // 4. Free-play recharge.
    if (fixed !== null) return result;
    if (!upgrades.c4Charges) {
      this.availableCharges = 0;
      this.rechargeTimer = 0;
      this.initializedUnlock = false;
      return result;
    }

    const maxCharges = this.getPackSize(upgrades);
    const rechargeDuration = upgrades.shapedC4 ? C4_SHAPED_RECHARGE_SEC : C4_BASE_RECHARGE_SEC;

    if (!this.initializedUnlock) {
      this.availableCharges = maxCharges;
      this.rechargeTimer = 0;
      this.initializedUnlock = true;
      return result;
    }

    const inUse = this.planted.length + this.queue.length;
    if (this.availableCharges + inUse < maxCharges) {
      this.rechargeTimer += safeDt;
      while (
        this.rechargeTimer >= rechargeDuration &&
        this.availableCharges + inUse < maxCharges
      ) {
        this.rechargeTimer -= rechargeDuration;
        this.availableCharges++;
      }
      if (this.availableCharges + inUse >= maxCharges) {
        this.rechargeTimer = 0;
      }
    } else {
      this.rechargeTimer = 0;
    }

    return result;
  }

  getState(): C4State {
    const upgrades = getActiveUpgrades();
    const fixed = resolveFixedCharges(this.loadout, upgrades);
    const plantedCount = this.planted.length + this.queue.length;
    const sequenceActive = this.isSequenceActive();

    if (fixed !== null) {
      return {
        unlocked: fixed > 0,
        mode: fixed > 0 ? 'fixed' : 'disabled',
        availableCharges: this.getAvailable(upgrades),
        maxCharges: fixed,
        plantedCount,
        spentCount: this.spentCount,
        rechargeProgress: 1,
        sequenceActive,
      };
    }

    const maxCharges = this.getPackSize(upgrades);
    if (!upgrades.c4Charges) {
      return {
        unlocked: false,
        mode: 'disabled',
        availableCharges: 0,
        maxCharges,
        plantedCount,
        spentCount: 0,
        rechargeProgress: 0,
        sequenceActive,
      };
    }

    const rechargeDuration = upgrades.shapedC4 ? C4_SHAPED_RECHARGE_SEC : C4_BASE_RECHARGE_SEC;
    const needsRecharge = this.availableCharges + plantedCount < maxCharges;
    const rechargeProgress = needsRecharge
      ? Math.min(1, Math.max(0, this.rechargeTimer / rechargeDuration))
      : 1;

    return {
      unlocked: true,
      mode: 'recharge',
      availableCharges: this.availableCharges,
      maxCharges,
      plantedCount,
      spentCount: 0,
      rechargeProgress,
      sequenceActive,
    };
  }

  dispose(): void {
    this.removeAll(this.planted);
    this.removeAll(this.queue);

    this.brickGeo.dispose();
    this.strapGeo.dispose();
    this.capGeo.dispose();
    this.ledGeo.dispose();
    this.radiusGeo.dispose();
    this.brickMat.dispose();
    this.strapMat.dispose();
    this.capMat.dispose();
    this.radiusIdleMat.dispose();
    this.radiusArmedMat.dispose();
  }

  // ── internals ───────────────────────────────────────────────────────────────

  private getPackSize(upgrades: ActiveUpgrades): number {
    return upgrades.shapedC4 ? C4_SHAPED_MAX_CHARGES : C4_BASE_MAX_CHARGES;
  }

  private getAvailable(upgrades: ActiveUpgrades): number {
    const fixed = resolveFixedCharges(this.loadout, upgrades);
    if (fixed === null) return upgrades.c4Charges ? this.availableCharges : 0;
    return Math.max(0, fixed - this.spentCount - this.planted.length - this.queue.length);
  }

  private fire(charge: PlantedCharge, upgrades: ActiveUpgrades): number {
    this.disposeCharge(charge);
    const grid = this.grid;
    const breach = getC4BreachRadius(upgrades);
    const shock = getC4ShockRadius(upgrades);
    let brokenCount = 0;

    if (grid) {
      const shockDamage =
        C4_SHOCK_DAMAGE * (upgrades.tectonicResonator ? C4_TECTONIC_SHOCK_DAMAGE_MULT : 1);
      const hits = grid.carveSphere(
        charge.worldPos[0],
        charge.worldPos[1],
        charge.worldPos[2],
        shock,
        shockDamage,
        { armorPiercing: true, coreRadiusM: breach, shellMinFactor: C4_SHOCK_EDGE_FACTOR }
      );

      // Thin out shell feedback: a blast touches thousands of voxels.
      let damagedSeen = 0;
      let damagedEmitted = 0;
      for (let j = 0; j < hits.length; j++) {
        const h = hits[j];
        if (h.broken) {
          brokenCount++;
          this.eventBus.emit('voxel:broken', {
            x: h.x,
            y: h.y,
            z: h.z,
            material: h.material,
            worldPos: h.worldPos,
            byPlayer: true,
            cause: 'c4',
          });
        } else if (h.material !== VoxelMaterial.Bedrock && h.hp < h.maxHp) {
          damagedSeen++;
          if (damagedEmitted < MAX_SHELL_FEEDBACK_EVENTS && damagedSeen % 9 === 1) {
            damagedEmitted++;
            this.eventBus.emit('voxel:damaged', {
              x: h.x,
              y: h.y,
              z: h.z,
              material: h.material,
              hp: h.hp,
              maxHp: h.maxHp,
              worldPos: h.worldPos,
            });
          }
        }
      }
    }

    this.eventBus.emit('c4:detonated', {
      worldPos: charge.worldPos,
      radius: breach,
      shockRadius: shock,
      brokenCount,
      sequenceIndex: this.sequenceFired,
      sequenceLength: this.sequenceLength,
    });

    return brokenCount;
  }

  private animateCharge(charge: PlantedCharge, dt: number, hz: number, armed: boolean): void {
    charge.age += dt;
    charge.blinkPhase += dt * hz * Math.PI * 2;
    const on = Math.sin(charge.blinkPhase) > (armed ? -0.2 : 0.4);
    charge.ledMat.color.setHex(on ? 0xff2a2a : 0x4a0b0b);
    if (armed) {
      // Breach sphere throbs with the LED while the fuse runs.
      const mat = charge.radiusMesh.material as THREE.MeshBasicMaterial;
      if (mat === this.radiusArmedMat) {
        charge.radiusMesh.visible = on || hz < 12;
      }
    }
  }

  private disposeCharge(charge: PlantedCharge): void {
    this.scene.remove(charge.mesh);
    this.scene.remove(charge.radiusMesh);
    charge.ledMat.dispose();
  }

  private removeAll(list: PlantedCharge[]): void {
    for (let i = 0; i < list.length; i++) {
      this.disposeCharge(list[i]);
    }
    list.length = 0;
  }

  private syncUnlockState(): void {
    const upgrades = getActiveUpgrades();
    if (!upgrades.c4Charges) {
      this.availableCharges = 0;
      this.rechargeTimer = 0;
      this.initializedUnlock = false;
      return;
    }
    if (!this.initializedUnlock) {
      this.availableCharges = this.getPackSize(upgrades);
      this.rechargeTimer = 0;
      this.initializedUnlock = true;
    }
  }

  private createChargeMesh(): { group: THREE.Group; ledMat: THREE.MeshBasicMaterial } {
    const group = new THREE.Group();

    const brick = new THREE.Mesh(this.brickGeo, this.brickMat);
    brick.castShadow = true;
    brick.receiveShadow = true;
    group.add(brick);

    const strap = new THREE.Mesh(this.strapGeo, this.strapMat);
    strap.position.set(0, 0, 0.002);
    group.add(strap);

    const cap = new THREE.Mesh(this.capGeo, this.capMat);
    cap.position.set(0.055, 0.025, 0.05);
    group.add(cap);

    const ledMat = new THREE.MeshBasicMaterial({ color: 0xff2a2a });
    const led = new THREE.Mesh(this.ledGeo, ledMat);
    led.position.set(-0.06, 0.032, 0.048);
    group.add(led);

    return { group, ledMat };
  }
}
