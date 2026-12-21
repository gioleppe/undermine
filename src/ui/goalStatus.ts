import type { GoalProgress } from '../core';

/**
 * Live status of an objective, for the HUD / pause / victory screens (presentation only — the
 * rules live in LevelSession):
 * - `done`    completed.
 * - `failed`  can no longer be met this run (budget / charge limit / par time exceeded, Burst
 *             used, preserve region below target).
 * - `track`   a "stay under / keep above" bonus currently satisfied (awarded on the clear).
 * - `pending` not reached yet.
 */
export type GoalLiveStatus = 'done' | 'failed' | 'track' | 'pending';

export function goalLiveStatus(gp: GoalProgress): GoalLiveStatus {
  if (gp.completed) return 'done';
  const { type, target } = gp.goal;
  const cur = gp.current;
  switch (type) {
    case 'surgical_drill':
    case 'charge_limit':
    case 'speed_shift':
      return cur > target ? 'failed' : 'track';
    case 'no_burst':
      return cur > 0 ? 'failed' : 'track';
    case 'preserve':
      return cur < target ? 'failed' : 'track';
    default:
      return 'pending';
  }
}

function fmtClock(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** Short "achieved vs target" text, e.g. `412 / ≤ 660 drilled`, `91% standing (≥ 85%)`. */
export function goalValueText(gp: GoalProgress): string {
  const cur = Math.round(gp.current);
  const tgt = Math.round(gp.goal.target);
  switch (gp.goal.type) {
    case 'collapse_percent':
      return `${cur}% collapsed`;
    case 'drop_cores':
      return `${cur} / ${tgt} cores`;
    case 'surgical_drill':
      return `${cur} drilled · max ${tgt}`;
    case 'mega_drop':
      return `largest ${cur} · need ${tgt}`;
    case 'speed_shift':
      return `${fmtClock(cur)} · par ${fmtClock(tgt)}`;
    case 'chain_reaction':
      return `${cur} chained · need ${tgt}`;
    case 'charge_limit':
      return `${cur} C4 used · max ${tgt}`;
    case 'preserve':
      return `${cur}% standing · need ${tgt}%`;
    case 'no_burst':
      return cur === 0 ? 'no Burst used' : `${cur} Burst${cur === 1 ? '' : 's'} used`;
    default:
      return `${cur} / ${tgt}`;
  }
}
