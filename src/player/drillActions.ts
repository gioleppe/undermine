import {
  VoxelMaterial,
  gameEvents,
  getMaterialSpec,
} from '../core';
import {
  raycastVoxels,
  type VoxelGrid,
  type VoxelRayHit,
} from '../voxel';

export const DRILL_REACH_M = 3.8;
export const BASE_DRILL_DPS = 165;
export const CONTINUOUS_BORE_RADIUS_M = 0.28;
export const BURST_BORE_RADIUS_M = 0.62;
export const BURST_DAMAGE = 260;
export const BURST_COOLDOWN_SEC = 2.2;

export interface DrillInputState {
  primaryHeld: boolean;
  burstPressed: boolean;
}

export interface DrillFrameState {
  targetHit: VoxelRayHit | null;
  isDrilling: boolean;
  isHitting: boolean;
  hitMaterial: VoxelMaterial;
  cooldownRemaining: number;
  burstCooldownRatio: number;
  burstReady: boolean;
  justBursted: boolean;
  brokenThisFrame: number;
}

export class DrillActions {
  readonly reachM: number;
  readonly burstCooldownSec: number;
  private cooldownRemaining = 0;

  constructor(
    reachM = DRILL_REACH_M,
    burstCooldownSec = BURST_COOLDOWN_SEC
  ) {
    this.reachM = reachM;
    this.burstCooldownSec = burstCooldownSec;
  }

  resetCooldown(): void {
    this.cooldownRemaining = 0;
  }

  update(
    dt: number,
    grid: VoxelGrid | null,
    eyePos: [number, number, number],
    lookDir: [number, number, number],
    input: DrillInputState
  ): DrillFrameState {
    const safeDt = Math.max(0, Math.min(dt, 0.05));
    if (this.cooldownRemaining > 0) {
      this.cooldownRemaining = Math.max(0, this.cooldownRemaining - safeDt);
    }

    const burstReady = this.cooldownRemaining <= 0.0001;
    const burstCooldownRatio =
      this.burstCooldownSec > 0
        ? Math.min(1, Math.max(0, 1 - this.cooldownRemaining / this.burstCooldownSec))
        : 1;

    if (!grid) {
      return {
        targetHit: null,
        isDrilling: input.primaryHeld,
        isHitting: false,
        hitMaterial: VoxelMaterial.Air,
        cooldownRemaining: this.cooldownRemaining,
        burstCooldownRatio,
        burstReady,
        justBursted: false,
        brokenThisFrame: 0,
      };
    }

    const targetHit = raycastVoxels(grid, eyePos, lookDir, this.reachM);
    let brokenThisFrame = 0;
    let justBursted = false;
    let isHitting = false;
    let hitMaterial = VoxelMaterial.Air;

    // Heavy wide-bore burst (RMB / E)
    if (input.burstPressed && burstReady && targetHit) {
      justBursted = true;
      isHitting = true;
      hitMaterial = targetHit.material;
      this.cooldownRemaining = this.burstCooldownSec;

      const hits = grid.carveSphere(
        targetHit.worldPos[0],
        targetHit.worldPos[1],
        targetHit.worldPos[2],
        BURST_BORE_RADIUS_M,
        BURST_DAMAGE
      );

      for (let i = 0; i < hits.length; i++) {
        const h = hits[i];
        if (h.broken) {
          brokenThisFrame++;
          gameEvents.emit('voxel:broken', {
            x: h.x,
            y: h.y,
            z: h.z,
            material: h.material,
            worldPos: h.worldPos,
            byPlayer: true,
          });
        } else if (h.material !== VoxelMaterial.Bedrock) {
          gameEvents.emit('voxel:damaged', {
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

      gameEvents.emit('drill:burst', {
        worldPos: targetHit.worldPos,
        direction: [lookDir[0], lookDir[1], lookDir[2]],
        brokenCount: brokenThisFrame,
      });
    } else if (input.primaryHeld && targetHit) {
      // Continuous hammer drill (LMB hold)
      isHitting = true;
      hitMaterial = targetHit.material;
      const spec = getMaterialSpec(targetHit.material);

      if (spec.destructible && safeDt > 0) {
        const dmg = safeDt * BASE_DRILL_DPS * spec.drillSpeedMultiplier;
        const hits = grid.carveSphere(
          targetHit.worldPos[0],
          targetHit.worldPos[1],
          targetHit.worldPos[2],
          CONTINUOUS_BORE_RADIUS_M,
          dmg
        );

        let emittedDamaged = false;
        for (let i = 0; i < hits.length; i++) {
          const h = hits[i];
          if (h.broken) {
            brokenThisFrame++;
            gameEvents.emit('voxel:broken', {
              x: h.x,
              y: h.y,
              z: h.z,
              material: h.material,
              worldPos: h.worldPos,
              byPlayer: true,
            });
          } else if (
            !emittedDamaged &&
            h.material !== VoxelMaterial.Bedrock &&
            h.x === targetHit.x &&
            h.y === targetHit.y &&
            h.z === targetHit.z
          ) {
            emittedDamaged = true;
            gameEvents.emit('voxel:damaged', {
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

    const updatedRatio =
      this.burstCooldownSec > 0
        ? Math.min(1, Math.max(0, 1 - this.cooldownRemaining / this.burstCooldownSec))
        : 1;

    return {
      targetHit,
      isDrilling: input.primaryHeld || justBursted,
      isHitting,
      hitMaterial,
      cooldownRemaining: this.cooldownRemaining,
      burstCooldownRatio: updatedRatio,
      burstReady: this.cooldownRemaining <= 0.0001,
      justBursted,
      brokenThisFrame,
    };
  }
}
