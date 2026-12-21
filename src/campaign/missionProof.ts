/**
 * Headless "is this mission beatable?" proofs (used by `npm run test:campaign` and the seed
 * scanner). No DOM. Not imported by the game bundle.
 *
 * Every proof runs the solvability simulator (procgen/solvability.ts) on the mission's
 * generated level with plans a competent player could execute with the issued loadout:
 *  - drill plans: a bore or a horizontal cut through every load zone, one zone at a time;
 *  - C4 plans: breach a subset of load zones (≤ issued charges) in one detonation sequence,
 *    after optional drill bores; for light armor also "blast, then drill everything".
 */
import { VoxelMaterial, type GoalDef, type LevelRegion } from '../core';
import type { GeneratedLevel } from '../procgen/assembler';
import {
  SIM_C4_RADIUS,
  SIM_DRILL_REACH_Y,
  simulateC4Plan,
  simulateDrillEverything,
  simulatePhases,
  type AttackResult,
  type AttackStep,
} from '../procgen/solvability';
import type { MissionDef } from './missions';
import { resolveMissionGoals } from './objectives';

/** Drop-cores primary: share of cores that must fall (mirrors LevelSession). */
export const CORE_DROP_RATIO = 0.85;

export interface PlanOutcome {
  name: string;
  /** Load-zone indices breached with C4. */
  charges: number[];
  result: AttackResult;
  /** In-game collapse % equivalent (preserve regions count in the denominator, like LevelSession). */
  gamePct: number;
  /** Primary objective met. */
  primaryOk: boolean;
  /** % of the preserve region(s) still standing. */
  preservedPct: number;
  /** Most drops inside one Chain Reaction window (3 s). */
  chain: number;
}

export interface ProofCheck {
  name: string;
  ok: boolean;
  detail: string;
}

export interface MissionProof {
  missionId: string;
  goals: GoalDef[];
  checks: ProofCheck[];
  /** Best (fewest) charges any successful plan needed; 0 = drill only works. */
  minCharges: number;
  /** Fewest drilled voxels among successful plans. */
  minDrilled: number;
  /** Largest single detachment among successful plans. */
  maxDrop: number;
  /** Most drops in one phase among successful plans. */
  maxChain: number;
  /** Primary proof (official method) result. */
  primary: PlanOutcome;
  /** Drill-everything result. */
  drillOnly: PlanOutcome;
  plans: PlanOutcome[];
}

function gamePct(r: AttackResult): number {
  const preserveLost = r.preserveVoxels * (1 - r.preservedRatio);
  const total = r.structuralVoxels + r.preserveVoxels;
  return total > 0 ? (100 * (r.removedVoxels + r.detachedVoxels + preserveLost)) / total : 0;
}

function primaryMet(mission: MissionDef, r: AttackResult): boolean {
  const p = mission.objectives[0];
  if (p.type === 'collapse_percent') return gamePct(r) >= p.pct;
  return r.coresDroppedRatio >= CORE_DROP_RATIO;
}

function outcome(mission: MissionDef, name: string, charges: number[], r: AttackResult): PlanOutcome {
  return {
    name,
    charges,
    result: r,
    gamePct: gamePct(r),
    primaryOk: primaryMet(mission, r),
    preservedPct: r.preservedRatio * 100,
    chain: r.maxPhaseDropEvents,
  };
}

function subsets(n: number, k: number): number[][] {
  const out: number[][] = [];
  const rec = (start: number, acc: number[]): void => {
    if (acc.length === k) {
      out.push(acc.slice());
      return;
    }
    for (let i = start; i < n; i++) {
      acc.push(i);
      rec(i + 1, acc);
      acc.pop();
    }
  };
  rec(0, []);
  return out;
}

export type DrillKind = 'none' | 'bore4' | 'bore6' | 'cut5' | 'cut8' | 'cut12' | 'band' | 'all';

function drillSteps(kind: DrillKind, zone: [number, number, number]): AttackStep[] {
  switch (kind) {
    case 'none':
    case 'all':
    case 'band':
      return [];
    case 'bore4':
      return [{ center: zone, radius: 4, piercing: false, spare: true }];
    case 'bore6':
      return [{ center: zone, radius: 6, piercing: false, spare: true }];
    case 'cut5':
      return [{ center: zone, radius: 0, box: [5, 1, 5], piercing: false, spare: true }];
    case 'cut8':
      return [{ center: zone, radius: 0, box: [8, 1, 8], piercing: false, spare: true }];
    case 'cut12':
      return [{ center: zone, radius: 0, box: [12, 2, 12], piercing: false, spare: true }];
  }
}

/** Box over the whole footprint for layers y0..y1 (drill, sparing preserve regions). */
function layerBox(level: GeneratedLevel, y0: number, y1: number): AttackStep {
  const g = level.grid;
  return {
    center: [g.width / 2, (y0 + y1) / 2, g.depth / 2],
    radius: 0,
    box: [g.width / 2 + 1, (y1 - y0) / 2, g.depth / 2 + 1],
    piercing: false,
    spare: true,
  };
}

export interface PlanSpec {
  kind: DrillKind;
  /** Load zones breached with C4 (one detonation sequence, after the drilling). */
  charges: number[];
  /** Load zones drilled (default: all), one zone at a time. */
  drillZones?: number[];
  /** Finish the last two drilled zones together (pre-weakened supports, one 3-s window). */
  finishTogether?: boolean;
}

/**
 * Runs one plan. Drilling happens zone by zone (the structure settles after each), then the
 * C4 sequence fires (settling after every charge: charges are 0.2 s apart, so all drops of
 * the sequence land inside one Chain Reaction window). Kind `all` = blast first, then drill
 * out the whole reach band; kind `band` = one horizontal slot through every wall at y 3..5.
 */
export function runPlan(mission: MissionDef, level: GeneratedLevel, spec: PlanSpec): PlanOutcome {
  const zones = level.loadZones;
  const regions = level.config.regions;
  const c4Phases: AttackStep[][] = spec.charges.map((i) => [{ center: zones[i], radius: SIM_C4_RADIUS, piercing: true }]);
  const phases: AttackStep[][] = [];
  /** Chain groups: index ranges [start, end) of phases that happen inside one 3-s window. */
  const groups: Array<[number, number]> = [];
  const pushGroup = (ps: AttackStep[][]): void => {
    if (ps.length === 0) return;
    groups.push([phases.length, phases.length + ps.length]);
    phases.push(...ps);
  };
  if (spec.kind === 'all') {
    pushGroup(c4Phases);
    pushGroup([[layerBox(level, 2, SIM_DRILL_REACH_Y)]]);
  } else if (spec.kind === 'band') {
    pushGroup([[layerBox(level, 3, 5)]]);
    pushGroup(c4Phases);
  } else {
    const dz = spec.drillZones ?? zones.map((_, i) => i);
    const drillPhases = dz.map((i) => drillSteps(spec.kind, zones[i])).filter((p) => p.length > 0);
    if (spec.finishTogether && drillPhases.length >= 2) {
      const last = drillPhases.splice(drillPhases.length - 2, 2);
      for (const p of drillPhases) pushGroup([p]);
      pushGroup([[...last[0], ...last[1]]]);
    } else {
      for (const p of drillPhases) pushGroup([p]);
    }
    pushGroup(c4Phases);
  }
  if (phases.length === 0) pushGroup([[]]);
  const r = simulatePhases(level.grid, phases, regions);
  let chain = 0;
  for (const [a, b] of groups) {
    let n = 0;
    for (let i = a; i < b; i++) n += r.phaseDropEvents[i] ?? 0;
    chain = Math.max(chain, n);
  }
  const drillPart =
    spec.kind === 'none'
      ? ''
      : `${spec.kind}${spec.drillZones ? `[${spec.drillZones.join(',')}]` : ''}${spec.finishTogether ? '+together' : ''}`;
  const c4Part = spec.charges.length > 0 ? `c4[${spec.charges.join(',')}]` : '';
  const name = [drillPart, c4Part].filter(Boolean).join('+') || 'nothing';
  const o = outcome(mission, name, spec.charges, r);
  o.chain = chain;
  return o;
}

function preserveRegion(regions: readonly LevelRegion[] | undefined, id: string): LevelRegion | undefined {
  return regions?.find((r) => r.id === id && r.kind === 'preserve');
}

/** Structural voxels inside a region AABB at t0. */
export function countRegionVoxels(level: GeneratedLevel, region: LevelRegion): number {
  const g = level.grid;
  let n = 0;
  for (let y = Math.max(0, region.min[1]); y <= Math.min(g.height - 1, region.max[1]); y++) {
    for (let z = Math.max(0, region.min[2]); z <= Math.min(g.depth - 1, region.max[2]); z++) {
      for (let x = Math.max(0, region.min[0]); x <= Math.min(g.width - 1, region.max[0]); x++) {
        const m = g.get(x, y, z);
        if (m !== VoxelMaterial.Air && m !== VoxelMaterial.Bedrock) n++;
      }
    }
  }
  return n;
}

export interface ProofOptions {
  /** Skip the (slow) exhaustive subset search; only official + a few plans. */
  quick?: boolean;
}

/** Runs every proof for a mission on its generated level. */
export function proveMission(mission: MissionDef, level: GeneratedLevel, opts: ProofOptions = {}): MissionProof {
  const checks: ProofCheck[] = [];
  const check = (name: string, ok: boolean, detail: string): void => {
    checks.push({ name, ok, detail });
  };
  const bp = mission.blueprint;
  const regions = level.config.regions;
  const goals = resolveMissionGoals(mission, level.metrics, regions);
  const charges = mission.loadout.c4Charges;
  const zones = level.loadZones;
  const pct = (v: number): string => `${v.toFixed(1)}%`;

  // 1. Level generation.
  check(
    'level valid on attempt 1 with pinned blueprint',
    level.attempts === 1 && level.config.variant === bp.variant && level.config.armor === bp.armor,
    `attempts=${level.attempts} variant=${level.config.variant} armor=${level.config.armor}`
  );
  check('level has Keystone cores', level.metrics.coreVoxels > 0, `cores=${level.metrics.coreVoxels}`);

  // 2. Primary with the issued loadout (official methods).
  const drillOnly = outcome(mission, 'drill-everything', [], simulateDrillEverything(level.grid, regions));
  let primary: PlanOutcome;
  if (charges === 0) {
    primary = drillOnly;
  } else {
    const first = Array.from({ length: Math.min(charges, zones.length) }, (_, i) => i);
    primary = outcome(mission, `simulateC4Plan(${charges})`, first, simulateC4Plan(level.grid, zones, charges, regions));
    if (!primary.primaryOk && bp.armor !== 'heavy') {
      // Light armor: blast the first n zones, then drill out everything in reach.
      primary = runPlan(mission, level, { kind: 'all', charges: first });
    }
  }
  const describe = (o: PlanOutcome): string =>
    `${o.name}: collapse ${pct(o.gamePct)}, cores ${pct(o.result.coresDroppedRatio * 100)}, preserved ${pct(o.preservedPct)}`;
  check(`primary attainable with ${charges} C4`, primary.primaryOk, describe(primary));

  // 3. Heavy armor must need C4.
  if (bp.armor === 'heavy') {
    check('heavy armor NOT attainable drill-only', !drillOnly.primaryOk, describe(drillOnly));
    // Drilling *less* can be worse for the structure than drilling everything: a single low
    // slot leaves all the mass above it on the steel. No targeted drill plan may clear either.
    const targeted = (['band', 'bore4', 'bore6', 'cut5', 'cut8', 'cut12'] as DrillKind[]).map((kind) =>
      runPlan(mission, level, { kind, charges: [] })
    );
    const worst = targeted.slice().sort((a, b) => b.gamePct - a.gamePct)[0];
    check(
      'heavy armor NOT attainable with targeted drill cuts',
      targeted.every((o) => !o.primaryOk),
      describe(worst)
    );
  }

  // 4. Candidate plans (≤ issued charges).
  const plans: PlanOutcome[] = [primary, drillOnly];
  const n = zones.length;
  const allZones = zones.map((_, i) => i);
  const drillKinds: DrillKind[] = ['bore4', 'bore6', 'cut5', 'cut8', 'cut12'];
  if (bp.armor !== 'heavy') {
    // Drill-only plans: every zone, subsets of zones (small structures), pairs finished together.
    plans.push(runPlan(mission, level, { kind: 'band', charges: [] }));
    for (const kind of drillKinds) {
      plans.push(runPlan(mission, level, { kind, charges: [] }));
      plans.push(runPlan(mission, level, { kind, charges: [], finishTogether: true }));
      if (!opts.quick && (kind === 'bore6' || kind === 'cut8' || kind === 'cut12')) {
        const maxSub = n <= 5 ? n - 1 : 0;
        for (let k = 1; k <= maxSub; k++) {
          for (const s of subsets(n, k)) plans.push(runPlan(mission, level, { kind, charges: [], drillZones: s }));
        }
      }
    }
  }
  if (charges > 0) {
    const maxK = Math.min(charges, n);
    const kinds: DrillKind[] = opts.quick ? ['none', 'bore6'] : ['none', 'bore4', 'bore6', 'cut8', 'band'];
    for (let k = 1; k <= maxK; k++) {
      const sets = opts.quick ? [allZones.slice(0, k)] : subsets(n, k);
      for (const s of sets) {
        for (const kind of kinds) plans.push(runPlan(mission, level, { kind, charges: s }));
      }
    }
    if (bp.armor !== 'heavy') plans.push(runPlan(mission, level, { kind: 'all', charges: allZones.slice(0, maxK) }));
  }
  const ok = plans.filter((p) => p.primaryOk);
  const minCharges = ok.length > 0 ? Math.min(...ok.map((p) => p.charges.length)) : Infinity;
  const minDrilled = ok.length > 0 ? Math.min(...ok.map((p) => p.result.drilledVoxels)) : Infinity;
  const maxDrop = ok.length > 0 ? Math.max(...ok.map((p) => p.result.largestDrop)) : 0;
  const maxChain = ok.length > 0 ? Math.max(...ok.map((p) => p.chain)) : 0;
  const bestBy = (f: (p: PlanOutcome) => number, dir: 1 | -1): PlanOutcome | undefined =>
    ok.slice().sort((a, b) => dir * (f(a) - f(b)))[0];

  // 5. Bonus objectives.
  mission.objectives.forEach((spec, i) => {
    if (i === 0) return;
    const goal = goals[i];
    switch (spec.type) {
      case 'surgical_drill': {
        // Both bonus stars must be attainable in one run: with a charge limit, only plans within it count.
        const limitSpec = mission.objectives.find((o) => o.type === 'charge_limit');
        const limit = limitSpec && limitSpec.type === 'charge_limit' ? limitSpec.max : charges;
        const pool = ok.filter((p) => p.charges.length <= limit);
        const fewest = pool.length > 0 ? Math.min(...pool.map((p) => p.result.drilledVoxels)) : Infinity;
        const best = pool.slice().sort((a, b) => a.result.drilledVoxels - b.result.drilledVoxels)[0];
        check(
          `★${i + 1} surgical budget ${goal.target} ≥ smart plan`,
          Number.isFinite(fewest) && goal.target >= fewest,
          `fewest drilled ${fewest} (${best?.name ?? 'none'}, ≤ ${limit} C4), budget ${goal.target}, structural ${level.metrics.structuralVoxels}`
        );
        check(
          `★${i + 1} surgical budget is a real constraint`,
          goal.target < level.metrics.structuralVoxels * 0.5,
          `budget ${goal.target} < 50% of ${level.metrics.structuralVoxels}`
        );
        break;
      }
      case 'mega_drop': {
        const best = bestBy((p) => p.result.largestDrop, -1);
        check(
          `★${i + 1} mega-drop ${goal.target} ≤ largest simulated detachment`,
          goal.target <= maxDrop,
          `largest ${maxDrop} (${best?.name ?? 'none'})`
        );
        break;
      }
      case 'chain_reaction': {
        const best = bestBy((p) => p.chain, -1);
        check(
          `★${i + 1} chain ×${spec.count} attainable`,
          maxChain >= spec.count,
          `most drops in one phase ${maxChain} (${best?.name ?? 'none'})`
        );
        break;
      }
      case 'charge_limit': {
        check(`★${i + 1} charge limit ≤ loadout`, spec.max <= charges, `max ${spec.max}, issued ${charges}`);
        const withLimit = ok.filter((p) => p.charges.length <= spec.max);
        check(
          `★${i + 1} clear with ≤ ${spec.max} charges`,
          withLimit.length > 0,
          `fewest charges ${minCharges}${withLimit[0] ? ` (${withLimit[0].name})` : ''}`
        );
        break;
      }
      case 'preserve': {
        const region = preserveRegion(regions, spec.regionId);
        const voxels = region ? countRegionVoxels(level, region) : 0;
        check(`★${i + 1} preserve region '${spec.regionId}' exists with ≥ 300 voxels`, voxels >= 300, `${voxels} voxels`);
        const keeping = ok.filter((p) => p.preservedPct >= spec.minPct);
        const best = bestBy((p) => p.preservedPct, -1);
        check(
          `★${i + 1} a plan clears and keeps ≥ ${spec.minPct}% standing`,
          keeping.length > 0,
          `best ${best ? `${pct(best.preservedPct)} (${best.name})` : 'none'}`
        );
        break;
      }
      case 'speed_shift': {
        const best = bestBy((p) => p.result.drilledVoxels / 30 + p.charges.length * 6, 1);
        const estimate = best ? 25 + best.result.drilledVoxels / 30 + best.charges.length * 6 : Infinity;
        check(
          `★${i + 1} par time ${spec.seconds}s ≥ 1.5 × estimate`,
          spec.seconds >= 1.5 * estimate,
          `estimate ${Math.round(estimate)}s (${best?.name ?? 'none'})`
        );
        break;
      }
      case 'no_burst':
        check(`★${i + 1} no-burst clear possible (drill/C4 only)`, ok.length > 0, `${ok.length} plans`);
        break;
    }
  });

  return {
    missionId: mission.id,
    goals,
    checks,
    minCharges,
    minDrilled,
    maxDrop,
    maxChain,
    primary,
    drillOnly,
    plans,
  };
}
