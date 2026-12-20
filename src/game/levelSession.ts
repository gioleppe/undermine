import {
  VoxelMaterial,
  gameEvents,
  recordSeedResult,
  type DetachmentEvent,
  type GoalProgress,
  type LevelConfig,
  type LevelMetrics,
} from '../core';
import type { GeneratedLevel } from '../procgen';
import type { VoxelGrid } from '../voxel';
import type { HudProgressData, VictoryStats } from '../ui';

const CHAIN_REACTION_WINDOW_SEC = 3.0;

export class LevelSession {
  readonly config: LevelConfig;
  readonly metrics: LevelMetrics;
  readonly playerSpawn: [number, number, number];

  elapsedSeconds = 0;
  drilledCount = 0;
  collapsedVoxels = 0;
  detachedVoxels = 0;
  largestDrop = 0;
  coresDropped = 0;
  maxChainCount = 0;
  cleared = false;
  sandboxContinue = false;

  private readonly detachmentTimestamps: number[] = [];
  private readonly completedGoalIds = new Set<string>();
  private goalProgress: GoalProgress[];
  private lastVictoryStats: VictoryStats | null = null;

  constructor(level: GeneratedLevel) {
    this.config = level.config;
    this.metrics = level.metrics;
    this.playerSpawn = level.playerSpawn;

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
      this.collapsedVoxels + this.drilledCount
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

  onVoxelBrokenByPlayer(material?: VoxelMaterial): void {
    this.drilledCount++;
    if (material === VoxelMaterial.Keystone) {
      this.coresDropped++;
    }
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
    const expectedCollapsed = Math.max(0, totalAccountedMissing - this.drilledCount);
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
        // Complete when all core voxels have dropped (or >=95% of core voxels dropped/broken)
        primaryCompleted =
          this.totalCoreVoxels > 0 &&
          this.coresDropped >= Math.max(1, Math.ceil(this.totalCoreVoxels * 0.85));
      }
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
      const { isNewBest } = recordSeedResult(this.config.seedCode, {
        stars,
        time: this.elapsedSeconds,
        drilled: this.drilledCount,
        largestDrop: this.largestDrop,
      });

      this.lastVictoryStats = {
        seedCode: this.config.seedCode,
        stars,
        elapsedSeconds: this.elapsedSeconds,
        drilledCount: this.drilledCount,
        largestDrop: this.largestDrop,
        collapsedRatio: this.collapsedRatio,
        isNewBest,
      };

      gameEvents.emit('level:cleared', {
        seedCode: this.config.seedCode,
        stars,
        elapsedSeconds: this.elapsedSeconds,
        drilledCount: this.drilledCount,
        largestDrop: this.largestDrop,
        isNewBest,
      });
    }
  }
}
