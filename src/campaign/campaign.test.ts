/**
 * Campaign checks (run: `npm run test:campaign`). Headless — no DOM / WebGL.
 *
 *  1. Mission data matches GDD §13 (30 missions, acts, rewards, objective sanity).
 *  2. Every mission generates a valid level on attempt 1 with its pinned blueprint and is
 *     proven beatable by the solvability simulator with the issued loadout, including every
 *     bonus objective (see missionProof.ts).
 *  3. Unlock rules (act gates, finale 8★ gate, rewards, ranks).
 *  4. Save v1 → v2 migration, mission records, free play isolation, LevelSession `preserve`.
 *
 * `npm run test:campaign -- a3m5 a4` limits the (slow) simulator section to some missions / acts.
 */
import {
  LEGACY_UPGRADE_STARS,
  STORAGE_KEY,
  UPGRADE_DEFS,
  VoxelMaterial,
  createDefaultSave,
  formatSeedCode,
  getActiveUpgrades,
  getMissionRecord,
  getSeedRecord,
  getTotalStars,
  isUpgradeUnlocked,
  loadSaveData,
  migrateSave,
  recordMissionResult,
  recordSeedResult,
  saveSaveData,
  type VoxBinCatalog,
  type VoxBinModuleData,
} from '../core';
import { parseVoxBin } from '../voxel/voxbinLoader';
import { generateLevel } from '../procgen/assembler';
import { LevelSession } from '../game/levelSession';
import {
  ACTS,
  EMPTY_PROGRESS,
  FINALE_STAR_GATE,
  MAX_CAMPAIGN_STARS,
  MISSIONS,
  applyClearToProgress,
  applyMissionClear,
  computeUnlocks,
  getActStars,
  getCampaignProgress,
  getMission,
  getMissionLockState,
  getNextRank,
  getRank,
  getRecommendedMission,
  getRewardMission,
  isActUnlocked,
  isMissionUnlocked,
  resolveMissionGoals,
  type CampaignProgress,
} from './index';
import { countRegionVoxels, proveMission } from './missionProof';

interface MinimalNodeFs {
  readFileSync(p: string, encoding: 'utf8'): string;
  readFileSync(p: string): Uint8Array;
}
interface MinimalNodePath {
  resolve(...segments: string[]): string;
  join(...segments: string[]): string;
}
declare const process: { cwd(): string; exit(code: number): never; argv: string[] };

let failures = 0;
let passes = 0;
function check(cond: boolean, label: string, detail = ''): void {
  if (cond) {
    passes++;
  } else {
    failures++;
    console.log(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`);
  }
}
function section(title: string): void {
  console.log(`\n${title}`);
}

/** In-memory localStorage so the real storage code path (incl. migration) runs. */
class MemoryStorage {
  private readonly map = new Map<string, string>();
  getItem(k: string): string | null {
    return this.map.has(k) ? (this.map.get(k) as string) : null;
  }
  setItem(k: string, v: string): void {
    this.map.set(k, String(v));
  }
  removeItem(k: string): void {
    this.map.delete(k);
  }
  clear(): void {
    this.map.clear();
  }
}
const memoryStorage = new MemoryStorage();
(globalThis as unknown as { localStorage: MemoryStorage }).localStorage = memoryStorage;

function resetSave(): void {
  memoryStorage.clear();
  saveSaveData(createDefaultSave());
}

async function loadModules(): Promise<Record<string, VoxBinModuleData>> {
  const fsModule = 'node:fs';
  const pathModule = 'node:path';
  const fs = (await import(/* @vite-ignore */ fsModule)) as MinimalNodeFs;
  const path = (await import(/* @vite-ignore */ pathModule)) as MinimalNodePath;
  const voxelsDir = path.resolve(process.cwd(), 'public', 'voxels');
  const catalog = JSON.parse(fs.readFileSync(path.join(voxelsDir, 'catalog.json'), 'utf8')) as VoxBinCatalog;
  const modules: Record<string, VoxBinModuleData> = {};
  for (const [name, entry] of Object.entries(catalog.modules)) {
    const buf = fs.readFileSync(path.join(voxelsDir, entry.file));
    modules[name] = parseVoxBin(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer);
  }
  return modules;
}

function generateMissionLevel(id: string, modules: Record<string, VoxBinModuleData>) {
  const m = getMission(id)!;
  const level = generateLevel(
    { archetype: m.blueprint.archetype, seedNum: m.blueprint.seedNum },
    modules,
    { variant: m.blueprint.variant, armor: m.blueprint.armor }
  );
  level.config.loadout = { c4Charges: m.loadout.c4Charges };
  level.config.missionId = m.id;
  return level;
}

// ─── 1. Mission data ──────────────────────────────────────────────────────

function testMissionData(): void {
  section('1. Mission data (GDD §13)');
  check(ACTS.length === 5, '5 acts');
  check(MISSIONS.length === 30, '30 missions', `${MISSIONS.length}`);
  const ids = new Set(MISSIONS.map((m) => m.id));
  check(ids.size === 30, 'mission ids unique');
  ACTS.forEach((act, ai) => {
    const list = MISSIONS.filter((m) => m.act === act.id);
    check(list.length === 6, `${act.id}: 6 missions`);
    list.forEach((m, i) => {
      check(m.id === `a${ai + 1}m${i + 1}`, `${m.id}: id/order`);
      check(m.index === i + 1 && m.actIndex === ai + 1, `${m.id}: index`);
      check(m.finale === (i === 5), `${m.id}: finale flag`);
    });
    check(act.name.length > 0 && act.tagline.length > 0 && act.site.length > 20, `${act.id}: act metadata`);
  });

  const expectedRewards: Record<string, string> = {
    a1m3: 'carbideBit',
    a1m6: 'structuralScanner',
    a2m3: 'seismicCharge',
    a2m6: 'c4Charges',
    a3m3: 'overdriveHammer',
    a3m6: 'shapedC4',
    a4m6: 'tectonicResonator',
  };
  for (const m of MISSIONS) {
    check((m.reward ?? null) === (expectedRewards[m.id] ?? null), `${m.id}: reward`, String(m.reward));
    const sentences = m.briefing.split(/(?<=[.!?])\s+/).filter((s) => s.trim().length > 0);
    check(sentences.length === 2, `${m.id}: briefing is 2 sentences`, `${sentences.length}`);
    check(m.intel.length > 15, `${m.id}: intel`);
    check(m.title.length > 0 && m.structure.length > 0, `${m.id}: title/structure`);
    const [p, b2, b3] = m.objectives;
    check(p.type === 'collapse_percent' || p.type === 'drop_cores', `${m.id}: primary type`);
    check(b2.type !== b3.type, `${m.id}: two different bonus objectives`);
    const armor = m.blueprint.armor;
    check(armor === 'none' ? m.loadout.c4Charges === 0 : m.loadout.c4Charges > 0, `${m.id}: C4 loadout vs armor ${armor}`);
    for (const o of [b2, b3]) {
      if (o.type === 'charge_limit') {
        check(o.max >= 1 && o.max < m.loadout.c4Charges, `${m.id}: charge limit below loadout`, `${o.max}/${m.loadout.c4Charges}`);
      }
    }
    // Act I-II have no steel; C4 arrives in Act III.
    check(m.actIndex >= 3 ? m.loadout.c4Charges > 0 : armor === 'none', `${m.id}: act ${m.actIndex} armor/C4 progression`);
  }
  for (const u of UPGRADE_DEFS) {
    check(MISSIONS.filter((m) => m.reward === u.id).length === 1, `upgrade ${u.id} rewarded by exactly one mission`);
    check(getRewardMission(u.id)?.reward === u.id, `getRewardMission(${u.id})`);
  }
  check(getMission('a5m6')?.rewardNote === 'Master Demolitionist rank', 'a5m6 reward note');
}

// ─── 2. Simulator proofs ──────────────────────────────────────────────────

function testMissionProofs(modules: Record<string, VoxBinModuleData>, filter: string[]): void {
  section('2. Mission levels & solvability proofs');
  for (const mission of MISSIONS) {
    if (filter.length > 0 && !filter.includes(mission.id) && !filter.includes(mission.id.slice(0, 2))) continue;
    const t0 = Date.now();
    let level;
    try {
      level = generateMissionLevel(mission.id, modules);
    } catch (err) {
      check(false, `${mission.id}: level generates`, (err as Error).message);
      continue;
    }
    const proof = proveMission(mission, level);
    for (const c of proof.checks) check(c.ok, `${mission.id}: ${c.name}`, c.detail);

    // Goals are deterministic and match the session's goals.
    const again = generateMissionLevel(mission.id, modules);
    const goalsA = JSON.stringify(resolveMissionGoals(mission, level.metrics, level.config.regions));
    const goalsB = JSON.stringify(resolveMissionGoals(mission, again.metrics, again.config.regions));
    check(goalsA === goalsB, `${mission.id}: goals deterministic`);
    const session = new LevelSession(again);
    check(JSON.stringify(session.config.goals) === goalsA, `${mission.id}: LevelSession uses mission goals`);
    check(
      session.config.goals.every((g, i) => g.star === i + 1) && session.config.goals.length === 3,
      `${mission.id}: three goals ★/★★/★★★`
    );

    const failed = proof.checks.filter((c) => !c.ok).length;
    const g = proof.goals;
    console.log(
      `  ${failed === 0 ? 'ok  ' : 'FAIL'} ${mission.id} ${formatSeedCode(mission.blueprint.archetype, mission.blueprint.seedNum)} ` +
        `${mission.blueprint.variant}/${mission.blueprint.armor} C4=${mission.loadout.c4Charges} | ` +
        `${g.map((x) => `${x.type}:${x.target}`).join(' · ')} | min C4 ${Number.isFinite(proof.minCharges) ? proof.minCharges : '-'}, ` +
        `drop ${proof.maxDrop}, chain ${proof.maxChain} (${Date.now() - t0} ms)`
    );
  }
}

// ─── 3. Unlock rules ──────────────────────────────────────────────────────

function progressWith(stars: Record<string, number>, upgrades: string[] = []): CampaignProgress {
  const missions: Record<string, { stars: number }> = {};
  for (const [id, s] of Object.entries(stars)) missions[id] = { stars: s };
  return { missions, upgrades };
}

function testUnlockRules(): void {
  section('3. Unlock rules, rewards, ranks');
  const p0 = EMPTY_PROGRESS;
  check(isActUnlocked(p0, 'act1') && !isActUnlocked(p0, 'act2'), 'fresh: only act 1 open');
  check(isMissionUnlocked(p0, 'a1m1'), 'fresh: a1m1 unlocked');
  check(getMissionLockState(p0, 'a1m2').reason === 'previous_mission', 'fresh: a1m2 needs a1m1');
  check(getMissionLockState(p0, 'a2m1').reason === 'act_locked', 'fresh: a2m1 act locked');
  check(getRecommendedMission(p0).id === 'a1m1', 'fresh: recommended a1m1');

  // Clear a1m1..a1m5 with 1★ each: finale gated by stars.
  const fiveOnes = progressWith({ a1m1: 1, a1m2: 1, a1m3: 1, a1m4: 1, a1m5: 1 });
  const gate = getMissionLockState(fiveOnes, 'a1m6');
  check(gate.reason === 'finale_stars' && gate.gateStars === 5 && gate.gateNeeded === FINALE_STAR_GATE, 'finale needs 8★ (5/8)');
  check(getRecommendedMission(fiveOnes).id === 'a1m1', 'gate unmet: recommend replaying for stars');
  const seven = progressWith({ a1m1: 3, a1m2: 1, a1m3: 1, a1m4: 1, a1m5: 1 });
  check(!isMissionUnlocked(seven, 'a1m6'), '7★ still locked');
  const eight = progressWith({ a1m1: 3, a1m2: 2, a1m3: 1, a1m4: 1, a1m5: 1 });
  check(isMissionUnlocked(eight, 'a1m6'), '8★ unlocks the finale');
  check(getActStars(eight, 'act1').gateStars === 8, 'act stars: gate stars');
  // 8★ from four missions does not skip mission 5.
  const noM5 = progressWith({ a1m1: 3, a1m2: 3, a1m3: 1, a1m4: 1 });
  check(getMissionLockState(noM5, 'a1m6').reason === 'previous_mission', 'finale still needs mission 5 cleared');
  check(!isActUnlocked(eight, 'act2'), 'act 2 locked until finale cleared');
  const act1Done = progressWith({ a1m1: 3, a1m2: 2, a1m3: 1, a1m4: 1, a1m5: 1, a1m6: 1 });
  check(isActUnlocked(act1Done, 'act2') && isMissionUnlocked(act1Done, 'a2m1'), 'finale clear opens act 2');
  check(!isMissionUnlocked(act1Done, 'a2m2'), 'act 2 mission 2 still locked');

  // computeUnlocks on the pure model.
  const before = progressWith({ a1m1: 1, a1m2: 1 });
  const after = applyClearToProgress(before, 'a1m3', 2);
  const unlocks = computeUnlocks(before, after);
  check(unlocks.some((u) => u.kind === 'mission' && u.missionId === 'a1m4'), 'clear a1m3 → a1m4 unlocked');
  check(unlocks.some((u) => u.kind === 'tool' && u.upgradeId === 'carbideBit'), 'clear a1m3 → Carbide Bit');
  const finaleUnlock = computeUnlocks(fiveOnes, applyClearToProgress(fiveOnes, 'a1m1', 3) /* 7★ */);
  check(!finaleUnlock.some((u) => u.kind === 'finale'), 'no finale unlock at 7★');
  const finaleUnlock2 = computeUnlocks(seven, applyClearToProgress(seven, 'a1m2', 2));
  check(finaleUnlock2.some((u) => u.kind === 'finale' && u.missionId === 'a1m6'), 'replay to 8★ → finale unlocked');
  const actUnlock = computeUnlocks(eight, applyClearToProgress(eight, 'a1m6', 1));
  check(actUnlock.some((u) => u.kind === 'act' && u.actId === 'act2'), 'finale clear → act unlock');
  check(actUnlock.some((u) => u.kind === 'tool' && u.upgradeId === 'structuralScanner'), 'finale clear → Load Scanner');
  check(
    applyClearToProgress(progressWith({ a1m1: 3 }), 'a1m1', 1).missions.a1m1?.stars === 3,
    'replay with fewer stars keeps best'
  );

  // Ranks.
  check(getRank(0).id === 'apprentice' && getRank(14).id === 'apprentice', 'rank 0–14 Apprentice');
  check(getRank(15).id === 'driller' && getRank(35).id === 'blaster', 'rank Driller 15 / Blaster 35');
  check(getRank(55).id === 'foreman' && getRank(75).id === 'engineer', 'rank Foreman 55 / Engineer 75');
  check(getRank(89).id === 'engineer' && getRank(MAX_CAMPAIGN_STARS).id === 'master', 'Master only at 90★');
  check(MAX_CAMPAIGN_STARS === 90, '90 stars in the campaign');
  check(getNextRank(14)?.id === 'driller' && getNextRank(90) === undefined, 'next rank');
  const all: Record<string, number> = {};
  for (const m of MISSIONS) all[m.id] = 3;
  const full = progressWith(all);
  const fullMinus = { ...all, a5m6: 0 };
  const lastUnlocks = computeUnlocks(progressWith(fullMinus), full);
  check(lastUnlocks.some((u) => u.kind === 'campaign_complete'), 'last finale → campaign complete');
  check(lastUnlocks.some((u) => u.kind === 'rank' && u.rank.id === 'master'), '90★ → Master Demolitionist');
  check(MISSIONS.every((m) => isMissionUnlocked(full, m.id)), 'everything unlocked when complete');
}

// ─── 4. Save / records / session ──────────────────────────────────────────

function testSaveAndSession(modules: Record<string, VoxBinModuleData>): void {
  section('4. Save v2, migration, records, LevelSession');

  // v1 → v2 migration via the real storage path.
  memoryStorage.clear();
  const v1 = {
    version: 1,
    records: {
      'ARCH-4821': { stars: 3, bestTime: 41.2, fewestDrilled: 300, largestDrop: 900 },
      'ARCH:ARCH-1904': { stars: 3, bestTime: 50, fewestDrilled: 280, largestDrop: 700 },
      'PAVILION-2048': { stars: 2, bestTime: 70, fewestDrilled: 600, largestDrop: 1500 },
      'TOWER-1088': { stars: 3, bestTime: 80, fewestDrilled: 700, largestDrop: 1800 },
      'BRIDGE-1142': { stars: 3, bestTime: 90, fewestDrilled: 800, largestDrop: 2000 },
      'BUNKER-3307': { stars: 3, bestTime: 95, fewestDrilled: 900, largestDrop: 2100 },
      'FORTRESS-2205': { stars: 2, bestTime: 99, fewestDrilled: 950, largestDrop: 2400 },
      'TOWER-4920': { stars: 2, bestTime: 77, fewestDrilled: 640, largestDrop: 1700 },
    },
    settings: { muted: true, rubbleKnockback: false, disabledUpgrades: ['carbideBit'] },
  };
  const legacyTotal = 21; // 3+3+2+3+3+3+2+2
  memoryStorage.setItem(STORAGE_KEY, JSON.stringify(v1));
  const migrated = loadSaveData();
  check(migrated.version === 2, 'migrated to version 2');
  check(STORAGE_KEY === 'undermine_save_v1', 'storage key unchanged');
  check(Object.keys(migrated.records).length === 8, 'v1 seed records kept');
  check(migrated.records['ARCH-4821']?.bestTime === 41.2, 'v1 record values kept');
  check(migrated.legacyStars === legacyTotal, 'legacy star total', String(migrated.legacyStars));
  const expected = Object.entries(LEGACY_UPGRADE_STARS)
    .filter(([, s]) => legacyTotal >= s)
    .map(([id]) => id)
    .sort();
  check(JSON.stringify([...migrated.upgrades].sort()) === JSON.stringify(expected), 'grandfathered upgrades', migrated.upgrades.join(','));
  check(expected.join(',') === 'c4Charges,carbideBit,seismicCharge,structuralScanner', 'thresholds 4/9/14/20 met at 21★, 27+ not');
  check(migrated.settings.muted === true && migrated.settings.rubbleKnockback === false, 'settings kept');
  check(Object.keys(migrated.missions).length === 0, 'campaign starts fresh');
  check(getTotalStars() === 0, 'total stars = campaign stars (0)');
  const persisted = JSON.parse(memoryStorage.getItem(STORAGE_KEY) ?? '{}');
  check(persisted.version === 2 && Array.isArray(persisted.upgrades), 'migration persisted once');
  check(isUpgradeUnlocked('c4Charges') && !isUpgradeUnlocked('overdriveHammer'), 'grandfathered upgrades unlocked');
  const active = getActiveUpgrades();
  check(!active.carbideBit && active.c4Charges && active.structuralScanner, 'per-upgrade toggles still apply');
  check(migrateSave({ version: 1, records: {} }).data.upgrades.length === 0, 'empty v1 save → no upgrades');
  check(
    migrateSave({ version: 1, records: { a: { stars: 3 }, b: { stars: 3 }, c: { stars: 3 }, d: { stars: 3 }, e: { stars: 3 }, f: { stars: 3 }, g: { stars: 3 }, h: { stars: 3 }, i: { stars: 3 }, j: { stars: 3 }, k: { stars: 3 }, l: { stars: 3 }, m: { stars: 3 }, n: { stars: 3 }, o: { stars: 3 } } }).data.upgrades.length === 7,
    '45★ v1 save → all 7 upgrades'
  );
  check(migrateSave(null).data.version === 2 && migrateSave('junk').data.upgrades.length === 0, 'garbage → default v2');
  const v2Again = migrateSave(JSON.parse(memoryStorage.getItem(STORAGE_KEY) ?? '{}'));
  check(!v2Again.migrated && v2Again.data.upgrades.length === 4, 'v2 save loads without re-migrating');

  // Mission records never go down.
  resetSave();
  recordMissionResult('a1m1', { stars: 3, time: 50, drilled: 300, charges: 0, largestDrop: 5000 });
  const r2 = recordMissionResult('a1m1', { stars: 1, time: 70, drilled: 200, charges: 0, largestDrop: 100 });
  check(r2.record.stars === 3 && r2.record.bestTime === 50 && r2.record.fewestDrilled === 200, 'records keep best values');
  check(r2.record.largestDrop === 5000 && r2.record.clears === 2, 'largest drop / clears');
  check(getTotalStars() === 3, 'total stars from mission records');

  // Free play never touches the campaign.
  recordSeedResult('ARCH-1234', { stars: 3, time: 10, drilled: 10, largestDrop: 10 });
  check(getTotalStars() === 3 && getSeedRecord('ARCH-1234')?.stars === 3, 'free-play record separate from campaign');

  // applyMissionClear: reward first clear only, next mission, finale gate.
  resetSave();
  const goals = [] as never[];
  const c1 = applyMissionClear('a1m1', { stars: 2, time: 30, drilled: 100, charges: 0, largestDrop: 10 }, goals);
  check(c1.firstClear && c1.nextMissionId === 'a1m2' && c1.rewardGranted === null, 'a1m1 clear → next a1m2');
  check(c1.unlocks.some((u) => u.kind === 'mission' && u.missionId === 'a1m2'), 'a1m1 clear reports a1m2 unlock');
  applyMissionClear('a1m2', { stars: 1, time: 30, drilled: 100, charges: 0, largestDrop: 10 }, goals);
  const c3 = applyMissionClear('a1m3', { stars: 1, time: 30, drilled: 100, charges: 0, largestDrop: 10 }, goals);
  check(c3.rewardGranted === 'carbideBit' && isUpgradeUnlocked('carbideBit'), 'a1m3 first clear grants Carbide Bit');
  const c3b = applyMissionClear('a1m3', { stars: 3, time: 20, drilled: 50, charges: 0, largestDrop: 10 }, goals);
  check(c3b.rewardGranted === null && !c3b.firstClear && c3b.starsGained === 2, 'replay: no second grant, +2★');
  applyMissionClear('a1m4', { stars: 1, time: 30, drilled: 100, charges: 0, largestDrop: 10 }, goals);
  const c5 = applyMissionClear('a1m5', { stars: 1, time: 30, drilled: 100, charges: 0, largestDrop: 10 }, goals);
  // 2+1+3+1+1 = 8★ → finale open
  check(c5.nextMissionId === 'a1m6' && c5.unlocks.some((u) => u.kind === 'finale'), '8★ → finale next');
  resetSave();
  for (const id of ['a1m1', 'a1m2', 'a1m3', 'a1m4']) {
    applyMissionClear(id, { stars: 1, time: 30, drilled: 100, charges: 0, largestDrop: 10 }, goals);
  }
  const g5 = applyMissionClear('a1m5', { stars: 1, time: 30, drilled: 100, charges: 0, largestDrop: 10 }, goals);
  check(g5.nextMissionId === null && g5.finaleGate?.have === 5 && g5.finaleGate.need === 8, 'finale gate reported (5/8)');
  check(getCampaignProgress().upgrades.includes('carbideBit'), 'reward persisted');

  // LevelSession: mission clear writes the mission record, preserve objective is live.
  resetSave();
  const level = generateMissionLevel('a1m4', modules); // fourleg: drop the tank cores, preserve pump house
  const session = new LevelSession(level);
  const preserveGoal = session.config.goals.find((g) => g.type === 'preserve');
  check(!!preserveGoal && preserveGoal.regionId === 'pumphouse', 'a1m4 has a preserve goal on pumphouse');
  const region = level.config.regions!.find((r) => r.id === 'pumphouse')!;
  const regionVoxels = countRegionVoxels(level, region);
  check(regionVoxels >= 300, 'pump house ≥ 300 voxels', String(regionVoxels));
  session.tick(0.016, true);
  const gp0 = session.getGoalProgress().find((g) => g.goal.type === 'preserve')!;
  check(gp0.current === 100 && !gp0.completed, 'preserve: 100% standing, not complete before primary');
  // Crush ~30% of the pump house.
  let removed = 0;
  const target = Math.ceil(regionVoxels * 0.3);
  const g = level.grid;
  for (let y = region.min[1]; y <= region.max[1] && removed < target; y++) {
    for (let z = region.min[2]; z <= region.max[2] && removed < target; z++) {
      for (let x = region.min[0]; x <= region.max[0] && removed < target; x++) {
        const m = g.get(x, y, z);
        if (m !== VoxelMaterial.Air && m !== VoxelMaterial.Bedrock) {
          g.set(x, y, z, VoxelMaterial.Air);
          removed++;
        }
      }
    }
  }
  session.tick(0.016, true);
  const gp1 = session.getGoalProgress().find((g) => g.goal.type === 'preserve')!;
  check(gp1.current <= 70 && gp1.current >= 69, 'preserve: live % drops when the region is damaged', String(gp1.current));
  session.onCollapseProgress(1000, level.metrics.coreVoxels);
  check(session.cleared, 'session cleared on dropping the cores');
  const stats = session.getVictoryStats();
  check(!!stats?.campaign && stats.missionId === 'a1m4', 'victory stats carry the campaign payload');
  check(stats?.goals.find((x) => x.goal.type === 'preserve')?.completed === false, 'preserve failed (70% < 85%)');
  check(getMissionRecord('a1m4')?.stars === stats?.stars, 'mission record written');
  check(getSeedRecord(level.config.seedCode) === undefined, 'mission clear does not write a seed record');

  // Preserve kept → star.
  resetSave();
  const level2 = generateMissionLevel('a1m4', modules);
  const session2 = new LevelSession(level2);
  session2.tick(0.016, true);
  session2.onCollapseProgress(1000, level2.metrics.coreVoxels);
  const pres2 = session2.getVictoryStats()?.goals.find((x) => x.goal.type === 'preserve');
  check(pres2?.completed === true, 'preserve kept → objective complete');

  // Free-play session does not touch campaign progress.
  resetSave();
  const free = generateLevel('ARCH-4821', modules);
  const fs = new LevelSession(free);
  fs.onCollapseProgress(free.metrics.structuralVoxels, free.metrics.coreVoxels);
  check(fs.cleared && getTotalStars() === 0, 'free-play clear: campaign stars untouched');
  check((getSeedRecord(free.config.seedCode)?.stars ?? 0) >= 1, 'free-play clear: seed record written');
  check(fs.getVictoryStats()?.campaign === undefined, 'free-play victory has no campaign payload');
}

async function main(): Promise<void> {
  const filter = process.argv.slice(2).map((a) => a.toLowerCase());
  const modules = await loadModules();
  testMissionData();
  testUnlockRules();
  testSaveAndSession(modules);
  testMissionProofs(modules, filter);
  console.log(`\n${passes} passed, ${failures} failed`);
  process.exit(failures > 0 ? 1 : 0);
}

main();
