/**
 * Campaign rules (GAME_DESIGN_DOCUMENT.md §12–13). Pure functions over a `CampaignProgress`
 * snapshot — no DOM, no storage access (see campaignStore.ts for the persisted side).
 */
import type { MissionRecord } from '../core/types';
import type { UpgradeId } from '../core/progression';
import { ACTS, MISSIONS, getActMissions, getMission, type ActId, type MissionDef } from './missions';

/** Stars needed from an act's first five missions to open its finale. */
export const FINALE_STAR_GATE = 8;
/** 30 missions × 3 stars. */
export const MAX_CAMPAIGN_STARS = MISSIONS.length * 3;

/** Snapshot of campaign progress (from the save, or built by tests). */
export interface CampaignProgress {
  missions: Readonly<Record<string, Pick<MissionRecord, 'stars'> | undefined>>;
  upgrades: readonly string[];
}

export const EMPTY_PROGRESS: CampaignProgress = { missions: {}, upgrades: [] };

// ─── Ranks ─────────────────────────────────────────────────────────────────

export type RankId = 'apprentice' | 'driller' | 'blaster' | 'foreman' | 'engineer' | 'master';

export interface RankDef {
  id: RankId;
  name: string;
  minStars: number;
}

export const RANKS: readonly RankDef[] = [
  { id: 'apprentice', name: 'Apprentice', minStars: 0 },
  { id: 'driller', name: 'Driller', minStars: 15 },
  { id: 'blaster', name: 'Blaster', minStars: 35 },
  { id: 'foreman', name: 'Foreman', minStars: 55 },
  { id: 'engineer', name: 'Engineer', minStars: 75 },
  { id: 'master', name: 'Master Demolitionist', minStars: MAX_CAMPAIGN_STARS },
];

export function getRank(totalStars: number): RankDef {
  let rank = RANKS[0];
  for (const r of RANKS) if (totalStars >= r.minStars) rank = r;
  return rank;
}

/** Next rank above the current one (undefined at Master). */
export function getNextRank(totalStars: number): RankDef | undefined {
  return RANKS.find((r) => r.minStars > totalStars);
}

// ─── Stars ─────────────────────────────────────────────────────────────────

export function getMissionStars(p: CampaignProgress, missionId: string): number {
  return Math.max(0, Math.min(3, p.missions[missionId]?.stars ?? 0));
}

export function isMissionCleared(p: CampaignProgress, missionId: string): boolean {
  return getMissionStars(p, missionId) > 0;
}

export function getCampaignStars(p: CampaignProgress): number {
  let total = 0;
  for (const m of MISSIONS) total += getMissionStars(p, m.id);
  return total;
}

export interface ActStars {
  /** Stars over all six missions. */
  earned: number;
  /** 18. */
  max: number;
  /** Stars from missions 1–5 (the finale gate). */
  gateStars: number;
  gateNeeded: number;
  cleared: number;
}

export function getActStars(p: CampaignProgress, actId: ActId): ActStars {
  const list = getActMissions(actId);
  let earned = 0;
  let gateStars = 0;
  let cleared = 0;
  for (const m of list) {
    const s = getMissionStars(p, m.id);
    earned += s;
    if (!m.finale) gateStars += s;
    if (s > 0) cleared++;
  }
  return { earned, max: list.length * 3, gateStars, gateNeeded: FINALE_STAR_GATE, cleared };
}

// ─── Unlocks ───────────────────────────────────────────────────────────────

function actFinale(actId: ActId): MissionDef | undefined {
  return getActMissions(actId).find((m) => m.finale);
}

/** Act 1 is always open; act n+1 opens when act n's finale is cleared. */
export function isActUnlocked(p: CampaignProgress, actId: ActId): boolean {
  const idx = ACTS.findIndex((a) => a.id === actId);
  if (idx <= 0) return idx === 0;
  const prevFinale = actFinale(ACTS[idx - 1].id);
  return prevFinale ? isMissionCleared(p, prevFinale.id) : false;
}

export function isActComplete(p: CampaignProgress, actId: ActId): boolean {
  const finale = actFinale(actId);
  return finale ? isMissionCleared(p, finale.id) : false;
}

export type MissionLockReason = 'act_locked' | 'previous_mission' | 'finale_stars';

export interface MissionLockState {
  unlocked: boolean;
  /** Why it is locked (null when unlocked). */
  reason: MissionLockReason | null;
  /** For `finale_stars`: stars from missions 1–5 so far / needed. */
  gateStars?: number;
  gateNeeded?: number;
  /** For `previous_mission`: the mission to clear first. */
  requiresMissionId?: string;
}

export function getMissionLockState(p: CampaignProgress, missionId: string): MissionLockState {
  const mission = getMission(missionId);
  if (!mission) return { unlocked: false, reason: 'act_locked' };
  if (!isActUnlocked(p, mission.act)) return { unlocked: false, reason: 'act_locked' };
  if (mission.index > 1) {
    const prev = getActMissions(mission.act).find((m) => m.index === mission.index - 1);
    if (prev && !isMissionCleared(p, prev.id)) {
      return { unlocked: false, reason: 'previous_mission', requiresMissionId: prev.id };
    }
  }
  if (mission.finale) {
    const { gateStars } = getActStars(p, mission.act);
    if (gateStars < FINALE_STAR_GATE) {
      return { unlocked: false, reason: 'finale_stars', gateStars, gateNeeded: FINALE_STAR_GATE };
    }
  }
  return { unlocked: true, reason: null };
}

export function isMissionUnlocked(p: CampaignProgress, missionId: string): boolean {
  return getMissionLockState(p, missionId).unlocked;
}

/** The next mission in campaign order (ignores locks); null after a5m6. */
export function getNextMissionInOrder(missionId: string): MissionDef | null {
  const i = MISSIONS.findIndex((m) => m.id === missionId);
  return i >= 0 && i < MISSIONS.length - 1 ? MISSIONS[i + 1] : null;
}

/**
 * Mission to put in front of the player: the first unlocked, uncleared mission in campaign
 * order; otherwise the first unlocked mission still missing stars; otherwise the finale.
 */
export function getRecommendedMission(p: CampaignProgress): MissionDef {
  const unlocked = MISSIONS.filter((m) => isMissionUnlocked(p, m.id));
  return (
    unlocked.find((m) => !isMissionCleared(p, m.id)) ??
    unlocked.find((m) => getMissionStars(p, m.id) < 3) ??
    MISSIONS[MISSIONS.length - 1]
  );
}

// ─── Rewards ───────────────────────────────────────────────────────────────

export function getMissionReward(missionId: string): UpgradeId | null {
  return getMission(missionId)?.reward ?? null;
}

/** The mission whose first clear grants `upgradeId`. */
export function getRewardMission(upgradeId: UpgradeId): MissionDef | undefined {
  return MISSIONS.find((m) => m.reward === upgradeId);
}

// ─── What a clear unlocked ─────────────────────────────────────────────────

export type CampaignUnlock =
  /** A regular mission became playable. */
  | { kind: 'mission'; missionId: string }
  /** An act finale became playable (8★ gate met + mission 5 cleared). */
  | { kind: 'finale'; missionId: string }
  /** A new act opened (its mission 1 is also reported as `mission`). */
  | { kind: 'act'; actId: ActId }
  /** A tool was granted. */
  | { kind: 'tool'; upgradeId: UpgradeId }
  /** A new rank was reached. */
  | { kind: 'rank'; rank: RankDef }
  /** The last finale was cleared for the first time. */
  | { kind: 'campaign_complete' };

/** Everything that `after` has unlocked compared with `before` (for the victory screen). */
export function computeUnlocks(before: CampaignProgress, after: CampaignProgress): CampaignUnlock[] {
  const out: CampaignUnlock[] = [];
  for (const act of ACTS) {
    if (!isActUnlocked(before, act.id) && isActUnlocked(after, act.id)) out.push({ kind: 'act', actId: act.id });
  }
  for (const m of MISSIONS) {
    if (!isMissionUnlocked(before, m.id) && isMissionUnlocked(after, m.id)) {
      out.push(m.finale ? { kind: 'finale', missionId: m.id } : { kind: 'mission', missionId: m.id });
    }
  }
  for (const id of after.upgrades) {
    if (!before.upgrades.includes(id)) out.push({ kind: 'tool', upgradeId: id as UpgradeId });
  }
  const rankBefore = getRank(getCampaignStars(before));
  const rankAfter = getRank(getCampaignStars(after));
  if (rankAfter.minStars > rankBefore.minStars) out.push({ kind: 'rank', rank: rankAfter });
  const last = MISSIONS[MISSIONS.length - 1];
  if (!isMissionCleared(before, last.id) && isMissionCleared(after, last.id)) out.push({ kind: 'campaign_complete' });
  return out;
}

/**
 * Pure model of a mission clear: the progress after recording `stars` for `missionId`
 * (best stars kept) and granting its reward on the first clear.
 */
export function applyClearToProgress(p: CampaignProgress, missionId: string, stars: number): CampaignProgress {
  const prevStars = getMissionStars(p, missionId);
  const missions = { ...p.missions, [missionId]: { ...(p.missions[missionId] ?? {}), stars: Math.max(prevStars, stars) } };
  const reward = getMissionReward(missionId);
  const upgrades = reward && !p.upgrades.includes(reward) ? [...p.upgrades, reward] : [...p.upgrades];
  return { missions, upgrades };
}
