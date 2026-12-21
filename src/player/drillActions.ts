import {
  VoxelMaterial,
  gameEvents,
  getMaterialSpec,
  type ActiveUpgrades,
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
/** Minimum seconds between spark/ping feedback events when the drill or burst hits Armored Steel. */
export const ARMOR_FEEDBACK_INTERVAL_SEC = 0.11;

export interface DrillInputState {
  primaryHeld: boolean;
  burstPressed: boolean;
  autoDrill?: boolean;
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
  overdriveRatio: number;
}

export class DrillActions {
  readonly reachM: number;
  readonly burstCooldownSec: number;
  private cooldownRemaining = 0;
  private overdriveCharge = 0;
  private aimedMaterial: VoxelMaterial = VoxelMaterial.Air;
  private armorFeedbackCooldown = 0;

  constructor(
    reachM = DRILL_REACH_M,
    burstCooldownSec = BURST_COOLDOWN_SEC
  ) {
    this.reachM = reachM;
    this.burstCooldownSec = burstCooldownSec;
  }

  getAimedMaterial(): VoxelMaterial {
    return this.aimedMaterial;
  }

  resetCooldown(): void {
    this.cooldownRemaining = 0;
    this.overdriveCharge = 0;
    this.armorFeedbackCooldown = 0;
  }

  update(
    dt: number,
    grid: VoxelGrid | null,
    eyePos: [number, number, number],
    lookDir: [number, number, number],
    input: DrillInputState,
    upgrades?: ActiveUpgrades
  ): DrillFrameState {
    const safeDt = Math.max(0, Math.min(dt, 0.05));
    const effectiveBurstCooldown = upgrades?.seismicCharge
      ? this.burstCooldownSec * 0.68
      : this.burstCooldownSec;
    if (this.cooldownRemaining > 0) {
      this.cooldownRemaining = Math.max(0, this.cooldownRemaining - safeDt);
    }
    if (this.armorFeedbackCooldown > 0) {
      this.armorFeedbackCooldown = Math.max(0, this.armorFeedbackCooldown - safeDt);
    }

    const burstReady = this.cooldownRemaining <= 0.0001;
    const burstCooldownRatio =
      effectiveBurstCooldown > 0
        ? Math.min(1, Math.max(0, 1 - this.cooldownRemaining / effectiveBurstCooldown))
        : 1;

    if (!grid) {
      this.aimedMaterial = VoxelMaterial.Air;
      this.overdriveCharge = Math.max(0, this.overdriveCharge - safeDt * 1.2);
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
        overdriveRatio: this.overdriveCharge,
      };
    }

    const targetHit = raycastVoxels(grid, eyePos, lookDir, this.reachM);
    this.aimedMaterial = targetHit ? targetHit.material : VoxelMaterial.Air;
    const targetSpec = targetHit ? getMaterialSpec(targetHit.material) : null;
    const autoEngaged = Boolean(input.autoDrill && targetHit && targetSpec?.destructible);
    const continuousActive = input.primaryHeld || autoEngaged;
    let brokenThisFrame = 0;
    let justBursted = false;
    let isHitting = false;
    let hitMaterial = VoxelMaterial.Air;

    // Heavy wide-bore burst (RMB / E)
    if (input.burstPressed && burstReady && targetHit) {
      justBursted = true;
      isHitting = true;
      hitMaterial = targetHit.material;
      this.cooldownRemaining = effectiveBurstCooldown;

      let burstRadius = upgrades?.seismicCharge
        ? BURST_BORE_RADIUS_M * 1.45
        : BURST_BORE_RADIUS_M;
      let burstDamage = upgrades?.seismicCharge
        ? BURST_DAMAGE * 1.38
        : BURST_DAMAGE;
      if (upgrades?.tectonicResonator) {
        burstRadius *= 1.25;
        burstDamage *= 1.4;
      }

      const hits = grid.carveSphere(
        targetHit.worldPos[0],
        targetHit.worldPos[1],
        targetHit.worldPos[2],
        burstRadius,
        burstDamage
      );

      let steelFeedback = 0;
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
            cause: 'burst',
          });
        } else if (h.material === VoxelMaterial.ArmoredSteel) {
          // Burst-proof: a few sparks/pings only (no damage was dealt).
          if (steelFeedback < 3) {
            steelFeedback++;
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
    } else if (continuousActive && targetHit) {
      // Continuous hammer drill (LMB hold or mobile auto-drill on destructible target)
      isHitting = true;
      hitMaterial = targetHit.material;
      const spec = targetSpec!;

      if (targetHit.material === VoxelMaterial.ArmoredSteel) {
        // Armored Steel is drill-proof (C4 only): no damage, rate-limited spark + ping feedback.
        if (safeDt > 0 && this.armorFeedbackCooldown <= 0) {
          this.armorFeedbackCooldown = ARMOR_FEEDBACK_INTERVAL_SEC;
          gameEvents.emit('voxel:damaged', {
            x: targetHit.x,
            y: targetHit.y,
            z: targetHit.z,
            material: targetHit.material,
            hp: grid.getHp(targetHit.x, targetHit.y, targetHit.z),
            maxHp: targetSpec?.hp ?? 255,
            worldPos: targetHit.worldPos,
          });
        }
      } else if (spec.destructible && safeDt > 0) {
        let upgradeMult = 1.0;
        const speedMult = spec.drillSpeedMultiplier;

        if (
          upgrades?.carbideBit &&
          (targetHit.material === VoxelMaterial.Concrete ||
            targetHit.material === VoxelMaterial.Rebar)
        ) {
          upgradeMult *= 1.45;
        }

        if (upgrades?.overdriveHammer) {
          this.overdriveCharge = Math.min(1, this.overdriveCharge + safeDt / 1.5);
          upgradeMult *= 1 + this.overdriveCharge * 0.6;
        } else {
          this.overdriveCharge = 0;
        }

        const dmg = safeDt * BASE_DRILL_DPS * speedMult * upgradeMult;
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
              cause: 'drill',
            });
          } else if (
            !emittedDamaged &&
            h.material !== VoxelMaterial.ArmoredSteel &&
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

    if (!isHitting) {
      this.overdriveCharge = Math.max(0, this.overdriveCharge - safeDt * 1.2);
    }

    const updatedRatio =
      effectiveBurstCooldown > 0
        ? Math.min(1, Math.max(0, 1 - this.cooldownRemaining / effectiveBurstCooldown))
        : 1;

    return {
      targetHit,
      isDrilling: continuousActive || justBursted,
      isHitting,
      hitMaterial,
      cooldownRemaining: this.cooldownRemaining,
      burstCooldownRatio: updatedRatio,
      burstReady: this.cooldownRemaining <= 0.0001,
      justBursted,
      brokenThisFrame,
      overdriveRatio: this.overdriveCharge,
    };
  }
}
