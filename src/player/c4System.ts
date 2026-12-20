import * as THREE from 'three';
import {
  EventBus,
  VoxelMaterial,
  gameEvents,
  getActiveUpgrades,
  getMaterialSpec,
} from '../core';
import { raycastVoxels, type VoxelGrid } from '../voxel';

export const C4_MAX_PLANT_DISTANCE_M = 7.5;
export const C4_BASE_RADIUS_M = 1.65;
export const C4_SHAPED_RADIUS_MULT = 1.4;
export const C4_TECTONIC_RADIUS_BONUS_M = 0.35;
export const C4_BLAST_DAMAGE = 520;
export const C4_BASE_MAX_CHARGES = 3;
export const C4_SHAPED_MAX_CHARGES = 4;
export const C4_BASE_RECHARGE_SEC = 10;
export const C4_SHAPED_RECHARGE_SEC = 7;

export interface C4State {
  unlocked: boolean;
  availableCharges: number;
  maxCharges: number;
  plantedCount: number;
  rechargeProgress: number;
}

interface PlantedCharge {
  mesh: THREE.Group;
  ledMat: THREE.MeshBasicMaterial;
  worldPos: [number, number, number];
  age: number;
  phaseOffset: number;
}

export class C4System {
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.Camera;
  private readonly eventBus: EventBus;
  private grid: VoxelGrid | null;

  private readonly planted: PlantedCharge[] = [];
  private availableCharges = 0;
  private rechargeTimer = 0;
  private initializedUnlock = false;

  private readonly tmpOrigin = new THREE.Vector3();
  private readonly tmpDir = new THREE.Vector3();
  private readonly tmpNormal = new THREE.Vector3();
  private readonly tmpUp = new THREE.Vector3(0, 0, 1);

  private readonly brickGeo: THREE.BoxGeometry;
  private readonly strapGeo: THREE.BoxGeometry;
  private readonly capGeo: THREE.BoxGeometry;
  private readonly ledGeo: THREE.SphereGeometry;
  private readonly brickMat: THREE.MeshStandardMaterial;
  private readonly strapMat: THREE.MeshStandardMaterial;
  private readonly capMat: THREE.MeshStandardMaterial;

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

    this.syncUnlockState();
  }

  setGrid(grid: VoxelGrid | null): void {
    this.grid = grid;
  }

  clearCharges(): void {
    for (let i = 0; i < this.planted.length; i++) {
      const charge = this.planted[i];
      this.scene.remove(charge.mesh);
      charge.ledMat.dispose();
    }
    this.planted.length = 0;
    this.rechargeTimer = 0;

    const upgrades = getActiveUpgrades();
    if (upgrades.c4Charges) {
      const maxCharges = upgrades.shapedC4 ? C4_SHAPED_MAX_CHARGES : C4_BASE_MAX_CHARGES;
      this.availableCharges = maxCharges;
      this.initializedUnlock = true;
    } else {
      this.availableCharges = 0;
      this.initializedUnlock = false;
    }
  }

  plant(): boolean {
    const upgrades = getActiveUpgrades();
    if (!upgrades.c4Charges || !this.grid) return false;

    this.syncUnlockState();
    if (this.availableCharges <= 0) return false;

    this.camera.getWorldPosition(this.tmpOrigin);
    this.camera.getWorldDirection(this.tmpDir);

    const hit = raycastVoxels(
      this.grid,
      [this.tmpOrigin.x, this.tmpOrigin.y, this.tmpOrigin.z],
      [this.tmpDir.x, this.tmpDir.y, this.tmpDir.z],
      C4_MAX_PLANT_DISTANCE_M
    );

    if (!hit) return false;

    const spec = getMaterialSpec(hit.material);
    if (hit.material === VoxelMaterial.Bedrock || !spec.destructible) {
      return false;
    }

    const maxCharges = upgrades.shapedC4 ? C4_SHAPED_MAX_CHARGES : C4_BASE_MAX_CHARGES;
    const nx = hit.normal[0];
    const ny = hit.normal[1];
    const nz = hit.normal[2];
    const offset = 0.045;
    const worldPos: [number, number, number] = [
      hit.worldPos[0] + nx * offset,
      hit.worldPos[1] + ny * offset,
      hit.worldPos[2] + nz * offset,
    ];

    const { group, ledMat } = this.createChargeMesh();
    group.position.set(worldPos[0], worldPos[1], worldPos[2]);

    this.tmpNormal.set(nx, ny, nz);
    if (this.tmpNormal.lengthSq() > 0.001) {
      this.tmpNormal.normalize();
      group.quaternion.setFromUnitVectors(this.tmpUp, this.tmpNormal);
    }

    this.scene.add(group);
    this.planted.push({
      mesh: group,
      ledMat,
      worldPos: [hit.worldPos[0], hit.worldPos[1], hit.worldPos[2]],
      age: 0,
      phaseOffset: Math.random() * Math.PI * 2,
    });

    this.availableCharges = Math.max(0, this.availableCharges - 1);

    this.eventBus.emit('c4:planted', {
      worldPos: [hit.worldPos[0], hit.worldPos[1], hit.worldPos[2]],
      plantedCount: this.planted.length,
      maxCharges,
    });

    return true;
  }

  detonateAll(): number {
    if (this.planted.length === 0 || !this.grid) return 0;

    const upgrades = getActiveUpgrades();
    let radius = C4_BASE_RADIUS_M;
    if (upgrades.shapedC4) radius *= C4_SHAPED_RADIUS_MULT;
    if (upgrades.tectonicResonator) radius += C4_TECTONIC_RADIUS_BONUS_M;

    const toDetonate = this.planted.splice(0, this.planted.length);
    let totalBroken = 0;

    for (let i = 0; i < toDetonate.length; i++) {
      const charge = toDetonate[i];
      this.scene.remove(charge.mesh);
      charge.ledMat.dispose();

      const hits = this.grid.carveSphere(
        charge.worldPos[0],
        charge.worldPos[1],
        charge.worldPos[2],
        radius,
        C4_BLAST_DAMAGE
      );

      let brokenCount = 0;
      for (let j = 0; j < hits.length; j++) {
        const h = hits[j];
        if (h.broken) {
          brokenCount++;
          totalBroken++;
          this.eventBus.emit('voxel:broken', {
            x: h.x,
            y: h.y,
            z: h.z,
            material: h.material,
            worldPos: h.worldPos,
            byPlayer: true,
          });
        } else if (h.material !== VoxelMaterial.Bedrock) {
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

      this.eventBus.emit('c4:detonated', {
        worldPos: charge.worldPos,
        radius,
        brokenCount,
      });
    }

    return totalBroken;
  }

  update(dt: number): void {
    const safeDt = Math.max(0, Math.min(dt, 0.1));
    const upgrades = getActiveUpgrades();

    // Animate blinking LEDs on planted charges
    for (let i = 0; i < this.planted.length; i++) {
      const charge = this.planted[i];
      charge.age += safeDt;
      const pulse = Math.sin(charge.age * 16 + charge.phaseOffset);
      if (pulse > 0.25) {
        charge.ledMat.color.setHex(0xff2a2a);
      } else {
        charge.ledMat.color.setHex(0x4a0b0b);
      }
    }

    if (!upgrades.c4Charges) {
      this.availableCharges = 0;
      this.rechargeTimer = 0;
      this.initializedUnlock = false;
      return;
    }

    const maxCharges = upgrades.shapedC4 ? C4_SHAPED_MAX_CHARGES : C4_BASE_MAX_CHARGES;
    const rechargeDuration = upgrades.shapedC4
      ? C4_SHAPED_RECHARGE_SEC
      : C4_BASE_RECHARGE_SEC;

    if (!this.initializedUnlock) {
      this.availableCharges = maxCharges;
      this.rechargeTimer = 0;
      this.initializedUnlock = true;
      return;
    }

    if (this.availableCharges + this.planted.length < maxCharges) {
      this.rechargeTimer += safeDt;
      while (
        this.rechargeTimer >= rechargeDuration &&
        this.availableCharges + this.planted.length < maxCharges
      ) {
        this.rechargeTimer -= rechargeDuration;
        this.availableCharges++;
      }
      if (this.availableCharges + this.planted.length >= maxCharges) {
        this.rechargeTimer = 0;
      }
    } else {
      this.rechargeTimer = 0;
    }
  }

  getState(): C4State {
    const upgrades = getActiveUpgrades();
    const maxCharges = upgrades.shapedC4 ? C4_SHAPED_MAX_CHARGES : C4_BASE_MAX_CHARGES;
    const rechargeDuration = upgrades.shapedC4
      ? C4_SHAPED_RECHARGE_SEC
      : C4_BASE_RECHARGE_SEC;

    if (!upgrades.c4Charges) {
      return {
        unlocked: false,
        availableCharges: 0,
        maxCharges,
        plantedCount: this.planted.length,
        rechargeProgress: 0,
      };
    }

    const needsRecharge = this.availableCharges + this.planted.length < maxCharges;
    const rechargeProgress = needsRecharge
      ? Math.min(1, Math.max(0, this.rechargeTimer / rechargeDuration))
      : 1;

    return {
      unlocked: true,
      availableCharges: this.availableCharges,
      maxCharges,
      plantedCount: this.planted.length,
      rechargeProgress,
    };
  }

  dispose(): void {
    for (let i = 0; i < this.planted.length; i++) {
      const charge = this.planted[i];
      this.scene.remove(charge.mesh);
      charge.ledMat.dispose();
    }
    this.planted.length = 0;

    this.brickGeo.dispose();
    this.strapGeo.dispose();
    this.capGeo.dispose();
    this.ledGeo.dispose();
    this.brickMat.dispose();
    this.strapMat.dispose();
    this.capMat.dispose();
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
      this.availableCharges = upgrades.shapedC4
        ? C4_SHAPED_MAX_CHARGES
        : C4_BASE_MAX_CHARGES;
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
