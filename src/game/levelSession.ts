import {
  VoxelMaterial,
  gameEvents,
  recordSeedResult,
  type DetachmentEvent,
  type GoalProgress,
  type LevelConfig,
  type LevelMetrics,
  type VoxelBreakCause,
} from '../core';
import type { GeneratedLevel } from '../procgen';
import type { VoxelGrid } from '../voxel';
import type { HudProgressData, VictoryStats } from '../ui';
import { getMission } from '../campaign/missions';
import { resolveMissionGoals } from '../campaign/objectives';
import { applyMissionClear } from '../campaign/campaignStore';

const CHAIN_REACTION_WINDOW_SEC = 3.0;
/**
 * Smallest detachment that counts as a "drop" for Chain Reaction (same threshold as the HUD
 * cascade combo and the solvability simulator's SIM_MIN_DROP_VOXELS): C4 and drill cuts shed
 * dozens of 1–5 voxel crumbs that must not count as separate collapses.
 */
export const CHAIN_MIN_DROP_VOXELS = 20;

export class LevelSession {
  readonly config: LevelConfig;
  readonly metrics: LevelMetrics;
  readonly playerSpawn: [number, number, number];

  elapsedSeconds = 0;
  /** Voxels removed by Drill / Burst — the "Surgical drill" budget. */
  drilledCount = 0;
  /** Voxels removed by C4. Count toward collapse %, never toward the drill budget. */
  blastedCount = 0;
  /** C4 charges detonated this level (for `charge_limit` goals). */
  chargesUsed = 0;
  /** Bursts fired this level (for `no_burst` goals). */
  burstsUsed = 0;
  collapsedVoxels = 0;
  detachedVoxels = 0;
  largestDrop = 0;
  coresDropped = 0;
  maxChainCount = 0;
  cleared = false;
  sandboxContinue = false;

  /** Live grid (mutated by the engine), used to measure `preserve` regions. */
  private readonly grid: VoxelGrid;
  /** `preserve` goals: structural voxel indices inside the region at level start. */
  private readonly preserveIndices = new Map<string, Int32Array>();
  /** `preserve` goals: % of those voxels still in the grid (0–100). */
  private readonly preservedPct = new Map<string, number>();
  private readonly detachmentTimestamps: number[] = [];
  private readonly completedGoalIds = new Set<string>();
  private goalProgress: GoalProgress[];
  private lastVictoryStats: VictoryStats | null = null;

  constructor(level: GeneratedLevel) {
    this.config = level.config;
    this.metrics = level.metrics;
    this.playerSpawn = level.playerSpawn;
    this.grid = level.grid;

    // Campaign missions use their authored objectives; free play keeps the seed-derived goals.
    const mission = getMission(this.config.missionId);
    if (mission) {
      this.config.goals = resolveMissionGoals(mission, this.metrics, this.config.regions);
    }
    for (const goal of this.config.goals) {
      if (goal.type === 'preserve' && goal.regionId && !this.preserveIndices.has(goal.regionId)) {
        this.preserveIndices.set(goal.regionId, this.collectRegionVoxels(goal.regionId));
        this.preservedPct.set(goal.regionId, 100);
      }
    }

    this.goalProgress = this.config.goals.map((goal) => ({
      goal,
      current: 0,
      completed: false,
    }));
  }

  get totalStructuralVoxels(): number {
    return Math.max(1, this.metrics.structuralVoxels);
  }

  get totalCoreVoxels(): number {
    return this.metrics.coreVoxels;
  }

  get collapsedRatio(): number {
    // Count both settled/dropped debris mass and directly carved structural voxels
    const effective = Math.min(
      this.totalStructuralVoxels,
      this.collapsedVoxels + this.drilledCount + this.blastedCount
    );
    return effective / this.totalStructuralVoxels;
  }

  get drillBudget(): number {
    const surgical = this.config.goals.find((g) => g.type === 'surgical_drill');
    return surgical ? surgical.target : Math.max(120, Math.round(this.totalStructuralVoxels * 0.12));
  }

  get starsEarned(): number {
    let stars = 0;
    for (const gp of this.goalProgress) {
      if (gp.completed) stars++;
    }
    return stars;
  }

  /** % (0–100) of a preserve region's original structural voxels still in the grid. */
  getPreservedPercent(regionId: string): number {
    return this.preservedPct.get(regionId) ?? 0;
  }

  private collectRegionVoxels(regionId: string): Int32Array {
    const region = this.config.regions?.find((r) => r.id === regionId);
    const g = this.grid;
    if (!region || !g) return new Int32Array(0);
    const out: number[] = [];
    for (let y = Math.max(0, region.min[1]); y <= Math.min(g.height - 1, region.max[1]); y++) {
      for (let z = Math.max(0, region.min[2]); z <= Math.min(g.depth - 1, region.max[2]); z++) {
        for (let x = Math.max(0, region.min[0]); x <= Math.min(g.width - 1, region.max[0]); x++) {
          const idx = g.index(x, y, z);
          const m = g.materials[idx];
          if (m !== VoxelMaterial.Air && m !== VoxelMaterial.Bedrock) out.push(idx);
        }
      }
    }
    return Int32Array.from(out);
  }

  /** Re-measures every preserve region (cheap: one pass over its original voxels). */
  private refreshPreserved(): void {
    if (this.preserveIndices.size === 0) return;
    const mats = this.grid?.materials;
    for (const [regionId, indices] of this.preserveIndices) {
      if (indices.length === 0 || !mats) {
        this.preservedPct.set(regionId, 0);
        continue;
      }
      let standing = 0;
      for (let i = 0; i < indices.length; i++) {
        const m = mats[indices[i]];
        if (m !== VoxelMaterial.Air && m !== VoxelMaterial.Bedrock) standing++;
      }
      this.preservedPct.set(regionId, (100 * standing) / indices.length);
    }
  }

  getGoalProgress(): GoalProgress[] {
    return this.goalProgress;
  }

  getHudProgress(): HudProgressData {
    return {
      goals: this.goalProgress,
      collapsedRatio: this.collapsedRatio,
      drilledCount: this.drilledCount,
      drillBudget: this.drillBudget,
      elapsedSeconds: this.elapsedSeconds,
    };
  }

  getVictoryStats(): VictoryStats | null {
    return this.lastVictoryStats;
  }

  /** Routes a `voxel:broken` event by cause. */
  onVoxelBroken(cause: VoxelBreakCause, material?: VoxelMaterial): void {
    if (cause === 'collapse') {
      this.onVoxelBrokenByCollapse(material);
    } else if (cause === 'c4') {
      this.onVoxelBlasted(material);
    } else {
      this.onVoxelBrokenByPlayer(material);
    }
  }

  /** Drill / Burst removal (counts toward the surgical budget). */
  onVoxelBrokenByPlayer(material?: VoxelMaterial): void {
    if (material === VoxelMaterial.Air || material === VoxelMaterial.Bedrock) return;
    this.drilledCount++;
    if (material === VoxelMaterial.Keystone) {
      this.coresDropped++;
    }
    this.evaluateGoals();
  }

  /** C4 removal (counts toward collapse %, not toward the surgical budget). */
  onVoxelBlasted(material?: VoxelMaterial): void {
    if (material === VoxelMaterial.Air || material === VoxelMaterial.Bedrock) return;
    this.blastedCount++;
    if (material === VoxelMaterial.Keystone) {
      this.coresDropped++;
    }
    this.evaluateGoals();
  }

  onChargeDetonated(): void {
    this.chargesUsed++;
    this.evaluateGoals();
  }

  onBurstUsed(): void {
    this.burstsUsed++;
    this.evaluateGoals();
  }

  onVoxelBrokenByCollapse(material?: VoxelMaterial): void {
    if (material === VoxelMaterial.Air || material === VoxelMaterial.Bedrock) return;
    this.collapsedVoxels++;
    if (material === VoxelMaterial.Keystone) {
      this.coresDropped++;
    }
    this.evaluateGoals();
  }

  reconcileWithGrid(
    grid: VoxelGrid,
    uncountedActiveVoxels: number,
    uncountedActiveCores: number
  ): void {
    if (this.cleared) return;

    const mats = grid.materials;
    let remainingStructural = 0;
    let remainingCores = 0;
    for (let i = 0; i < mats.length; i++) {
      const m = mats[i] as VoxelMaterial;
      if (m !== VoxelMaterial.Air && m !== VoxelMaterial.Bedrock) {
        remainingStructural++;
        if (m === VoxelMaterial.Keystone) {
          remainingCores++;
        }
      }
    }

    const totalAccountedMissing = Math.max(
      0,
      this.metrics.structuralVoxels - remainingStructural - uncountedActiveVoxels
    );
    const expectedCollapsed = Math.max(
      0,
      totalAccountedMissing - this.drilledCount - this.blastedCount
    );
    const expectedCoresDropped = Math.max(
      0,
      this.metrics.coreVoxels - remainingCores - uncountedActiveCores
    );

    let changed = false;
    if (expectedCollapsed > this.collapsedVoxels) {
      this.collapsedVoxels = expectedCollapsed;
      changed = true;
    }
    if (expectedCoresDropped > this.coresDropped) {
      this.coresDropped = expectedCoresDropped;
      changed = true;
    }
    if (changed) {
      this.evaluateGoals();
    }
  }

  onDetachment(event: DetachmentEvent): void {
    this.detachedVoxels += event.voxelCount;
    if (event.voxelCount > this.largestDrop) {
      this.largestDrop = event.voxelCount;
    }

    if (event.voxelCount < CHAIN_MIN_DROP_VOXELS) {
      this.evaluateGoals();
      return;
    }
    const now = this.elapsedSeconds;
    this.detachmentTimestamps.push(now);
    while (
      this.detachmentTimestamps.length > 0 &&
      now - this.detachmentTimestamps[0] > CHAIN_REACTION_WINDOW_SEC
    ) {
      this.detachmentTimestamps.shift();
    }
    if (this.detachmentTimestamps.length > this.maxChainCount) {
      this.maxChainCount = this.detachmentTimestamps.length;
    }

    this.evaluateGoals();
  }

  onCollapseProgress(newlyCollapsedVoxels: number, newlyDroppedCores: number): void {
    if (newlyCollapsedVoxels <= 0 && newlyDroppedCores <= 0) return;
    this.collapsedVoxels += newlyCollapsedVoxels;
    this.coresDropped += newlyDroppedCores;
    this.evaluateGoals();
  }

  tick(dt: number, active: boolean): void {
    if (!active) return;
    if (!this.cleared) {
      this.elapsedSeconds += dt;
      // Falling debris can crush the preserved structure at any time: measure every frame.
      this.refreshPreserved();
    }
    this.evaluateGoals();
  }

  private evaluateGoals(): void {
    const pct = Math.min(100, Math.round(this.collapsedRatio * 100));
    const coresRemaining = Math.max(0, this.totalCoreVoxels - this.coresDropped);

    // Evaluate primary goal first so bonus goals know if primary is satisfied
    const primaryGoal = this.config.goals.find((g) => g.star === 1);
    let primaryCompleted = false;

    if (primaryGoal) {
      if (primaryGoal.type === 'collapse_percent') {
        primaryCompleted = pct >= primaryGoal.target;
      } else if (primaryGoal.type === 'drop_cores') {
        // Complete when ≥85% of the core voxels have dropped/broken
        primaryCompleted =
          this.totalCoreVoxels > 0 &&
          this.coresDropped >= Math.max(1, Math.ceil(this.totalCoreVoxels * 0.85));
      }
    }
    if (primaryCompleted && !this.cleared) {
      // Stars are decided now: measure preserve regions at this exact moment.
      this.refreshPreserved();
    }

    this.goalProgress = this.config.goals.map((goal) => {
      let current = 0;
      let completed = false;

      switch (goal.type) {
        case 'collapse_percent':
          current = pct;
          completed = pct >= goal.target;
          break;
        case 'drop_cores':
          current = Math.min(goal.target, this.coresDropped);
          completed = primaryCompleted;
          break;
        case 'surgical_drill':
          current = this.drilledCount;
          completed = primaryCompleted && this.drilledCount <= goal.target;
          break;
        case 'mega_drop':
          current = this.largestDrop;
          completed = this.largestDrop >= goal.target;
          break;
        case 'speed_shift':
          current = Math.floor(this.elapsedSeconds);
          completed = primaryCompleted && this.elapsedSeconds <= goal.target;
          break;
        case 'chain_reaction':
          current = this.maxChainCount;
          completed = this.maxChainCount >= goal.target;
          break;
        case 'charge_limit':
          current = this.chargesUsed;
          completed = primaryCompleted && this.chargesUsed <= goal.target;
          break;
        case 'no_burst':
          current = this.burstsUsed;
          completed = primaryCompleted && this.burstsUsed === 0;
          break;
        case 'preserve': {
          const standing = goal.regionId ? this.getPreservedPercent(goal.regionId) : 0;
          // Floor so the HUD never shows "85/85%" for a 84.6% that does not count.
          current = Math.floor(standing);
          completed = primaryCompleted && standing >= goal.target;
          break;
        }
      }

      if (completed) {
        this.completedGoalIds.add(goal.id);
      }

      return { goal, current, completed };
    });

    gameEvents.emit('goal:updated', {
      goals: this.goalProgress,
      collapsedRatio: this.collapsedRatio,
      drilledCount: this.drilledCount,
      largestDrop: this.largestDrop,
      coresRemaining,
      elapsedSeconds: this.elapsedSeconds,
    });

    if (primaryCompleted && !this.cleared) {
      this.cleared = true;
      const stars = Math.max(1, this.starsEarned);
      const missionId = getMission(this.config.missionId)?.id;
      let isNewBest: boolean;
      let campaign: VictoryStats['campaign'];
      if (missionId) {
        // Campaign: mission record + reward + unlocks. Free-play seed records are untouched.
        campaign = applyMissionClear(
          missionId,
          {
            stars,
            time: this.elapsedSeconds,
            drilled: this.drilledCount,
            charges: this.chargesUsed,
            largestDrop: this.largestDrop,
          },
          this.goalProgress
        );
        isNewBest = campaign.isNewBest;
      } else {
        // Free play: seed records only, never campaign progress.
        isNewBest = recordSeedResult(this.config.seedCode, {
          stars,
          time: this.elapsedSeconds,
          drilled: this.drilledCount,
          largestDrop: this.largestDrop,
        }).isNewBest;
      }

      this.lastVictoryStats = {
        seedCode: this.config.seedCode,
        missionId,
        stars,
        elapsedSeconds: this.elapsedSeconds,
        drilledCount: this.drilledCount,
        largestDrop: this.largestDrop,
        collapsedRatio: this.collapsedRatio,
        chargesUsed: this.chargesUsed,
        isNewBest,
        goals: this.goalProgress.map((g) => ({ goal: { ...g.goal }, current: g.current, completed: g.completed })),
        campaign,
      };

      gameEvents.emit('level:cleared', {
        seedCode: this.config.seedCode,
        missionId,
        stars,
        elapsedSeconds: this.elapsedSeconds,
        drilledCount: this.drilledCount,
        largestDrop: this.largestDrop,
        isNewBest,
      });
    }
  }
}
