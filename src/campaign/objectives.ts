import type { GoalDef, LevelMetrics, LevelRegion } from '../core/types';
import type { MissionDef, ObjectiveSpec } from './missions';

/** Drill budget floor (voxels) so tiny structures still get a playable surgical budget. */
const MIN_SURGICAL_BUDGET = 60;
/** Mega-drop floor (voxels). */
const MIN_MEGA_DROP = 100;

function roundTo(value: number, step: number): number {
  return Math.round(value / step) * step;
}

/** Drill budget for a `surgical_drill` spec. */
export function resolveSurgicalBudget(ratio: number, structuralVoxels: number): number {
  return Math.max(MIN_SURGICAL_BUDGET, roundTo(structuralVoxels * ratio, 10));
}

/** Single-detachment target for a `mega_drop` spec. */
export function resolveMegaDropTarget(ratio: number, structuralVoxels: number): number {
  return Math.max(MIN_MEGA_DROP, roundTo(structuralVoxels * ratio, 25));
}

function regionLabel(regions: readonly LevelRegion[] | undefined, regionId: string): string {
  return regions?.find((r) => r.id === regionId)?.label ?? regionId;
}

function resolveOne(
  spec: ObjectiveSpec,
  star: 1 | 2 | 3,
  missionId: string,
  metrics: LevelMetrics,
  regions: readonly LevelRegion[] | undefined
): GoalDef {
  const id = `${missionId}_${star}_${spec.type}`;
  const structural = Math.max(1, metrics.structuralVoxels);
  switch (spec.type) {
    case 'collapse_percent':
      return {
        id,
        star,
        type: 'collapse_percent',
        label: `Collapse ≥ ${spec.pct}% of structure`,
        target: spec.pct,
        unit: '%',
      };
    case 'drop_cores':
      return {
        id,
        star,
        type: 'drop_cores',
        label: spec.label ?? 'Drop all Keystone Cores',
        target: metrics.coreVoxels,
        unit: 'cores',
      };
    case 'surgical_drill': {
      const budget = resolveSurgicalBudget(spec.ratio, structural);
      return {
        id,
        star,
        type: 'surgical_drill',
        label: `Drill ≤ ${budget} voxels`,
        target: budget,
        unit: 'voxels',
      };
    }
    case 'mega_drop': {
      const target = resolveMegaDropTarget(spec.ratio, structural);
      return {
        id,
        star,
        type: 'mega_drop',
        label: `Detach ≥ ${target} voxels at once`,
        target,
        unit: 'voxels',
      };
    }
    case 'speed_shift':
      return {
        id,
        star,
        type: 'speed_shift',
        label: `Clear within ${spec.seconds}s`,
        target: spec.seconds,
        unit: 's',
      };
    case 'chain_reaction':
      return {
        id,
        star,
        type: 'chain_reaction',
        label: `Trigger ≥ ${spec.count} drops in 3s`,
        target: spec.count,
        unit: 'drops',
      };
    case 'charge_limit':
      return {
        id,
        star,
        type: 'charge_limit',
        label: spec.max === 1 ? 'Clear with 1 C4 charge or fewer' : `Clear with ≤ ${spec.max} C4 charges`,
        target: spec.max,
        unit: 'C4',
      };
    case 'preserve':
      return {
        id,
        star,
        type: 'preserve',
        label: `Keep ≥ ${spec.minPct}% of the ${spec.label ?? regionLabel(regions, spec.regionId)} standing`,
        target: spec.minPct,
        unit: '%',
        regionId: spec.regionId,
      };
    case 'no_burst':
      return {
        id,
        star,
        type: 'no_burst',
        label: 'Clear without using the Burst',
        target: 0,
        unit: 'bursts',
      };
  }
}

/**
 * Resolves a mission's authored objective specs into concrete goals for the generated
 * level (labels + numeric targets). Deterministic: same mission + same level = same goals.
 */
export function resolveMissionGoals(
  mission: MissionDef,
  metrics: LevelMetrics,
  regions?: readonly LevelRegion[]
): GoalDef[] {
  return mission.objectives.map((spec, i) =>
    resolveOne(spec, (i + 1) as 1 | 2 | 3, mission.id, metrics, regions)
  );
}

/** Short human description of an objective spec (no level needed), e.g. for locked cards. */
export function describeObjectiveSpec(spec: ObjectiveSpec): string {
  switch (spec.type) {
    case 'collapse_percent':
      return `Collapse ≥ ${spec.pct}%`;
    case 'drop_cores':
      return spec.label ?? 'Drop the cores';
    case 'surgical_drill':
      return 'Surgical: stay under the drill budget';
    case 'mega_drop':
      return 'Mega-drop: one huge detachment';
    case 'speed_shift':
      return `Clear within ${spec.seconds}s`;
    case 'chain_reaction':
      return `Chain ×${spec.count} within 3s`;
    case 'charge_limit':
      return `Use ≤ ${spec.max} C4 charge${spec.max === 1 ? '' : 's'}`;
    case 'preserve':
      return `Keep ≥ ${spec.minPct}% of the ${spec.label} standing`;
    case 'no_burst':
      return 'No Burst';
  }
}
