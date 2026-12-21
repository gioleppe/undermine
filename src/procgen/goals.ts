import {
  type ArchetypeId,
  type GoalDef,
  type LevelMetrics,
  type SeededRng,
} from '../core';

const SURGICAL_RATIO_RANGE: Record<ArchetypeId, [number, number]> = {
  ARCH: [0.09, 0.14],
  PAVILION: [0.08, 0.13],
  BUNKER: [0.11, 0.18],
  BRIDGE: [0.09, 0.15],
  TOWER: [0.08, 0.14],
  FORTRESS: [0.12, 0.20],
  WATERTOWER: [0.07, 0.12],
  CHIMNEY: [0.07, 0.12],
  HIGHRISE: [0.09, 0.15],
  DAM: [0.10, 0.16],
  VAULT: [0.12, 0.20],
  COOLER: [0.08, 0.14],
};

export function generateGoals(
  archetype: ArchetypeId,
  rng: SeededRng,
  metrics: LevelMetrics
): GoalDef[] {
  const structural = Math.max(500, metrics.structuralVoxels);

  // ★ Primary Goal: either collapse_percent (60–75%) OR drop_cores (when coreVoxels > 0)
  const canDropCores = metrics.coreVoxels > 0;
  const pickDropCores =
    canDropCores &&
    (archetype === 'ARCH' || archetype === 'TOWER'
      ? rng.chance(0.65)
      : rng.chance(0.45));

  const primaryGoal: GoalDef = pickDropCores
    ? {
        id: 'primary_drop_cores',
        star: 1,
        type: 'drop_cores',
        label: 'Drop all Keystone Cores',
        target: metrics.coreVoxels,
        unit: 'cores',
      }
    : {
        id: 'primary_collapse_pct',
        star: 1,
        type: 'collapse_percent',
        label: `Collapse ${rng.int(60, 75)}% of structure`,
        target: 60, // overwritten below with exact rolled value
        unit: '%',
      };

  if (primaryGoal.type === 'collapse_percent') {
    const pct = rng.int(60, 75);
    primaryGoal.target = pct;
    primaryGoal.label = `Collapse ≥ ${pct}% of structure`;
  }

  // ★★ Bonus Goal: Surgical Undermine (efficiency)
  const [minRatio, maxRatio] = SURGICAL_RATIO_RANGE[archetype];
  const surgicalRatio = rng.range(minRatio, maxRatio);
  const surgicalTarget = Math.max(120, Math.round((structural * surgicalRatio) / 10) * 10);
  const surgicalGoal: GoalDef = {
    id: 'bonus_surgical',
    star: 2,
    type: 'surgical_drill',
    label: `Drill ≤ ${surgicalTarget} voxels`,
    target: surgicalTarget,
    unit: 'voxels',
  };

  // ★★★ Dynamic Challenge (1 picked by seed)
  const challengeType = rng.pick(['mega_drop', 'speed_shift', 'chain_reaction'] as const);
  let challengeGoal: GoalDef;

  if (challengeType === 'mega_drop') {
    const rawDrop = Math.round((structural * rng.range(0.22, 0.36)) / 25) * 25;
    const dropTarget = Math.max(250, rawDrop);
    challengeGoal = {
      id: 'challenge_mega_drop',
      star: 3,
      type: 'mega_drop',
      label: `Detach ≥ ${dropTarget} voxels at once`,
      target: dropTarget,
      unit: 'voxels',
    };
  } else if (challengeType === 'speed_shift') {
    const timeTarget =
      archetype === 'BUNKER' || archetype === 'BRIDGE' || archetype === 'FORTRESS'
        ? rng.int(60, 95)
        : archetype === 'TOWER'
        ? rng.int(50, 80)
        : rng.int(45, 75);
    challengeGoal = {
      id: 'challenge_speed_shift',
      star: 3,
      type: 'speed_shift',
      label: `Clear within ${timeTarget}s`,
      target: timeTarget,
      unit: 's',
    };
  } else {
    const chainTarget = archetype === 'BRIDGE' || archetype === 'PAVILION' ? rng.int(2, 3) : 2;
    challengeGoal = {
      id: 'challenge_chain_reaction',
      star: 3,
      type: 'chain_reaction',
      label: `Trigger ≥ ${chainTarget} drops in 3s`,
      target: chainTarget,
      unit: 'drops',
    };
  }

  return [primaryGoal, surgicalGoal, challengeGoal];
}
