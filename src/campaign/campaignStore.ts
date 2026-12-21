/**
 * Persisted side of the campaign: reads progress from the save and records mission clears.
 * No DOM (storage.ts falls back to memory in Node), so it is exercised by test:campaign.
 */
import {
  grantUpgrade,
  loadSaveData,
  recordMissionResult,
  type MissionRunResult,
} from '../core/storage';
import type { GoalProgress, MissionRecord } from '../core/types';
import type { UpgradeId } from '../core/progression';
import {
  computeUnlocks,
  getActStars,
  getCampaignStars,
  getMissionReward,
  getNextMissionInOrder,
  getRank,
  isMissionUnlocked,
  type CampaignProgress,
  type CampaignUnlock,
  type RankDef,
} from './campaign';
import { getMission, type ActId } from './missions';

export function getCampaignProgress(): CampaignProgress {
  const save = loadSaveData();
  return { missions: save.missions, upgrades: save.upgrades };
}

/** Everything the victory screen needs after a campaign clear. */
export interface MissionClearResult {
  missionId: string;
  /** Stars earned on this run (1–3). */
  stars: number;
  /** Best stars before this run (0 = first clear). */
  previousBestStars: number;
  /** Best record after this run. */
  record: MissionRecord;
  firstClear: boolean;
  /** Any record field improved. */
  isNewBest: boolean;
  /** Campaign stars added by this run (best-stars delta). */
  starsGained: number;
  /** Goal breakdown at the moment the primary completed. */
  goals: GoalProgress[];
  /** Tool granted by this clear (first clear of the rewarding mission), else null. */
  rewardGranted: UpgradeId | null;
  /** Non-tool reward text of the mission (e.g. the campaign finale), shown on first clear. */
  rewardNote: string | null;
  /** New missions / finale / act / tool / rank unlocked by this clear. */
  unlocks: CampaignUnlock[];
  /** Next mission in order if it is playable now, else null. */
  nextMissionId: string | null;
  /** When the next mission is the act finale and its 8★ gate is not met yet. */
  finaleGate: { actId: ActId; missionId: string; have: number; need: number } | null;
  totalStars: number;
  rank: RankDef;
}

/**
 * Records a mission clear: writes the mission record (best values only), grants the
 * mission's reward on its first clear and works out what the clear unlocked.
 */
export function applyMissionClear(
  missionId: string,
  run: MissionRunResult,
  goals: GoalProgress[]
): MissionClearResult {
  const before = getCampaignProgress();
  const stars = Math.max(1, Math.min(3, Math.round(run.stars)));
  const { record, previous, isNewBest } = recordMissionResult(missionId, { ...run, stars });
  const previousBestStars = previous?.stars ?? 0;
  const firstClear = previousBestStars === 0;

  let rewardGranted: UpgradeId | null = null;
  const reward = getMissionReward(missionId);
  if (reward && grantUpgrade(reward)) rewardGranted = reward;

  const after = getCampaignProgress();
  const unlocks = computeUnlocks(before, after);

  const next = getNextMissionInOrder(missionId);
  const nextMissionId = next && isMissionUnlocked(after, next.id) ? next.id : null;
  let finaleGate: MissionClearResult['finaleGate'] = null;
  if (next && next.finale && !nextMissionId) {
    const s = getActStars(after, next.act);
    finaleGate = { actId: next.act, missionId: next.id, have: s.gateStars, need: s.gateNeeded };
  }
  const totalStars = getCampaignStars(after);
  const mission = getMission(missionId);

  return {
    missionId,
    stars,
    previousBestStars,
    record,
    firstClear,
    isNewBest,
    starsGained: record.stars - previousBestStars,
    goals: goals.map((g) => ({ goal: { ...g.goal }, current: g.current, completed: g.completed })),
    rewardGranted,
    rewardNote: firstClear ? mission?.rewardNote ?? null : null,
    unlocks,
    nextMissionId,
    finaleGate,
    totalStars,
    rank: getRank(totalStars),
  };
}
