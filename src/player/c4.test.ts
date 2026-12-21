/**
 * Headless C4 v2 checks (run: `npm run test:c4`). No DOM / WebGL imports.
 * (a) Armored Steel survives every non-piercing carve; a piercing C4 breach destroys it.
 * (b) LevelSession accounting: C4 voxels go to blastedCount (not drilledCount);
 *     `charge_limit` / `no_burst` goal evaluation.
 */
import {
  VOXEL_SIZE,
  VoxelMaterial,
  type ActiveUpgrades,
  type GoalDef,
  type VoxelBreakCause,
} from '../core';
import { VoxelGrid } from '../voxel/voxelGrid';
import { LevelSession } from '../game/levelSession';
import type { GeneratedLevel } from '../procgen';
import {
  C4_SHOCK_DAMAGE,
  C4_SHOCK_EDGE_FACTOR,
  getC4BreachRadius,
  getC4ShockRadius,
  resolveFixedCharges,
} from './c4System';

declare const process: { exit(code: number): never };

let failures = 0;
let passes = 0;
function check(cond: boolean, label: string): void {
  if (cond) {
    passes++;
    console.log(`  ok   ${label}`);
  } else {
    failures++;
    console.log(`  FAIL ${label}`);
  }
}

const NO_UPGRADES: ActiveUpgrades = {
  carbideBit: false,
  seismicCharge: false,
  structuralScanner: false,
  c4Charges: false,
  overdriveHammer: false,
  shapedC4: false,
  tectonicResonator: false,
};

function countMat(grid: VoxelGrid, mat: VoxelMaterial): number {
  let n = 0;
  for (let i = 0; i < grid.materials.length; i++) if (grid.materials[i] === mat) n++;
  return n;
}

/** 40³ grid: concrete block with a 4x4 Armored Steel spine through the middle, bedrock floor. */
function makeGrid(): VoxelGrid {
  const g = new VoxelGrid(40, 40, 40);
  g.fillBox(0, 0, 0, 39, 0, 39, VoxelMaterial.Bedrock);
  g.fillBox(5, 1, 5, 34, 34, 34, VoxelMaterial.Concrete);
  g.fillBox(18, 1, 18, 21, 34, 21, VoxelMaterial.ArmoredSteel);
  g.clearDirtyChunks();
  return g;
}

function centerWorld(g: VoxelGrid): [number, number, number] {
  // Exactly between voxels 19 and 20 → centre of the steel spine.
  return [g.originX + 20 * VOXEL_SIZE, g.originY + 20 * VOXEL_SIZE, g.originZ + 20 * VOXEL_SIZE];
}

console.log('(a) carveSphere vs Armored Steel');
{
  const g = makeGrid();
  const steel0 = countMat(g, VoxelMaterial.ArmoredSteel);
  const [cx, cy, cz] = centerWorld(g);

  const drillLike = g.carveSphere(cx, cy, cz, 1.0, 9999);
  check(countMat(g, VoxelMaterial.ArmoredSteel) === steel0, 'huge non-piercing damage leaves steel intact');
  check(drillLike.some((h) => h.material === VoxelMaterial.ArmoredSteel && !h.broken), 'steel contacts are still reported (spark feedback)');
  check(drillLike.some((h) => h.material === VoxelMaterial.Concrete && h.broken), 'concrete around it breaks');

  g.carveSphere(cx, cy, cz, 1.0, 1, { instantBreak: true });
  check(countMat(g, VoxelMaterial.ArmoredSteel) === steel0, 'instantBreak without armorPiercing leaves steel intact');

  const bedrock0 = countMat(g, VoxelMaterial.Bedrock);
  g.carveSphere(cx, g.originY + 0.5 * VOXEL_SIZE, cz, 1.2, 1, { instantBreak: true, armorPiercing: true });
  check(countMat(g, VoxelMaterial.Bedrock) === bedrock0, 'bedrock never breaks, even piercing');
}
{
  const g = makeGrid();
  const steel0 = countMat(g, VoxelMaterial.ArmoredSteel);
  const [cx, cy, cz] = centerWorld(g);
  const breach = getC4BreachRadius(NO_UPGRADES);
  const shock = getC4ShockRadius(NO_UPGRADES);
  const hits = g.carveSphere(cx, cy, cz, shock, C4_SHOCK_DAMAGE, {
    armorPiercing: true,
    coreRadiusM: breach,
    shellMinFactor: C4_SHOCK_EDGE_FACTOR,
  });
  const steelBroken = hits.filter((h) => h.broken && h.material === VoxelMaterial.ArmoredSteel).length;
  check(steelBroken > 0, `piercing C4 breach destroys steel (${steelBroken} steel voxels)`);
  check(countMat(g, VoxelMaterial.ArmoredSteel) === steel0 - steelBroken, 'grid steel count matches broken hits');

  const steelInShell = hits.filter((h) => {
    if (h.material !== VoxelMaterial.ArmoredSteel) return false;
    const d = Math.hypot(h.worldPos[0] - cx, h.worldPos[1] - cy, h.worldPos[2] - cz);
    return d > breach;
  });
  check(steelInShell.length > 0 && steelInShell.every((h) => !h.broken && h.hp === h.maxHp), 'steel in the shock shell is untouched');

  const shellConcrete = hits.filter((h) => {
    if (h.material !== VoxelMaterial.Concrete) return false;
    const d = Math.hypot(h.worldPos[0] - cx, h.worldPos[1] - cy, h.worldPos[2] - cz);
    return d > breach;
  });
  const nearShell = shellConcrete.filter((h) => Math.hypot(h.worldPos[0] - cx, h.worldPos[1] - cy, h.worldPos[2] - cz) < breach + 0.15);
  const farShell = shellConcrete.filter((h) => Math.hypot(h.worldPos[0] - cx, h.worldPos[1] - cy, h.worldPos[2] - cz) > shock - 0.15);
  check(nearShell.length > 0 && nearShell.every((h) => h.broken), 'concrete just outside the breach is broken by the shock');
  check(farShell.length > 0 && farShell.every((h) => !h.broken && h.hp < h.maxHp), 'concrete at the shell rim is only cracked');

  const coreIntact = hits.filter((h) => {
    const d = Math.hypot(h.worldPos[0] - cx, h.worldPos[1] - cy, h.worldPos[2] - cz);
    return d <= breach && !h.broken && h.material !== VoxelMaterial.Bedrock;
  });
  check(coreIntact.length === 0, 'everything but bedrock inside the breach radius is destroyed');

  const shaped = { ...NO_UPGRADES, shapedC4: true };
  const tect = { ...NO_UPGRADES, tectonicResonator: true };
  check(Math.abs(getC4BreachRadius(shaped) - breach * 1.3) < 1e-9, 'Shaped C4 breach ×1.3');
  check(getC4ShockRadius(tect) > shock, 'Tectonic Resonator enlarges the shock shell');
  console.log(`     breach ${breach.toFixed(2)} m, shock ${shock.toFixed(2)} m`);
}

console.log('resolveFixedCharges');
{
  const shaped = { ...NO_UPGRADES, shapedC4: true };
  check(resolveFixedCharges(undefined, NO_UPGRADES) === null, 'no loadout → free play');
  check(resolveFixedCharges({ c4Charges: null }, NO_UPGRADES) === null, 'c4Charges null → free play');
  check(resolveFixedCharges({ c4Charges: 3 }, NO_UPGRADES) === 3, 'fixed 3');
  check(resolveFixedCharges({ c4Charges: 3 }, shaped) === 4, 'fixed 3 + Shaped C4 → 4');
  check(resolveFixedCharges({ c4Charges: 0 }, shaped) === 0, 'fixed 0 stays 0 with Shaped C4 (C4 disabled)');
}

console.log('(b) LevelSession accounting');
function makeSession(goals: GoalDef[], structural = 1000): LevelSession {
  const level = {
    config: {
      archetype: 'ARCH',
      seedNum: 1,
      seedCode: 'ARCH-0001-C4TEST',
      width: 40,
      height: 40,
      depth: 40,
      goals,
    },
    metrics: { structuralVoxels: structural, coreVoxels: 0 },
    playerSpawn: [0, 0, 0],
  } as unknown as GeneratedLevel;
  return new LevelSession(level);
}

const GOALS: GoalDef[] = [
  { id: 'g1', star: 1, type: 'collapse_percent', label: 'Collapse 50%', target: 50, unit: '%' },
  { id: 'g2', star: 2, type: 'charge_limit', label: '≤ 2 charges', target: 2 },
  { id: 'g3', star: 3, type: 'no_burst', label: 'No burst', target: 0 },
];

function breakMany(s: LevelSession, cause: VoxelBreakCause, n: number): void {
  for (let i = 0; i < n; i++) s.onVoxelBroken(cause, VoxelMaterial.Concrete);
}

{
  const s = makeSession(GOALS);
  s.onChargeDetonated();
  s.onChargeDetonated();
  breakMany(s, 'c4', 300);
  check(s.drilledCount === 0, 'C4 voxels do not increase drilledCount');
  check(s.blastedCount === 300, 'C4 voxels go to blastedCount');
  check(Math.abs(s.collapsedRatio - 0.3) < 1e-9, 'blasted voxels count toward collapse %');
  breakMany(s, 'drill', 50);
  check(s.drilledCount === 50, 'drill voxels count toward drilledCount');
  breakMany(s, 'collapse', 200);
  check(s.cleared, 'primary cleared at 55%');
  const gp = s.getGoalProgress();
  const charge = gp.find((g) => g.goal.type === 'charge_limit')!;
  const noBurst = gp.find((g) => g.goal.type === 'no_burst')!;
  check(charge.completed && charge.current === 2, 'charge_limit completed with 2 ≤ 2 (current = chargesUsed)');
  check(noBurst.completed && noBurst.current === 0, 'no_burst completed with 0 bursts');
  check(s.starsEarned === 3, '3 stars');
}
{
  const s = makeSession(GOALS);
  s.onChargeDetonated();
  s.onChargeDetonated();
  s.onChargeDetonated();
  s.onBurstUsed();
  breakMany(s, 'c4', 600);
  const gp = s.getGoalProgress();
  check(s.cleared, 'primary cleared at 60%');
  check(!gp.find((g) => g.goal.type === 'charge_limit')!.completed, 'charge_limit failed with 3 > 2');
  check(!gp.find((g) => g.goal.type === 'no_burst')!.completed, 'no_burst failed after one burst');
  check(s.burstsUsed === 1 && s.chargesUsed === 3, 'burstsUsed / chargesUsed tracked');
}
{
  // Bonus goals never complete before the primary.
  const s = makeSession(GOALS);
  breakMany(s, 'c4', 100);
  const gp = s.getGoalProgress();
  check(!s.cleared && gp.every((g) => !g.completed), 'charge_limit / no_burst wait for the primary goal');
}
{
  // reconcileWithGrid must not re-count blasted voxels as collapsed.
  const g = new VoxelGrid(10, 10, 10);
  g.fillBox(0, 1, 0, 9, 9, 9, VoxelMaterial.Concrete); // 900 structural voxels
  const s = makeSession([{ id: 'g1', star: 1, type: 'collapse_percent', label: 'x', target: 99, unit: '%' }], 900);
  let removed = 0;
  for (let i = 0; i < g.materials.length && removed < 200; i++) {
    if (g.materials[i] === VoxelMaterial.Concrete) {
      g.materials[i] = VoxelMaterial.Air;
      removed++;
    }
  }
  breakMany(s, 'c4', 150);
  breakMany(s, 'drill', 50);
  s.reconcileWithGrid(g, 0, 0);
  check(s.collapsedVoxels === 0, `reconcile: no phantom collapse (collapsed=${s.collapsedVoxels})`);
  // 100 more vanish through physics (uncounted) → reconcile attributes them to collapse.
  for (let i = 0; i < g.materials.length && removed < 300; i++) {
    if (g.materials[i] === VoxelMaterial.Concrete) {
      g.materials[i] = VoxelMaterial.Air;
      removed++;
    }
  }
  s.reconcileWithGrid(g, 0, 0);
  check(s.collapsedVoxels === 100, `reconcile: missing voxels attributed to collapse (collapsed=${s.collapsedVoxels})`);
}
{
  const s = makeSession([
    { id: 'g1', star: 1, type: 'collapse_percent', label: 'x', target: 10, unit: '%' },
    { id: 'g2', star: 2, type: 'preserve', label: 'keep annex', target: 80, regionId: 'annex' },
  ]);
  breakMany(s, 'drill', 200);
  check(!s.getGoalProgress()[1].completed, 'preserve with an unknown region never completes');
}

console.log(`\n${passes} passed, ${failures} failed`);
if (failures > 0) process.exit(1);
