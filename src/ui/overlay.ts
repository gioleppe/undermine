import {
  ARCHETYPE_IDS,
  ARCHETYPE_LABELS,
  UPGRADE_DEFS,
  getActiveUpgrades,
  getMissionRecord,
  getSeedRecord,
  getSettings,
  isUpgradeUnlocked,
  parseSeedCode,
  updateSettings,
  type ArchetypeId,
  type GoalDef,
  type GoalProgress,
  type MissionRecord,
  type SaveSettings,
  type UpgradeId,
} from '../core';
import {
  ACTS,
  FINALE_STAR_GATE,
  MAX_CAMPAIGN_STARS,
  describeObjectiveSpec,
  getAct,
  getActMissions,
  getActStars,
  getCampaignProgress,
  getCampaignStars,
  getMission,
  getMissionLockState,
  getMissionStars,
  getNextMissionInOrder,
  getNextRank,
  getRank,
  getRecommendedMission,
  getRewardMission,
  isActComplete,
  isActUnlocked,
  isMissionCleared,
  type ActDef,
  type CampaignProgress,
  type CampaignUnlock,
  type MissionClearResult,
  type MissionDef,
} from '../campaign';
import { generateRandomSeedCode } from './seedControls';
import { pwaController } from './pwa';
import { goalLiveStatus, goalValueText, type GoalLiveStatus } from './goalStatus';

export type OverlayMode = 'hidden' | 'start' | 'pause' | 'victory';

export type StartTab = 'campaign' | 'freeplay' | 'tools';

/** Outcome of a structure-preview request (see GameEngine.requestPreview). */
export interface PreviewResult {
  /**
   * - `ready`: the structure is loaded and the camera orbits it.
   * - `blocked`: a run is in progress on another level; previewing would end it.
   * - `active_run`: the selected level IS the run in progress (shown as the player left it).
   * - `missing`: unknown mission id.
   */
  status: 'ready' | 'blocked' | 'active_run' | 'missing';
  /** A played level was replaced (the "Resume" option is gone). */
  replacedRun: boolean;
}

export interface OverlayCallbacks {
  onResume: () => void;
  /** Free play: load a seed. */
  onStartSeed: (seedCode: string) => void;
  /** Campaign: deploy a mission by id (`a2m3`). */
  onStartMission: (missionId: string) => void;
  /** Retry the current level (same seed / same mission). */
  onRetrySeed: () => void;
  /** Free play: random seed of an archetype. */
  onNextSeed: (archetype?: ArchetypeId) => void;
  onToggleMute: () => void;
  onToggleKnockback: () => void;
  onOpenContracts?: () => void;
  /**
   * Resolved objectives (labels with exact targets) for a mission's generated level, or null
   * if not available. `allowGenerate` false = only return goals that are already known.
   */
  getMissionGoals?: (missionId: string, allowGenerate?: boolean) => GoalDef[] | null;
  /** Live objective progress of the level being played (pause screen). */
  getLiveGoals?: () => GoalProgress[] | null;
  /**
   * Load `missionId`'s structure behind the start screen and orbit it (null = orbit whatever
   * is loaded). `force` = the player agreed to abandon the run in progress.
   */
  onPreviewMission?: (missionId: string | null, force?: boolean) => PreviewResult;
  /** Free Play tab: load a free-play seed behind the start screen and orbit it. */
  onPreviewSeed?: (seedCode: string, force?: boolean) => PreviewResult;
}

export interface VictoryStats {
  seedCode: string;
  /** Campaign mission id (undefined in free play). */
  missionId?: string;
  stars: number;
  elapsedSeconds: number;
  drilledCount: number;
  largestDrop: number;
  collapsedRatio: number;
  chargesUsed: number;
  isNewBest: boolean;
  /** Goal breakdown at the moment the primary completed. */
  goals: GoalProgress[];
  /** Campaign clear payload (reward, unlocks, next mission…). Undefined in free play. */
  campaign?: MissionClearResult;
  /** The mission's best record before this run (for "new best" call-outs). */
  previousRecord?: MissionRecord;
}

const OVERLAY_STYLE_ID = 'undermine-overlay-style';

const OVERLAY_CSS = `
#overlay {
  font-family: ui-monospace, SFMono-Regular, 'Cascadia Mono', 'Segoe UI Mono', Menlo, Consolas, monospace;
  color: #f3f4f6;
  pointer-events: none;
  --um-amber: #f59e0b;
  --um-amber-hi: #fbbf24;
  --um-steel: #8fb4d6;
  --um-green: #4ade80;
  --um-red: #f87171;
  --um-line: rgba(156, 163, 175, 0.26);
  --um-panel: #14171c;
  --um-panel-2: #0e1115;
}

#overlay.is-active {
  pointer-events: auto;
}

#overlay button {
  font-family: inherit;
}

#overlay button:focus-visible,
#overlay input:focus-visible,
#overlay select:focus-visible {
  outline: 2px solid var(--um-amber-hi);
  outline-offset: 1px;
}

.um-overlay-backdrop {
  position: fixed;
  inset: 0;
  display: flex;
  align-items: flex-start;
  justify-content: center;
  overflow-y: auto;
  padding: 20px;
  background: radial-gradient(circle at center, rgba(16, 19, 24, 0.72), rgba(8, 10, 13, 0.9));
  backdrop-filter: blur(4px);
  touch-action: pan-y;
}

.um-overlay-backdrop.is-hidden {
  display: none;
}

/* The campaign shell leaves the 3D preview visible: no blur, no tint over the stage. */
.um-overlay-backdrop.is-shell {
  padding: 0 !important;
  display: block;
  overflow: hidden !important;
  background: none;
  backdrop-filter: none;
}

/* ─── Generic panel (pause / victory) ─────────────────────────────────────── */

.um-panel {
  width: 100%;
  max-width: 560px;
  margin: auto 0;
  background: var(--um-panel);
  border: 1px solid rgba(156, 163, 175, 0.35);
  border-top: 4px solid var(--um-amber);
  box-shadow: 0 24px 60px rgba(0, 0, 0, 0.65);
  padding: 20px 24px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.um-panel-wide {
  max-width: 660px;
}

.um-panel-wide.has-side {
  max-width: 940px;
}

.um-v-body {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 14px;
}

.um-v-col {
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
}

@media (min-width: 900px) {
  .um-panel-wide.has-side .um-v-body {
    grid-template-columns: minmax(0, 1.1fr) minmax(0, 1fr);
    align-items: start;
  }
}

.um-panel-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.um-kicker {
  font-size: 11px;
  font-weight: 800;
  letter-spacing: 0.2em;
  text-transform: uppercase;
  color: var(--um-amber);
}

.um-title {
  margin: 0;
  font-size: 32px;
  font-weight: 900;
  letter-spacing: 0.16em;
  line-height: 1;
  color: #f9fafb;
}

.um-title-sm {
  font-size: 24px;
  margin-top: 6px;
}

.um-tagline {
  margin: 6px 0 0;
  font-size: 12px;
  letter-spacing: 0.06em;
  color: #9ca3af;
}

.um-chip-stars {
  flex-shrink: 0;
  padding: 6px 10px;
  font-size: 12px;
  font-weight: 700;
  color: var(--um-amber-hi);
  background: rgba(245, 158, 11, 0.1);
  border: 1px solid rgba(245, 158, 11, 0.45);
  letter-spacing: 0.06em;
  white-space: nowrap;
}

.um-section {
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.um-section-label {
  font-size: 10px;
  font-weight: 800;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: #9ca3af;
  display: flex;
  align-items: center;
  gap: 8px;
}

.um-section-label::after {
  content: '';
  flex: 1;
  height: 1px;
  background: var(--um-line);
}

.um-section-label .um-sl-right {
  order: 2;
  color: var(--um-amber-hi);
  letter-spacing: 0.08em;
}

/* ─── Buttons & inputs ─────────────────────────────────────────────────────── */

.um-btn {
  appearance: none;
  cursor: pointer;
  touch-action: manipulation;
  min-height: 42px;
  padding: 10px 14px;
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  background: #232931;
  color: #f3f4f6;
  border: 1px solid rgba(156, 163, 175, 0.35);
  transition: background 100ms ease, border-color 100ms ease, transform 60ms ease;
}

.um-btn:hover:not(:disabled) {
  background: #2c343e;
  border-color: #d1d5db;
}

.um-btn:active:not(:disabled) {
  transform: translateY(1px);
}

.um-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.um-btn-primary {
  padding: 12px 18px;
  font-size: 13px;
  font-weight: 800;
  letter-spacing: 0.14em;
  background: var(--um-amber);
  color: #111317;
  border: 1px solid var(--um-amber-hi);
}

.um-btn-primary:hover:not(:disabled) {
  background: var(--um-amber-hi);
  border-color: #fde68a;
}

.um-btn-primary:disabled {
  background: #3a3325;
  color: #d6c7a1;
  border-color: rgba(245, 158, 11, 0.35);
  opacity: 1;
}

.um-btn-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}

.um-btn-grid-3 {
  grid-template-columns: repeat(3, minmax(0, 1fr));
}

.um-btn-span {
  grid-column: 1 / -1;
}

.um-seed-row {
  display: flex;
  gap: 8px;
}

.um-seed-input {
  flex: 1;
  min-width: 0;
  min-height: 42px;
  padding: 9px 12px;
  font-family: inherit;
  font-size: 13px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: #f9fafb;
  background: #0d0f12;
  border: 1px solid rgba(156, 163, 175, 0.35);
  outline: none;
  user-select: text;
  -webkit-user-select: text;
}

.um-seed-input:focus {
  border-color: var(--um-amber);
}

.um-arch-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 6px;
}

.um-arch-btn {
  appearance: none;
  cursor: pointer;
  touch-action: manipulation;
  min-height: 42px;
  padding: 7px 8px;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  justify-content: center;
  gap: 2px;
  text-align: left;
  font-size: 12px;
  font-weight: 800;
  letter-spacing: 0.05em;
  background: #1a1f26;
  color: #e5e7eb;
  border: 1px solid rgba(156, 163, 175, 0.26);
}

.um-arch-btn small {
  font-size: 9px;
  font-weight: 700;
  letter-spacing: 0.12em;
  color: #6b7280;
}

.um-arch-btn:hover {
  background: #232a33;
  border-color: rgba(245, 158, 11, 0.6);
}

.um-arch-btn.is-selected {
  background: rgba(245, 158, 11, 0.16);
  border-color: var(--um-amber);
  color: #fef3c7;
}

.um-arch-btn.is-selected small {
  color: var(--um-amber-hi);
}

.um-settings-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.um-toggle-btn {
  flex: 1 1 auto;
  min-width: 0;
  white-space: nowrap;
  min-height: 42px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 12px;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  cursor: pointer;
  touch-action: manipulation;
  background: #1b2026;
  color: #d1d5db;
  border: 1px solid rgba(156, 163, 175, 0.25);
}

.um-toggle-btn.is-on {
  border-color: rgba(245, 158, 11, 0.65);
}

.um-toggle-state {
  font-size: 10px;
  font-weight: 800;
  padding: 3px 7px;
  background: #2b313a;
  color: #9ca3af;
  letter-spacing: 0.1em;
}

.um-toggle-btn.is-on .um-toggle-state {
  background: var(--um-amber);
  color: #111317;
}

.um-install-row {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.um-btn-install {
  background: #18222e;
  border-color: rgba(56, 189, 248, 0.5);
  color: #e0f2fe;
}

.um-install-hint {
  font-size: 11px;
  line-height: 1.45;
  color: #bae6fd;
  padding: 8px 10px;
  background: rgba(14, 116, 144, 0.18);
  border: 1px solid rgba(56, 189, 248, 0.35);
}

.um-footer-note {
  font-size: 10px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: #6b7280;
  text-align: center;
}

/* ─── Shared bits: stars, tags, objectives, stats ─────────────────────────── */

.um-stars {
  color: var(--um-amber);
  letter-spacing: 0.04em;
  white-space: nowrap;
}

.um-stars .um-star-off {
  color: #3f4652;
}

.um-tag {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 6px;
  font-size: 9px;
  font-weight: 800;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  white-space: nowrap;
  color: #d1d5db;
  background: rgba(55, 65, 81, 0.55);
  border: 1px solid rgba(156, 163, 175, 0.3);
}

.um-tag-amber {
  color: #fde68a;
  background: rgba(245, 158, 11, 0.14);
  border-color: rgba(245, 158, 11, 0.55);
}

.um-tag-steel {
  color: #dbeafe;
  background: rgba(143, 180, 214, 0.16);
  border-color: rgba(143, 180, 214, 0.6);
}

.um-tag-steel-strong {
  color: #0b1724;
  background: var(--um-steel);
  border-color: #b9d3ea;
}

.um-tag-green {
  color: #bbf7d0;
  background: rgba(34, 197, 94, 0.14);
  border-color: rgba(74, 222, 128, 0.55);
}

.um-tag-red {
  color: #fecaca;
  background: rgba(153, 27, 27, 0.4);
  border-color: rgba(248, 113, 113, 0.55);
}

.um-lock-ico {
  display: inline-block;
  width: 9px;
  height: 10px;
  flex-shrink: 0;
  vertical-align: -1px;
}

.um-obj-list {
  display: flex;
  flex-direction: column;
  border: 1px solid var(--um-line);
  background: var(--um-panel-2);
}

.um-obj {
  display: grid;
  grid-template-columns: 44px minmax(0, 1fr) auto;
  align-items: center;
  gap: 10px;
  padding: 8px 10px;
  font-size: 12px;
  line-height: 1.35;
  color: #e5e7eb;
}

.um-obj + .um-obj {
  border-top: 1px solid rgba(156, 163, 175, 0.14);
}

.um-obj-tier {
  font-size: 11px;
  color: var(--um-amber);
  letter-spacing: -0.5px;
  white-space: nowrap;
}

.um-obj-kind {
  display: block;
  font-size: 9px;
  font-weight: 800;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: #6b7280;
  margin-bottom: 1px;
}

.um-obj-val {
  display: block;
  font-size: 10px;
  color: #9ca3af;
  margin-top: 1px;
  font-variant-numeric: tabular-nums;
}

.um-obj-state {
  font-size: 10px;
  font-weight: 800;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  white-space: nowrap;
  color: #9ca3af;
}

.um-obj.is-done .um-obj-state { color: var(--um-green); }
.um-obj.is-failed .um-obj-state { color: var(--um-red); }
.um-obj.is-failed .um-obj-tier { color: #6b2a2a; }
.um-obj.is-track .um-obj-state { color: #86efac; }
.um-obj.is-done .um-obj-val { color: #bbf7d0; }
.um-obj.is-failed .um-obj-val { color: #fca5a5; }

.um-stat-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 1px;
  background: rgba(156, 163, 175, 0.16);
  border: 1px solid var(--um-line);
}

.um-stat {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 8px 10px;
  background: var(--um-panel-2);
  min-width: 0;
}

.um-stat-label {
  font-size: 9px;
  font-weight: 700;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: #9ca3af;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.um-stat-val {
  font-size: 14px;
  font-weight: 800;
  font-variant-numeric: tabular-nums;
  color: #f9fafb;
  white-space: nowrap;
}

.um-stat-val.is-best {
  color: var(--um-green);
}

.um-callout {
  padding: 9px 12px;
  font-size: 12px;
  line-height: 1.5;
  color: #fde68a;
  background: rgba(245, 158, 11, 0.07);
  border-left: 3px solid var(--um-amber);
}

.um-callout b {
  font-size: 10px;
  letter-spacing: 0.16em;
  color: var(--um-amber);
  margin-right: 6px;
}

/* ─── Campaign shell (start screen) ───────────────────────────────────────── */

.um-shell {
  position: absolute;
  inset: 0;
  display: flex;
}

.um-stage {
  position: relative;
  flex: 1;
  min-width: 0;
  pointer-events: none;
}

.um-stage::before,
.um-stage::after {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  pointer-events: none;
}

.um-stage::before {
  top: 0;
  height: 150px;
  background: linear-gradient(rgba(9, 11, 14, 0.82), rgba(9, 11, 14, 0));
}

.um-stage::after {
  bottom: 0;
  height: 190px;
  background: linear-gradient(rgba(9, 11, 14, 0), rgba(9, 11, 14, 0.85));
}

.um-preview-window {
  position: absolute;
  left: 24px;
  right: 24px;
  top: 96px;
  bottom: 120px;
}

.um-brand {
  position: absolute;
  top: 26px;
  left: 30px;
  z-index: 1;
}

.um-logo {
  margin: 0;
  font-size: 34px;
  font-weight: 900;
  letter-spacing: 0.2em;
  line-height: 1;
  color: #f9fafb;
  text-shadow: 0 2px 12px rgba(0, 0, 0, 0.5);
}

.um-logo span {
  color: var(--um-amber);
}

.um-brand-tag {
  margin: 7px 0 0;
  font-size: 11px;
  letter-spacing: 0.08em;
  color: #cbd5e1;
  text-shadow: 0 1px 6px rgba(0, 0, 0, 0.7);
}

.um-brand-tag .um-ver {
  color: #9ca3af;
}

.um-caption {
  position: absolute;
  left: 30px;
  right: 30px;
  bottom: 26px;
  z-index: 1;
  display: flex;
  flex-direction: column;
  gap: 8px;
  pointer-events: auto;
}

.um-cap-kicker {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 10px;
  font-weight: 800;
  letter-spacing: 0.2em;
  color: #cbd5e1;
  text-transform: uppercase;
}

.um-live-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #ef4444;
  box-shadow: 0 0 8px rgba(239, 68, 68, 0.8);
}

.um-cap-title {
  font-size: 22px;
  font-weight: 900;
  letter-spacing: 0.1em;
  color: #f9fafb;
  text-shadow: 0 2px 10px rgba(0, 0, 0, 0.6);
}

.um-cap-title small {
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.08em;
  color: #9ca3af;
  margin-left: 8px;
}

.um-legend {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 14px;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: #d1d5db;
}

.um-legend span {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.um-sw {
  width: 12px;
  height: 12px;
  display: inline-block;
  border: 1px solid rgba(0, 0, 0, 0.4);
}

.um-sw-steel { background: linear-gradient(#a9c6e0 0 45%, #6f8fae 45% 55%, #93b6d6 55%); }
.um-sw-key { background: #f59e0b; }
.um-sw-sand { background: #d2a872; }
.um-sw-preserve { background: transparent; border: 2px solid #4ade80; }

.um-cap-note {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  font-size: 11px;
  color: #e5e7eb;
  padding: 8px 10px;
  background: rgba(14, 17, 21, 0.85);
  border: 1px solid var(--um-line);
  border-left: 3px solid var(--um-amber);
  max-width: 560px;
}

.um-cap-note .um-btn {
  min-height: 34px;
  padding: 6px 10px;
  font-size: 10px;
}

.um-keys {
  font-size: 10px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: #6b7280;
}

/* Dock */
.um-dock {
  position: relative;
  width: min(660px, 52vw);
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  min-height: 0;
  height: 100%;
  background: rgba(17, 20, 24, 0.97);
  border-left: 1px solid rgba(156, 163, 175, 0.3);
  box-shadow: -20px 0 50px rgba(0, 0, 0, 0.45);
}

.um-dock::before {
  content: '';
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  height: 3px;
  background: var(--um-amber);
}

.um-dock-head {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 16px 18px 12px;
  border-bottom: 1px solid var(--um-line);
}

.um-dock-top {
  display: flex;
  align-items: center;
  gap: 12px;
}

.um-mini-logo {
  display: none;
  font-size: 15px;
  font-weight: 900;
  letter-spacing: 0.18em;
  color: #f9fafb;
}

.um-rank {
  flex: 1;
  min-width: 0;
  display: grid;
  grid-template-columns: auto 1fr auto;
  align-items: center;
  column-gap: 10px;
  row-gap: 5px;
}

.um-rank-badge {
  grid-row: span 2;
  width: 34px;
  height: 34px;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 16px;
  color: #111317;
  background: var(--um-amber);
  clip-path: polygon(50% 0, 100% 25%, 100% 75%, 50% 100%, 0 75%, 0 25%);
}

.um-rank-name {
  font-size: 13px;
  font-weight: 900;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: #f9fafb;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.um-rank-stars {
  font-size: 13px;
  font-weight: 800;
  color: var(--um-amber-hi);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.um-rank-stars small {
  color: #6b7280;
  font-weight: 700;
}

.um-rank-bar {
  grid-column: 2 / 4;
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 9px;
  font-weight: 700;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: #9ca3af;
  white-space: nowrap;
}

.um-bar {
  flex: 1;
  height: 4px;
  background: #2a3038;
  overflow: hidden;
  min-width: 40px;
}

.um-bar > i {
  display: block;
  height: 100%;
  background: var(--um-amber);
}

.um-tabs {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 0;
  border: 1px solid var(--um-line);
}

.um-tab-btn {
  min-height: 40px;
  padding: 8px 6px;
  font-size: 11px;
  font-weight: 800;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  cursor: pointer;
  touch-action: manipulation;
  background: #12151a;
  color: #9ca3af;
  border: none;
  border-right: 1px solid var(--um-line);
}

.um-tab-btn:last-child {
  border-right: none;
}

.um-tab-btn:hover {
  color: #e5e7eb;
}

.um-tab-btn.is-active {
  background: rgba(245, 158, 11, 0.14);
  color: var(--um-amber-hi);
  box-shadow: inset 0 -2px 0 var(--um-amber);
}

.um-tab-btn small {
  color: #6b7280;
  font-weight: 700;
  letter-spacing: 0.06em;
}

.um-dock-body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.um-scroll {
  overflow-y: auto;
  overscroll-behavior: contain;
  touch-action: pan-y;
  -webkit-overflow-scrolling: touch;
  scrollbar-width: thin;
  scrollbar-color: #3a414b transparent;
}

.um-pad {
  padding: 14px 18px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

/* Act selector */
.um-acts {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 5px;
  padding: 12px 18px 0;
}

.um-act {
  position: relative;
  min-height: 58px;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  justify-content: space-between;
  gap: 3px;
  padding: 6px 8px 7px;
  text-align: left;
  cursor: pointer;
  touch-action: manipulation;
  background: #171b21;
  color: #d1d5db;
  border: 1px solid rgba(156, 163, 175, 0.22);
  min-width: 0;
}

.um-act:hover {
  border-color: rgba(245, 158, 11, 0.55);
}

.um-act-num {
  font-size: 15px;
  font-weight: 900;
  letter-spacing: 0.08em;
  color: #f9fafb;
  line-height: 1;
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
}

.um-act-name {
  font-size: 9px;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: #9ca3af;
  width: 100%;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.um-act-meter {
  width: 100%;
  height: 3px;
  background: #2a3038;
}

.um-act-meter > i {
  display: block;
  height: 100%;
  background: var(--um-amber);
}

.um-act-stars {
  margin-left: auto;
  font-size: 10px;
  font-weight: 800;
  color: var(--um-amber-hi);
  letter-spacing: 0.02em;
}

.um-act.is-selected {
  background: rgba(245, 158, 11, 0.13);
  border-color: var(--um-amber);
}

.um-act.is-selected::after {
  content: '';
  position: absolute;
  left: 50%;
  bottom: -7px;
  width: 10px;
  height: 10px;
  background: #1e1b14;
  border-right: 1px solid var(--um-amber);
  border-bottom: 1px solid var(--um-amber);
  transform: translateX(-50%) rotate(45deg);
}

.um-act.is-locked {
  background: #121519;
  color: #6b7280;
}

.um-act.is-locked .um-act-num {
  color: #6b7280;
}

.um-act.is-locked .um-act-stars {
  color: #6b7280;
}

.um-act.is-complete .um-act-num::after {
  content: '✓';
  font-size: 11px;
  color: var(--um-green);
}

/* Act banner */
.um-act-banner {
  margin: 12px 18px 0;
  padding: 10px 12px;
  background: linear-gradient(90deg, rgba(245, 158, 11, 0.09), rgba(245, 158, 11, 0.02));
  border: 1px solid rgba(245, 158, 11, 0.28);
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 4px 14px;
  align-items: start;
}

.um-act-banner.is-locked {
  background: #121519;
  border-color: var(--um-line);
}

.um-ab-title {
  font-size: 13px;
  font-weight: 900;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: #f9fafb;
}

.um-ab-title em {
  font-style: normal;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: none;
  color: var(--um-amber-hi);
  margin-left: 8px;
}

.um-ab-site {
  grid-column: 1;
  font-size: 11px;
  line-height: 1.45;
  color: #9ca3af;
}

.um-ab-side {
  grid-row: 1 / span 2;
  grid-column: 2;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 5px;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: #9ca3af;
  white-space: nowrap;
}

.um-ab-side .um-ab-stars {
  font-size: 14px;
  font-weight: 900;
  color: var(--um-amber-hi);
  letter-spacing: 0.02em;
}

.um-gate {
  display: flex;
  align-items: center;
  gap: 4px;
}

.um-gate i {
  width: 6px;
  height: 9px;
  background: #2f3640;
}

.um-gate i.on {
  background: var(--um-amber);
}

.um-ab-lock {
  grid-column: 1 / -1;
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 11px;
  font-weight: 700;
  color: var(--um-amber-hi);
}

/* Columns */
.um-camp-cols {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: 236px minmax(0, 1fr);
  margin-top: 12px;
  border-top: 1px solid var(--um-line);
}

.um-mlist {
  border-right: 1px solid var(--um-line);
  padding: 8px 8px 12px 18px;
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.um-mrow {
  position: relative;
  min-height: 52px;
  display: grid;
  grid-template-columns: 26px minmax(0, 1fr);
  column-gap: 8px;
  align-items: center;
  padding: 7px 9px 7px 8px;
  text-align: left;
  cursor: pointer;
  touch-action: manipulation;
  background: #171b21;
  color: #e5e7eb;
  border: 1px solid rgba(156, 163, 175, 0.2);
  border-left: 3px solid #2f3640;
}

.um-mrow:hover {
  border-color: rgba(245, 158, 11, 0.55);
}

.um-mrow.is-cleared {
  border-left-color: rgba(74, 222, 128, 0.75);
}

.um-mrow.is-next {
  border-left-color: var(--um-amber);
}

.um-mrow.is-selected {
  background: rgba(245, 158, 11, 0.14);
  border-color: var(--um-amber);
}

.um-mrow.is-locked {
  background: #121519;
  color: #6b7280;
}

.um-mrow.is-finale {
  background: linear-gradient(90deg, rgba(245, 158, 11, 0.1), #171b21 70%);
  border-color: rgba(245, 158, 11, 0.4);
}

.um-mrow.is-finale.is-locked {
  background: linear-gradient(90deg, rgba(245, 158, 11, 0.05), #121519 70%);
}

.um-mrow.is-finale.is-selected {
  background: rgba(245, 158, 11, 0.18);
  border-color: var(--um-amber);
}

.um-mnum {
  grid-row: span 2;
  font-size: 15px;
  font-weight: 900;
  color: #6b7280;
  text-align: center;
  font-variant-numeric: tabular-nums;
}

.um-mrow.is-selected .um-mnum,
.um-mrow.is-finale .um-mnum {
  color: var(--um-amber-hi);
}

.um-mtitle {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  font-size: 12px;
  font-weight: 800;
  letter-spacing: 0.03em;
  color: #f3f4f6;
}

.um-mrow.is-locked .um-mtitle {
  color: #9ca3af;
}

.um-mtitle .um-mname {
  flex: 1;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.um-mtitle .um-stars {
  font-size: 11px;
}

.um-msub {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  margin-top: 3px;
  font-size: 10px;
  color: #8b93a1;
  white-space: nowrap;
  overflow: hidden;
}

.um-msub .um-mstruct {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}

.um-msub .um-tag {
  padding: 1px 4px;
  font-size: 8px;
}

.um-mlock {
  color: var(--um-amber-hi);
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}

.um-mlock span {
  overflow: hidden;
  text-overflow: ellipsis;
}

/* Mission detail */
.um-detail {
  padding: 14px 18px 18px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.um-d-head {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.um-d-title {
  margin: 0;
  font-size: 25px;
  font-weight: 900;
  letter-spacing: 0.1em;
  line-height: 1.05;
  text-transform: uppercase;
  color: #f9fafb;
}

.um-d-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.um-d-brief {
  margin: 0;
  font-size: 12px;
  line-height: 1.6;
  color: #e5e7eb;
}

.um-d-lock {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  font-size: 11px;
  font-weight: 700;
  color: #fde68a;
  background: rgba(245, 158, 11, 0.08);
  border: 1px dashed rgba(245, 158, 11, 0.5);
}

.um-loadout {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.um-tool {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 30px;
  padding: 5px 9px;
  font-size: 11px;
  font-weight: 800;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: #e5e7eb;
  background: #1a1f26;
  border: 1px solid rgba(156, 163, 175, 0.3);
}

.um-tool b {
  color: var(--um-amber-hi);
}

.um-tool kbd {
  font-family: inherit;
  font-size: 9px;
  color: #9ca3af;
  padding: 0 4px;
  border: 1px solid rgba(156, 163, 175, 0.35);
}

.um-tool.is-c4 {
  border-color: rgba(245, 158, 11, 0.55);
  background: rgba(245, 158, 11, 0.08);
}

.um-tool.is-none {
  color: #6b7280;
  border-style: dashed;
}

.um-mods {
  font-size: 10px;
  color: #8b93a1;
  letter-spacing: 0.04em;
}

.um-reward {
  display: grid;
  grid-template-columns: 38px minmax(0, 1fr) auto;
  gap: 10px;
  align-items: center;
  padding: 9px 11px;
  background: linear-gradient(90deg, rgba(245, 158, 11, 0.12), rgba(245, 158, 11, 0.03));
  border: 1px solid rgba(245, 158, 11, 0.45);
}

.um-reward.is-earned {
  background: #15191f;
  border-color: rgba(74, 222, 128, 0.35);
}

.um-glyph {
  width: 38px;
  height: 38px;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 12px;
  font-weight: 900;
  letter-spacing: 0.04em;
  color: #111317;
  background: var(--um-amber);
  clip-path: polygon(8px 0, 100% 0, 100% calc(100% - 8px), calc(100% - 8px) 100%, 0 100%, 0 8px);
}

.um-glyph.is-off {
  background: #3a414b;
  color: #9ca3af;
}

.um-reward-name {
  font-size: 12px;
  font-weight: 900;
  letter-spacing: 0.06em;
  color: #fef3c7;
}

.um-reward-desc {
  font-size: 10px;
  line-height: 1.4;
  color: #b8bec8;
  margin-top: 2px;
}

/* Deploy bar */
.um-deploy {
  display: flex;
  gap: 8px;
  padding: 12px 18px 14px;
  border-top: 1px solid var(--um-line);
  background: #111418;
}

.um-deploy .um-btn-primary {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 50px;
  text-align: left;
}

.um-deploy .um-btn-primary small {
  display: block;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.1em;
  opacity: 0.75;
  margin-top: 2px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.um-deploy .um-btn-primary .um-go {
  font-size: 18px;
}

.um-deploy .um-btn-primary > span:first-child {
  min-width: 0;
}

.um-deploy .um-btn-resume {
  flex: 0 0 auto;
  min-width: 128px;
}

/* Tools tab */
.um-tool-card {
  display: grid;
  grid-template-columns: 38px minmax(0, 1fr) auto;
  gap: 12px;
  align-items: center;
  padding: 10px 12px;
  background: #171b21;
  border: 1px solid rgba(156, 163, 175, 0.22);
}

.um-tool-card.is-owned {
  border-color: rgba(245, 158, 11, 0.45);
}

.um-tool-card.is-locked {
  background: #121519;
}

.um-tool-card.is-locked .um-tc-name {
  color: #9ca3af;
}

.um-tc-name {
  font-size: 13px;
  font-weight: 900;
  letter-spacing: 0.06em;
  color: #f9fafb;
}

.um-tc-desc {
  font-size: 11px;
  line-height: 1.45;
  color: #c3c8d0;
  margin-top: 3px;
}

.um-tc-use {
  font-size: 10px;
  color: #8b93a1;
  margin-top: 3px;
}

.um-tc-src {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 6px;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.06em;
  color: #9ca3af;
}

.um-switch {
  min-width: 64px;
  min-height: 40px;
  padding: 6px 10px;
  font-size: 11px;
  font-weight: 900;
  letter-spacing: 0.12em;
  cursor: pointer;
  touch-action: manipulation;
  color: #9ca3af;
  background: #232931;
  border: 1px solid rgba(156, 163, 175, 0.35);
}

.um-switch.is-on {
  color: #111317;
  background: var(--um-amber);
  border-color: var(--um-amber-hi);
}

/* Victory */
.um-v-head {
  text-align: center;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 5px;
}

.um-v-headline {
  margin: 0;
  font-size: 30px;
  font-weight: 900;
  letter-spacing: 0.16em;
  line-height: 1.05;
  color: #f9fafb;
}

.um-v-headline.is-big {
  color: var(--um-amber-hi);
  text-shadow: 0 0 26px rgba(245, 158, 11, 0.45);
}

.um-v-badges {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 6px;
}

.um-stars-row {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 14px;
  padding: 2px 0 0;
}

.um-victory-star {
  font-size: 38px;
  line-height: 1;
  color: #2f3640;
}

.um-victory-star.is-lit {
  color: var(--um-amber);
  text-shadow: 0 0 18px rgba(245, 158, 11, 0.7);
  animation: um-star-pop 420ms cubic-bezier(0.2, 1.35, 0.4, 1) both;
}

.um-victory-star:nth-child(2).is-lit { animation-delay: 140ms; }
.um-victory-star:nth-child(3).is-lit { animation-delay: 280ms; }

@keyframes um-star-pop {
  0% { opacity: 0; transform: scale(0.35) rotate(-18deg); }
  100% { opacity: 1; transform: scale(1) rotate(0deg); }
}

.um-v-total {
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: #9ca3af;
}

.um-v-total b {
  color: var(--um-amber-hi);
}

.um-newtool {
  display: grid;
  grid-template-columns: 46px minmax(0, 1fr);
  gap: 12px;
  align-items: center;
  padding: 12px 14px;
  background: linear-gradient(90deg, rgba(245, 158, 11, 0.2), rgba(245, 158, 11, 0.04));
  border: 1px solid var(--um-amber);
  box-shadow: 0 0 24px rgba(245, 158, 11, 0.15);
}

.um-newtool .um-glyph {
  width: 46px;
  height: 46px;
  font-size: 14px;
}

.um-newtool-kicker {
  font-size: 10px;
  font-weight: 900;
  letter-spacing: 0.2em;
  color: var(--um-amber);
}

.um-newtool-name {
  font-size: 16px;
  font-weight: 900;
  letter-spacing: 0.06em;
  color: #fef3c7;
  margin-top: 2px;
}

.um-newtool-desc {
  font-size: 11px;
  line-height: 1.45;
  color: #e5e7eb;
  margin-top: 3px;
}

.um-newtool-use {
  font-size: 10px;
  color: var(--um-amber-hi);
  margin-top: 3px;
  letter-spacing: 0.04em;
}

.um-unlocks {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.um-unlock {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 7px 10px;
  font-size: 12px;
  font-weight: 700;
  color: #f3f4f6;
  background: #171b21;
  border: 1px solid rgba(156, 163, 175, 0.24);
  border-left: 3px solid var(--um-amber);
}

.um-unlock .um-tag {
  flex-shrink: 0;
}

.um-unlock.is-gate {
  border-left-color: #6b7280;
  color: #d1d5db;
  font-weight: 600;
  font-size: 11px;
  line-height: 1.45;
}

.um-bests {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

@media (prefers-reduced-motion: reduce) {
  .um-victory-star.is-lit {
    animation: none;
  }
}

/* ─── Responsive ───────────────────────────────────────────────────────────── */

@media (max-width: 1180px) {
  .um-keys {
    display: none;
  }
  .um-dock {
    width: min(620px, 56vw);
  }
  .um-camp-cols {
    grid-template-columns: 210px minmax(0, 1fr);
  }
}

/* Small / short viewports (landscape phones, small tablets): the dock takes the screen and
   the 3D preview is dropped (still loaded, just not shown). */
@media (max-width: 900px), (max-height: 540px) {
  .um-stage {
    display: none;
  }
  .um-dock {
    width: 100%;
    border-left: none;
    box-shadow: none;
    background: #111418;
  }
  .um-mini-logo {
    display: block;
  }
  .um-dock-head {
    padding: 8px 12px 8px;
    gap: 7px;
  }
  .um-dock-top {
    gap: 10px;
  }
  .um-rank-badge {
    width: 26px;
    height: 26px;
    font-size: 12px;
  }
  .um-rank {
    row-gap: 3px;
  }
  .um-tabs {
    order: -1;
  }
  .um-acts {
    display: flex;
    gap: 5px;
    padding: 8px 12px 0;
    overflow-x: auto;
    touch-action: pan-x;
    scrollbar-width: none;
  }
  .um-act {
    flex: 0 0 118px;
    min-height: 48px;
  }
  .um-act-banner {
    margin: 9px 12px 0;
    padding: 7px 10px;
  }
  .um-ab-site {
    display: none;
  }
  .um-camp-cols {
    margin-top: 9px;
    grid-template-columns: 200px minmax(0, 1fr);
  }
  .um-mlist {
    padding: 6px 6px 10px 12px;
  }
  .um-detail {
    padding: 10px 12px 14px;
    gap: 11px;
  }
  .um-d-title {
    font-size: 19px;
  }
  .um-pad {
    padding: 10px 12px;
    gap: 12px;
  }
  .um-deploy {
    padding: 7px 12px 8px;
  }
  .um-deploy .um-btn-primary {
    min-height: 44px;
    padding: 6px 14px;
  }
  .um-panel {
    padding: 14px 16px;
  }
  .um-stat-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-height: 540px) {
  .um-actions-sticky {
    position: sticky;
    bottom: -14px;
    margin: 0 -16px -14px;
    padding: 8px 16px 10px;
    background: linear-gradient(rgba(20, 23, 28, 0.85), #14171c 30%);
    border-top: 1px solid var(--um-line);
    z-index: 2;
  }
  .um-panel-wide .um-v-headline {
    font-size: 22px;
  }
  .um-victory-star {
    font-size: 26px;
  }
  .um-title-sm {
    font-size: 19px;
  }
  .um-obj {
    padding: 6px 9px;
  }
  .um-dock-head {
    flex-direction: row;
    align-items: center;
  }
  .um-dock-top {
    flex: 1;
    min-width: 0;
  }
  .um-tabs {
    order: 2;
    flex: 0 0 auto;
    width: 330px;
  }
  .um-tab-btn {
    min-height: 40px;
    font-size: 10px;
    letter-spacing: 0.08em;
  }
  .um-act-banner {
    display: none;
  }
  .um-acts .um-act.is-selected::after {
    display: none;
  }
  .um-rank-bar {
    display: none;
  }
}

@media (max-height: 540px) and (min-width: 600px) {
  .um-arch-grid {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }
}

@media (max-width: 720px) {
  .um-mini-logo {
    display: none;
  }
}

@media (max-width: 620px) {
  .um-camp-cols {
    grid-template-columns: minmax(0, 1fr);
    overflow-y: auto;
  }
  .um-mlist,
  .um-detail {
    overflow: visible;
  }
  .um-mlist {
    border-right: none;
    border-bottom: 1px solid var(--um-line);
  }
  .um-arch-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .um-tabs {
    width: auto;
  }
}
`;

const ROMAN = ['0', 'I', 'II', 'III', 'IV', 'V', 'VI'];

const LOCK_SVG =
  '<svg class="um-lock-ico" viewBox="0 0 9 10" aria-hidden="true"><path fill="currentColor" d="M2 4V3a2.5 2.5 0 0 1 5 0v1h1v6H1V4h1zm1.2 0h2.6V3a1.3 1.3 0 0 0-2.6 0v1z"/></svg>';

/** Two-letter stencil glyph per tool (no icon assets). */
const TOOL_GLYPH: Record<UpgradeId, string> = {
  carbideBit: 'CB',
  structuralScanner: 'SC',
  seismicCharge: 'SZ',
  c4Charges: 'C4',
  overdriveHammer: 'OD',
  shapedC4: 'SH',
  tectonicResonator: 'TR',
};

/** How the player uses each tool (shown in Tools and on the reward card). */
const TOOL_USE: Record<UpgradeId, string> = {
  carbideBit: 'Passive · always on while drilling.',
  structuralScanner: 'Works in every level · 3.5 s pulse, 6.5 s cooldown.',
  seismicCharge: 'Passive · upgrades the Burst (RMB / E).',
  c4Charges: 'The only thing that breaches Armored Steel. Mission charge counts are in each loadout.',
  overdriveHammer: 'Passive · keep the drill on target to ramp up.',
  shapedC4: 'Passive · applies to every C4 charge you plant.',
  tectonicResonator: 'Passive · upgrades the Burst and every C4 blast.',
};

function esc(str: string): string {
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function escAttr(str: string): string {
  return esc(str).replace(/"/g, '&quot;');
}

function formatTime(totalSeconds: number): string {
  const safe = Math.max(0, totalSeconds);
  const mins = Math.floor(safe / 60);
  const secs = Math.floor(safe % 60);
  const tenths = Math.floor((safe - Math.floor(safe)) * 10);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${tenths}`;
}

function starsHtml(stars: number): string {
  const n = Math.max(0, Math.min(3, Math.round(stars)));
  return `<span class="um-stars">${'★'.repeat(n)}<span class="um-star-off">${'★'.repeat(3 - n)}</span></span>`;
}

function upgradeDef(id: UpgradeId): { name: string; summary: string } {
  return UPGRADE_DEFS.find((u) => u.id === id) ?? { name: id, summary: '' };
}

function missionCode(m: MissionDef): string {
  return `${m.actIndex}-${m.index}`;
}

function missionKicker(m: MissionDef): string {
  return `Act ${ROMAN[m.actIndex]} · ${m.finale ? 'Finale' : `Mission ${m.index}`}`;
}

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false);
}

/** First mission of an act to put in front of the player. */
function pickActMission(p: CampaignProgress, actId: ActDef['id']): MissionDef {
  const list = getActMissions(actId);
  const unlocked = list.filter((m) => getMissionLockState(p, m.id).unlocked);
  return (
    unlocked.find((m) => !isMissionCleared(p, m.id)) ??
    unlocked.find((m) => getMissionStars(p, m.id) < 3) ??
    unlocked[unlocked.length - 1] ??
    list[0]
  );
}

function injectOverlayStyle(): void {
  if (typeof document === 'undefined') return;
  if (document.getElementById(OVERLAY_STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = OVERLAY_STYLE_ID;
  style.textContent = OVERLAY_CSS;
  document.head.appendChild(style);
}

type PreviewUiState = 'idle' | 'loading' | PreviewResult['status'];

export class OverlayController {
  private container: HTMLElement | null;
  private backdrop: HTMLDivElement | null = null;
  private callbacks: OverlayCallbacks;
  private mode: OverlayMode = 'hidden';
  private settings: SaveSettings;
  private selectedArchetype: ArchetypeId = 'ARCH';
  private currentSeed = 'ARCH-4821';
  private hasActiveLevel = false;
  private startTab: StartTab = 'campaign';
  /** Mission highlighted on the campaign screen. */
  private selectedMissionId: string | null = null;
  /** Mission of the active level (null = free play). */
  private activeMissionId: string | null = null;

  // Structure preview (debounced; see schedulePreview)
  private previewKey = '';
  private previewState: PreviewUiState = 'idle';
  private previewTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(callbacks: OverlayCallbacks, container?: HTMLElement | null) {
    this.callbacks = callbacks;
    this.settings = getSettings();
    this.container =
      container ?? (typeof document !== 'undefined' ? document.getElementById('overlay') : null);
    if (!this.container) return;

    injectOverlayStyle();
    this.container.innerHTML = '';
    const backdrop = document.createElement('div');
    backdrop.className = 'um-overlay-backdrop is-hidden';
    this.container.appendChild(backdrop);
    this.backdrop = backdrop;

    pwaController.subscribe(() => {
      if (this.mode === 'start') {
        this.renderStart();
      } else if (this.mode === 'pause') {
        this.renderPause();
      }
    });
  }

  getMode(): OverlayMode {
    return this.mode;
  }

  /** Screen rect the 3D preview should be framed in (null when no preview area is shown). */
  getPreviewRect(): DOMRect | null {
    if (this.mode !== 'start' || !this.backdrop) return null;
    const el = this.backdrop.querySelector<HTMLElement>('[data-role="preview-window"]');
    if (!el || el.offsetParent === null) return null;
    return el.getBoundingClientRect();
  }

  syncSettings(settings: SaveSettings): void {
    this.settings = { ...settings };
    if (!this.backdrop) return;

    const muteBtn = this.backdrop.querySelector<HTMLButtonElement>('[data-action="toggle-mute"]');
    if (muteBtn) {
      muteBtn.classList.toggle('is-on', !settings.muted);
      const state = muteBtn.querySelector('.um-toggle-state');
      if (state) state.textContent = settings.muted ? 'MUTED' : 'ON';
    }

    const kbBtn = this.backdrop.querySelector<HTMLButtonElement>('[data-action="toggle-knockback"]');
    if (kbBtn) {
      kbBtn.classList.toggle('is-on', settings.rubbleKnockback);
      const state = kbBtn.querySelector('.um-toggle-state');
      if (state) state.textContent = settings.rubbleKnockback ? 'ON' : 'OFF';
    }
  }

  /**
   * Start / campaign screen. `opts.missionId` = mission of the active level (null for free
   * play; omitted = unchanged); `opts.selectMissionId` highlights a mission; `opts.tab`
   * switches tab.
   */
  showStart(
    currentSeed: string,
    archetype: ArchetypeId,
    hasActiveLevel?: boolean,
    opts?: { missionId?: string | null; selectMissionId?: string | null; tab?: StartTab }
  ): void {
    this.mode = 'start';
    this.currentSeed = currentSeed;
    this.selectedArchetype = archetype;
    if (hasActiveLevel !== undefined) {
      this.hasActiveLevel = hasActiveLevel;
    }
    if (opts?.missionId !== undefined) this.activeMissionId = opts.missionId;
    if (opts?.selectMissionId) this.selectedMissionId = opts.selectMissionId;
    if (opts?.tab) this.startTab = opts.tab;
    this.resetPreview();
    this.setActive(true);
    this.renderStart();
  }

  showPause(currentSeed: string, archetype: ArchetypeId, missionId?: string | null): void {
    this.mode = 'pause';
    this.currentSeed = currentSeed;
    this.selectedArchetype = archetype;
    if (missionId !== undefined) this.activeMissionId = missionId;
    this.hasActiveLevel = true;
    this.resetPreview();
    this.setActive(true);
    this.renderPause();
  }

  showVictory(stats: VictoryStats): void {
    this.mode = 'victory';
    this.currentSeed = stats.seedCode;
    this.selectedArchetype = parseSeedCode(stats.seedCode).archetype;
    this.activeMissionId = stats.missionId ?? null;
    if (stats.missionId) {
      this.selectedMissionId = this.victoryNextMission(stats)?.id ?? stats.missionId;
    }
    this.hasActiveLevel = true;
    this.resetPreview();
    this.setActive(true);
    this.renderVictory(stats);
  }

  hide(): void {
    this.mode = 'hidden';
    this.resetPreview();
    this.setActive(false);
  }

  private setActive(active: boolean): void {
    if (this.container) {
      this.container.classList.toggle('is-active', active);
    }
    if (this.backdrop) {
      this.backdrop.classList.toggle('is-hidden', !active);
      this.backdrop.classList.toggle('is-shell', active && this.mode === 'start');
    }
  }

  // ─── Preview plumbing ──────────────────────────────────────────────────────

  private resetPreview(): void {
    if (this.previewTimer) clearTimeout(this.previewTimer);
    this.previewTimer = null;
    this.previewKey = '';
    this.previewState = 'idle';
  }

  /**
   * Asks the engine to show `missionId` behind the screen (null = whatever is loaded).
   * Debounced so scrolling through the list does not generate every level on the way.
   */
  private schedulePreview(target: { missionId: string } | { seed: string }, force = false, delayMs = 200): void {
    const key = 'missionId' in target ? `m:${target.missionId}` : `s:${target.seed}`;
    if (key === this.previewKey && !force) return;
    this.previewKey = key;
    if (this.previewTimer) clearTimeout(this.previewTimer);
    this.previewState = 'loading';
    this.updateStageCaption();
    // Long enough for the "surveying" caption to paint before the (synchronous) generation.
    this.previewTimer = setTimeout(() => {
      this.previewTimer = null;
      if (this.mode !== 'start' || this.previewKey !== key) return;
      const result =
        'missionId' in target
          ? this.callbacks.onPreviewMission?.(target.missionId, force)
          : this.callbacks.onPreviewSeed?.(target.seed, force);
      if (!result) return;
      this.previewState = result.status;
      if (result.replacedRun) {
        this.hasActiveLevel = false;
        this.activeMissionId = null;
      }
      this.renderStart();
    }, force ? 30 : delayMs);
  }

  /** Re-renders only the stage caption (cheap; used while a preview is loading). */
  private updateStageCaption(): void {
    const cap = this.backdrop?.querySelector('.um-caption');
    if (!cap || this.mode !== 'start') return;
    const tmp = document.createElement('div');
    tmp.innerHTML = this.renderStageCaption(this.startTab === 'freeplay' ? undefined : getMission(this.selectedMissionId));
    const next = tmp.firstElementChild;
    if (next) {
      cap.replaceWith(next);
      this.bindForcePreview();
    }
  }

  private bindForcePreview(): void {
    this.backdrop
      ?.querySelector<HTMLButtonElement>('[data-action="force-preview"]')
      ?.addEventListener('click', () => {
        if (this.startTab === 'freeplay') this.schedulePreview({ seed: this.currentSeed }, true);
        else if (this.selectedMissionId) this.schedulePreview({ missionId: this.selectedMissionId }, true);
      });
  }

  private previewTarget(): { missionId: string } | { seed: string } {
    return this.startTab === 'freeplay' || !this.selectedMissionId
      ? { seed: parseSeedCode(this.currentSeed).normalized }
      : { missionId: this.selectedMissionId };
  }

  // ─── Shared fragments ──────────────────────────────────────────────────────

  private renderSettingsToggles(): string {
    const audioOn = !this.settings.muted;
    const kbOn = this.settings.rubbleKnockback;
    const fsSupported = pwaController.isFullscreenSupported();
    const fsOn = pwaController.isFullscreen();
    const fsButton = fsSupported
      ? `
        <button type="button" class="um-toggle-btn${fsOn ? ' is-on' : ''}" data-action="toggle-fullscreen">
          <span>Fullscreen</span>
          <span class="um-toggle-state">${fsOn ? 'ON' : 'OFF'}</span>
        </button>`
      : '';
    return `
      <div class="um-settings-row">
        <button type="button" class="um-toggle-btn${audioOn ? ' is-on' : ''}" data-action="toggle-mute">
          <span>Audio</span>
          <span class="um-toggle-state">${audioOn ? 'ON' : 'MUTED'}</span>
        </button>
        <button type="button" class="um-toggle-btn${kbOn ? ' is-on' : ''}" data-action="toggle-knockback">
          <span>Rubble Knockback</span>
          <span class="um-toggle-state">${kbOn ? 'ON' : 'OFF'}</span>
        </button>
        ${fsButton}
      </div>
    `;
  }

  private renderInstallControl(): string {
    const canInstall = pwaController.canPromptInstall();
    const canIos = pwaController.canShowIosInstallHint();
    if (!canInstall && !canIos) return '';
    return `
      <div class="um-install-row">
        <button type="button" class="um-btn um-btn-install" data-action="install-app">
          ${canInstall ? 'Install App on Device' : 'Add to Home Screen'}
        </button>
        <div class="um-install-hint" data-role="ios-install-hint" style="display:none">
          In Safari, tap the <strong>Share</strong> button and choose <strong>Add to Home Screen</strong> to install UNDERMINE fullscreen.
        </div>
      </div>
    `;
  }

  private lockText(missionId: string, p: CampaignProgress = getCampaignProgress()): string {
    const lock = getMissionLockState(p, missionId);
    const mission = getMission(missionId);
    switch (lock.reason) {
      case null:
        return '';
      case 'act_locked': {
        const act = mission ? getAct(mission.act) : undefined;
        return act ? `Act ${ROMAN[act.index]} locked` : 'Locked';
      }
      case 'previous_mission': {
        const prev = getMission(lock.requiresMissionId);
        return prev ? `Clear ‘${prev.title}’` : 'Locked';
      }
      case 'finale_stars':
        return `Finale — needs ${lock.gateNeeded}★ in this act (${lock.gateStars}/${lock.gateNeeded})`;
    }
  }

  private actLockText(act: ActDef): string {
    if (act.index <= 1) return '';
    const prevAct = ACTS[act.index - 2];
    const finale = getActMissions(prevAct.id).find((m) => m.finale);
    return `Clear ‘${finale?.title ?? 'the previous finale'}’ (Act ${ROMAN[prevAct.index]} finale) to open`;
  }

  private objectiveRows(m: MissionDef, goals: GoalDef[] | null): string {
    const kinds = ['Primary', 'Bonus', 'Bonus'];
    return m.objectives
      .map((spec, i) => {
        const label = goals?.[i]?.label ?? describeObjectiveSpec(spec);
        return `
          <div class="um-obj">
            <span class="um-obj-tier">${'★'.repeat(i + 1)}</span>
            <span><span class="um-obj-kind">${kinds[i]}</span>${esc(label)}</span>
            <span></span>
          </div>`;
      })
      .join('');
  }

  // ─── Campaign tab ──────────────────────────────────────────────────────────

  private renderActSelector(p: CampaignProgress, selectedAct: ActDef): string {
    return ACTS.map((act) => {
      const unlocked = isActUnlocked(p, act.id);
      const s = getActStars(p, act.id);
      const cls = [
        'um-act',
        act.id === selectedAct.id ? 'is-selected' : '',
        unlocked ? '' : 'is-locked',
        isActComplete(p, act.id) ? 'is-complete' : '',
      ]
        .filter(Boolean)
        .join(' ');
      const pct = Math.round((100 * s.earned) / Math.max(1, s.max));
      return `
        <button type="button" class="${cls}" data-act-id="${act.id}" aria-pressed="${act.id === selectedAct.id}"
          aria-label="Act ${act.index}: ${escAttr(act.name)}${unlocked ? `, ${s.earned} of ${s.max} stars` : ', locked'}">
          <span class="um-act-num">${ROMAN[act.index]}${unlocked ? `<span class="um-act-stars">★${s.earned}<small style="color:#6b7280">/${s.max}</small></span>` : `<span class="um-act-stars">${LOCK_SVG}</span>`}</span>
          <span class="um-act-name">${esc(act.name)}</span>
          <span class="um-act-meter"><i style="width:${unlocked ? pct : 0}%"></i></span>
        </button>`;
    }).join('');
  }

  private renderActBanner(p: CampaignProgress, act: ActDef): string {
    const unlocked = isActUnlocked(p, act.id);
    const s = getActStars(p, act.id);
    if (!unlocked) {
      return `
        <div class="um-act-banner is-locked">
          <div class="um-ab-title">Act ${ROMAN[act.index]} · ${esc(act.name)}<em>${esc(act.tagline)}</em></div>
          <div class="um-ab-site">${esc(act.site)}</div>
          <div class="um-ab-lock">${LOCK_SVG}<span>${esc(this.actLockText(act))}</span></div>
        </div>`;
    }
    const finale = getActMissions(act.id).find((m) => m.finale);
    const finaleOpen = finale ? getMissionLockState(p, finale.id).unlocked : false;
    const gate = Array.from({ length: FINALE_STAR_GATE }, (_, i) => `<i class="${i < s.gateStars ? 'on' : ''}"></i>`).join('');
    const gateLine = isActComplete(p, act.id)
      ? '<span style="color:#4ade80">Act complete</span>'
      : finaleOpen
        ? '<span style="color:#fbbf24">Finale open</span>'
        : `<span class="um-gate" title="Finale needs ${FINALE_STAR_GATE}★ from missions 1–5">Finale ${gate} ${Math.min(s.gateStars, FINALE_STAR_GATE)}/${FINALE_STAR_GATE}</span>`;
    return `
      <div class="um-act-banner">
        <div class="um-ab-title">Act ${ROMAN[act.index]} · ${esc(act.name)}<em>${esc(act.tagline)}</em></div>
        <div class="um-ab-site">${esc(act.site)}</div>
        <div class="um-ab-side">
          <span class="um-ab-stars">★ ${s.earned}<small style="color:#6b7280"> / ${s.max}</small></span>
          ${gateLine}
        </div>
      </div>`;
  }

  private renderMissionList(p: CampaignProgress, act: ActDef, selected: MissionDef, recommended: MissionDef): string {
    return getActMissions(act.id)
      .map((m) => {
        const lock = getMissionLockState(p, m.id);
        const s = getMissionStars(p, m.id);
        const cls = [
          'um-mrow',
          m.id === selected.id ? 'is-selected' : '',
          s > 0 ? 'is-cleared' : '',
          lock.unlocked ? '' : 'is-locked',
          m.finale ? 'is-finale' : '',
          m.id === recommended.id && s === 0 && lock.unlocked ? 'is-next' : '',
        ]
          .filter(Boolean)
          .join(' ');
        const tags: string[] = [];
        if (m.finale) tags.push('<span class="um-tag um-tag-amber">Finale</span>');
        if (m.reward) tags.push(`<span class="um-tag um-tag-amber" title="Awards ${escAttr(upgradeDef(m.reward).name)}">+Tool</span>`);
        if (m.blueprint.armor === 'heavy') tags.push('<span class="um-tag um-tag-steel">Armor</span>');
        const sub = lock.unlocked
          ? `<span class="um-mstruct">${esc(m.structure)}</span>${tags.join('')}`
          : `<span class="um-mlock">${LOCK_SVG}<span>${esc(this.lockText(m.id, p))}</span></span>`;
        return `
          <button type="button" class="${cls}" data-mission-id="${m.id}" aria-pressed="${m.id === selected.id}">
            <span class="um-mnum">${m.finale ? '★' : m.index}</span>
            <span class="um-mtitle"><span class="um-mname">${esc(m.title)}</span>${lock.unlocked ? starsHtml(s) : ''}</span>
            <span class="um-msub">${sub}</span>
          </button>`;
      })
      .join('');
  }

  private renderMissionDetail(m: MissionDef, p: CampaignProgress): string {
    const act = getAct(m.act);
    const lock = getMissionLockState(p, m.id);
    const allowGenerate = this.previewState === 'blocked' || this.previewState === 'active_run';
    const goals = this.callbacks.getMissionGoals?.(m.id, allowGenerate) ?? null;
    const active = getActiveUpgrades();
    const s = getMissionStars(p, m.id);

    const armorTag =
      m.blueprint.armor === 'heavy'
        ? '<span class="um-tag um-tag-steel-strong">Armored — C4 required</span>'
        : m.blueprint.armor === 'light'
          ? '<span class="um-tag um-tag-steel">Light armor — drill around it</span>'
          : '<span class="um-tag">No steel</span>';

    // Loadout: only what the player actually carries in this mission.
    const c4 = m.loadout.c4Charges;
    const shaped = c4 > 0 && active.shapedC4;
    const tools = [
      '<span class="um-tool">Drill <kbd>LMB</kbd></span>',
      '<span class="um-tool">Burst <kbd>RMB/E</kbd></span>',
      c4 > 0
        ? `<span class="um-tool is-c4">C4 <b>×${c4 + (shaped ? 1 : 0)}</b>${shaped ? '<small style="color:#9ca3af;font-size:9px">+1 SHAPED</small>' : ''} <kbd>G/X</kbd></span>`
        : '<span class="um-tool is-none">No C4</span>',
      active.structuralScanner ? '<span class="um-tool">Scanner <kbd>Q</kbd></span>' : '',
    ].join('');
    const mods = (['carbideBit', 'seismicCharge', 'overdriveHammer', 'tectonicResonator', 'shapedC4'] as UpgradeId[])
      .filter((id) => active[id] && (id !== 'shapedC4' || c4 > 0))
      .map((id) => upgradeDef(id).name);

    let reward = '';
    if (m.reward) {
      const def = upgradeDef(m.reward);
      const earned = isUpgradeUnlocked(m.reward);
      reward = `
        <div class="um-section">
          <div class="um-section-label">Reward</div>
          <div class="um-reward${earned ? ' is-earned' : ''}">
            <span class="um-glyph${earned ? ' is-off' : ''}">${TOOL_GLYPH[m.reward]}</span>
            <span><div class="um-reward-name">${esc(def.name)}</div><div class="um-reward-desc">${esc(def.summary)}</div></span>
            <span class="um-tag ${earned ? 'um-tag-green' : 'um-tag-amber'}">${earned ? 'Earned' : 'First clear'}</span>
          </div>
        </div>`;
    } else if (m.rewardNote) {
      reward = `
        <div class="um-section">
          <div class="um-section-label">Reward</div>
          <div class="um-reward${s > 0 ? ' is-earned' : ''}">
            <span class="um-glyph${s > 0 ? ' is-off' : ''}">★</span>
            <span><div class="um-reward-name">${esc(m.rewardNote)}</div><div class="um-reward-desc">Bring down the last structure of the campaign.</div></span>
            <span class="um-tag ${s > 0 ? 'um-tag-green' : 'um-tag-amber'}">${s > 0 ? 'Earned' : 'First clear'}</span>
          </div>
        </div>`;
    }

    const rec = getMissionRecord(m.id);
    const best = rec
      ? `
        <div class="um-stat-grid">
          <div class="um-stat"><span class="um-stat-label">Stars</span><span class="um-stat-val">${starsHtml(rec.stars)}</span></div>
          <div class="um-stat"><span class="um-stat-label">Best time</span><span class="um-stat-val">${rec.bestTime != null ? formatTime(rec.bestTime) : '—'}</span></div>
          <div class="um-stat"><span class="um-stat-label">Fewest drilled</span><span class="um-stat-val">${rec.fewestDrilled ?? '—'}</span></div>
          ${
            c4 > 0
              ? `<div class="um-stat"><span class="um-stat-label">Fewest C4</span><span class="um-stat-val">${rec.fewestCharges ?? '—'}</span></div>`
              : `<div class="um-stat"><span class="um-stat-label">Largest drop</span><span class="um-stat-val">${Math.round(rec.largestDrop)}</span></div>`
          }
        </div>`
      : '<div class="um-mods">Not cleared yet — every objective is open.</div>';

    return `
      <div class="um-d-head">
        <div class="um-kicker">${esc(missionKicker(m))} · ${esc(act.name)}</div>
        <h2 class="um-d-title">${esc(m.title)}</h2>
        <div class="um-d-tags">
          <span class="um-tag">${esc(m.structure)}</span>
          <span class="um-tag">${esc(ARCHETYPE_LABELS[m.blueprint.archetype])}</span>
          ${armorTag}
        </div>
      </div>
      ${lock.unlocked ? '' : `<div class="um-d-lock">${LOCK_SVG}<span>${esc(lock.reason === 'act_locked' ? this.actLockText(act) : this.lockText(m.id, p))}</span></div>`}
      <p class="um-d-brief">${esc(m.briefing)}</p>
      <div class="um-callout"><b>INTEL</b>${esc(m.intel)}</div>
      <div class="um-section">
        <div class="um-section-label">Objectives <span class="um-sl-right">${s > 0 ? `Best ${starsHtml(s)}` : ''}</span></div>
        <div class="um-obj-list">${this.objectiveRows(m, goals)}</div>
      </div>
      <div class="um-section">
        <div class="um-section-label">Loadout</div>
        <div class="um-loadout">${tools}</div>
        ${mods.length ? `<div class="um-mods">Mods: ${esc(mods.join(' · '))}</div>` : ''}
      </div>
      ${reward}
      <div class="um-section">
        <div class="um-section-label">Personal best</div>
        ${best}
      </div>
    `;
  }

  private renderCampaignTab(p: CampaignProgress, selected: MissionDef): string {
    const act = getAct(selected.act);
    const recommended = getRecommendedMission(p);
    return `
      <div class="um-acts" data-scroll-key="acts">${this.renderActSelector(p, act)}</div>
      ${this.renderActBanner(p, act)}
      <div class="um-camp-cols">
        <div class="um-mlist um-scroll" data-scroll-key="list">${this.renderMissionList(p, act, selected, recommended)}</div>
        <section class="um-detail um-scroll" data-scroll-key="detail" data-role="mission-detail">${this.renderMissionDetail(selected, p)}</section>
      </div>
    `;
  }

  // ─── Tools tab ─────────────────────────────────────────────────────────────

  private renderToolsTab(): string {
    const disabled = new Set(this.settings.disabledUpgrades ?? []);
    const cards = UPGRADE_DEFS.map((u) => {
      const owned = isUpgradeUnlocked(u.id);
      const on = owned && !disabled.has(u.id);
      const source = getRewardMission(u.id);
      const srcText = source
        ? owned
          ? `<span class="um-tag um-tag-green">Owned</span> Earned in ${missionCode(source)} · ${esc(source.title)}`
          : `${LOCK_SVG} Awarded by ${missionCode(source)} · ${esc(source.title)} (first clear)`
        : owned
          ? '<span class="um-tag um-tag-green">Owned</span>'
          : `${LOCK_SVG} Locked`;
      const control = owned
        ? `<button type="button" class="um-switch${on ? ' is-on' : ''}" data-toggle-upgrade="${u.id}" aria-pressed="${on}" aria-label="${escAttr(u.name)} ${on ? 'on' : 'off'}">${on ? 'ON' : 'OFF'}</button>`
        : '<span class="um-tag">Locked</span>';
      return `
        <div class="um-tool-card ${owned ? 'is-owned' : 'is-locked'}">
          <span class="um-glyph${on ? '' : ' is-off'}">${TOOL_GLYPH[u.id]}</span>
          <div>
            <div class="um-tc-name">${esc(u.name)}</div>
            <div class="um-tc-desc">${esc(u.summary)}</div>
            <div class="um-tc-use">${esc(TOOL_USE[u.id])}</div>
            <div class="um-tc-src">${srcText}</div>
          </div>
          ${control}
        </div>`;
    }).join('');
    return `
      <div class="um-pad um-scroll" data-scroll-key="tools" style="flex:1;min-height:0">
        <div class="um-section">
          <div class="um-section-label">Tools <span class="um-sl-right">${UPGRADE_DEFS.filter((u) => isUpgradeUnlocked(u.id)).length} / ${UPGRADE_DEFS.length} owned</span></div>
          ${cards}
        </div>
        <div class="um-mods">Tools are earned by clearing campaign missions for the first time. Switch an owned tool off to play without it — mission loadouts and objectives stay the same.</div>
        <div class="um-section">
          <div class="um-section-label">Settings</div>
          ${this.renderSettingsToggles()}
        </div>
        ${this.renderInstallControl()}
      </div>`;
  }

  // ─── Free play tab ─────────────────────────────────────────────────────────

  private renderFreePlayTab(): string {
    const families = ARCHETYPE_IDS.map((id) => {
      const sel = id === this.selectedArchetype ? ' is-selected' : '';
      return `<button type="button" class="um-arch-btn${sel}" data-archetype="${id}" aria-pressed="${id === this.selectedArchetype}">
        ${esc(ARCHETYPE_LABELS[id])}<small>${id}</small></button>`;
    }).join('');
    const parsed = parseSeedCode(this.currentSeed);
    const rec = getSeedRecord(`${parsed.archetype}:${parsed.normalized}`) ?? getSeedRecord(this.currentSeed);
    return `
      <div class="um-pad um-scroll" data-scroll-key="free" style="flex:1;min-height:0">
        <div class="um-section">
          <div class="um-section-label">Structure family</div>
          <div class="um-arch-grid">${families}</div>
        </div>
        <div class="um-section">
          <div class="um-section-label">Seed <span class="um-sl-right">${rec ? `Best ${starsHtml(rec.stars)}` : ''}</span></div>
          <div class="um-seed-row">
            <input id="um-seed-input-start" name="seed" type="text" class="um-seed-input" data-role="seed-input"
              value="${escAttr(this.currentSeed)}" spellcheck="false" autocomplete="off" maxlength="24" aria-label="Seed code" />
            <button type="button" class="um-btn" data-action="random-seed">Random</button>
          </div>
          <div class="um-mods">Free play never touches campaign progress. Share a level with <b style="color:#d1d5db">?seed=CODE</b> in the URL. C4 is available here once you own the C4 Demolition Pack.</div>
        </div>
        <div class="um-section">
          <div class="um-section-label">Settings</div>
          ${this.renderSettingsToggles()}
        </div>
        ${this.renderInstallControl()}
      </div>`;
  }

  // ─── Start screen ──────────────────────────────────────────────────────────

  private renderStageCaption(selected: MissionDef | undefined): string {
    let title = '';
    let legend = '';
    if (this.startTab !== 'freeplay' && selected) {
      title = `${missionCode(selected)} · ${esc(selected.title.toUpperCase())}<small>${esc(selected.structure)}</small>`;
      const items: string[] = [];
      if (selected.blueprint.armor !== 'none') items.push('<span><i class="um-sw um-sw-steel"></i>Armored steel · C4 only</span>');
      if (selected.objectives.some((o) => o.type === 'preserve')) items.push('<span><i class="um-sw um-sw-preserve"></i>Preserve zone · keep standing</span>');
      items.push('<span><i class="um-sw um-sw-key"></i>Keystone / cores</span>');
      items.push('<span><i class="um-sw um-sw-sand"></i>Sandstone · weak</span>');
      legend = `<div class="um-legend">${items.join('')}</div>`;
    } else {
      const parsed = parseSeedCode(this.currentSeed);
      title = `FREE PLAY<small>${esc(ARCHETYPE_LABELS[parsed.archetype])} · ${esc(parsed.normalized)}</small>`;
    }

    let note = '';
    const kicker =
      this.previewState === 'loading'
        ? 'Surveying site…'
        : this.previewState === 'ready'
          ? prefersReducedMotion()
            ? 'Site survey'
            : 'Live site survey'
          : this.previewState === 'active_run'
            ? 'Your run in progress'
            : 'Site survey';
    if (this.previewState === 'blocked') {
      const active = getMission(this.activeMissionId);
      note = `
        <div class="um-cap-note">
          <span>Run in progress${active ? ` on ${missionCode(active)} ${esc(active.title)}` : ''} — preview paused so you can resume it.</span>
          <button type="button" class="um-btn" data-action="force-preview">Abandon run &amp; preview</button>
        </div>`;
    }
    const live = this.previewState === 'ready' && !prefersReducedMotion();
    return `
      <div class="um-caption">
        <div class="um-cap-kicker">${live ? '<i class="um-live-dot"></i>' : ''}${kicker}</div>
        <div class="um-cap-title">${title}</div>
        ${legend}
        ${note}
        <div class="um-keys">WASD Move · Mouse Look · LMB Drill · RMB/E Burst · G Plant C4 · X Detonate · Q Scan · F Fullscreen · M Mute</div>
      </div>`;
  }

  private renderStart(): void {
    if (!this.backdrop) return;
    this.settings = getSettings();
    const p = getCampaignProgress();
    const totalStars = getCampaignStars(p);
    const rank = getRank(totalStars);
    const nextRank = getNextRank(totalStars);
    const owned = UPGRADE_DEFS.filter((u) => isUpgradeUnlocked(u.id)).length;

    const selected = getMission(this.selectedMissionId) ?? getRecommendedMission(p);
    this.selectedMissionId = selected.id;
    const lock = getMissionLockState(p, selected.id);

    let body = '';
    if (this.startTab === 'campaign') body = this.renderCampaignTab(p, selected);
    else if (this.startTab === 'tools') body = this.renderToolsTab();
    else body = this.renderFreePlayTab();

    // Deploy bar
    const resumeBtn =
      this.hasActiveLevel
        ? `<button type="button" class="um-btn um-btn-resume" data-action="resume-demolition">Resume</button>`
        : '';
    let deploy = '';
    if (this.startTab === 'freeplay') {
      deploy = `<button type="button" class="um-btn um-btn-primary" data-action="start-demolition">
          <span>Deploy free play<small>${esc(ARCHETYPE_LABELS[parseSeedCode(this.currentSeed).archetype])} · ${esc(parseSeedCode(this.currentSeed).normalized)}</small></span><span class="um-go">▸</span>
        </button>`;
    } else if (lock.unlocked) {
      deploy = `<button type="button" class="um-btn um-btn-primary" data-action="start-demolition">
          <span>Deploy<small>${missionCode(selected)} · ${esc(selected.title)}</small></span><span class="um-go">▸</span>
        </button>`;
    } else {
      deploy = `<button type="button" class="um-btn um-btn-primary" data-action="start-demolition" disabled>
          <span>Locked<small>${esc(lock.reason === 'act_locked' ? this.actLockText(getAct(selected.act)) : this.lockText(selected.id, p))}</small></span><span class="um-go">${LOCK_SVG}</span>
        </button>`;
    }

    const versionTag = pwaController.getUpdatingToVersion()
      ? `Updating to v${pwaController.getUpdatingToVersion()}…`
      : `v${pwaController.getVersion()}`;

    const rankPct = nextRank
      ? Math.round((100 * (totalStars - rank.minStars)) / Math.max(1, nextRank.minStars - rank.minStars))
      : 100;

    // Preserve scroll positions across re-renders.
    const scroll = new Map<string, [number, number]>();
    this.backdrop.querySelectorAll<HTMLElement>('[data-scroll-key]').forEach((el) => {
      scroll.set(el.dataset.scrollKey ?? '', [el.scrollTop, el.scrollLeft]);
    });
    const firstRender = scroll.size === 0;

    this.backdrop.classList.add('is-shell');
    this.backdrop.innerHTML = `
      <div class="um-shell" role="dialog" aria-modal="true" aria-label="UNDERMINE campaign">
        <div class="um-stage">
          <div class="um-brand">
            <h1 class="um-logo">UNDER<span>MINE</span></h1>
            <p class="um-brand-tag">Read the load paths. Bore the weak substrate. Bring it down. <span class="um-ver">· ${versionTag}</span></p>
          </div>
          <div class="um-preview-window" data-role="preview-window"></div>
          ${this.renderStageCaption(this.startTab === 'freeplay' ? undefined : selected)}
        </div>
        <aside class="um-dock">
          <header class="um-dock-head">
            <div class="um-dock-top">
              <span class="um-mini-logo">UNDERMINE</span>
              <div class="um-rank" title="Campaign rank">
                <span class="um-rank-badge">★</span>
                <span class="um-rank-name">${esc(rank.name)}</span>
                <span class="um-rank-stars">★ ${totalStars}<small> / ${MAX_CAMPAIGN_STARS}</small></span>
                <span class="um-rank-bar">
                  <span class="um-bar"><i style="width:${rankPct}%"></i></span>
                  ${nextRank ? `${nextRank.minStars - totalStars}★ to ${esc(nextRank.name)}` : 'Top rank'}
                </span>
              </div>
            </div>
            <nav class="um-tabs" role="tablist">
              <button type="button" role="tab" class="um-tab-btn${this.startTab === 'campaign' ? ' is-active' : ''}" data-start-tab="campaign" aria-selected="${this.startTab === 'campaign'}">Campaign</button>
              <button type="button" role="tab" class="um-tab-btn${this.startTab === 'tools' ? ' is-active' : ''}" data-start-tab="tools" aria-selected="${this.startTab === 'tools'}">Tools <small>${owned}/${UPGRADE_DEFS.length}</small></button>
              <button type="button" role="tab" class="um-tab-btn${this.startTab === 'freeplay' ? ' is-active' : ''}" data-start-tab="freeplay" aria-selected="${this.startTab === 'freeplay'}">Free Play</button>
            </nav>
          </header>
          <div class="um-dock-body">${body}</div>
          <div class="um-deploy">${resumeBtn}${deploy}</div>
        </aside>
      </div>
    `;

    this.backdrop.querySelectorAll<HTMLElement>('[data-scroll-key]').forEach((el) => {
      const saved = scroll.get(el.dataset.scrollKey ?? '');
      if (saved) {
        el.scrollTop = saved[0];
        el.scrollLeft = saved[1];
      }
    });

    this.bindSeedAndSettingsHandlers();
    this.bindStartHandlers();

    if (firstRender) {
      // Bring the selected mission / act into view.
      const row = this.backdrop.querySelector<HTMLElement>('.um-mrow.is-selected');
      row?.scrollIntoView({ block: 'nearest' });
      const act = this.backdrop.querySelector<HTMLElement>('.um-act.is-selected');
      const acts = this.backdrop.querySelector<HTMLElement>('.um-acts');
      if (act && acts && acts.scrollWidth > acts.clientWidth) {
        acts.scrollLeft = Math.max(0, act.offsetLeft - acts.offsetLeft - 12);
      }
    }

    this.schedulePreview(this.previewTarget());
  }

  private bindStartHandlers(): void {
    const root = this.backdrop;
    if (!root) return;

    root.querySelectorAll<HTMLButtonElement>('[data-start-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextTab = btn.dataset.startTab as StartTab | undefined;
        if (nextTab && nextTab !== this.startTab) {
          this.startTab = nextTab;
          this.renderStart();
        }
      });
    });

    root.querySelectorAll<HTMLButtonElement>('[data-act-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const act = ACTS.find((a) => a.id === btn.dataset.actId);
        if (!act) return;
        const current = getMission(this.selectedMissionId);
        if (current?.act === act.id) return;
        this.selectedMissionId = pickActMission(getCampaignProgress(), act.id).id;
        const list = root.querySelector<HTMLElement>('[data-scroll-key="list"]');
        const detail = root.querySelector<HTMLElement>('[data-scroll-key="detail"]');
        if (list) list.scrollTop = 0;
        if (detail) detail.scrollTop = 0;
        this.renderStart();
      });
    });

    root.querySelectorAll<HTMLButtonElement>('[data-mission-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.missionId;
        if (!id || id === this.selectedMissionId) return;
        this.selectedMissionId = id;
        const detail = root.querySelector<HTMLElement>('[data-scroll-key="detail"]');
        if (detail) detail.scrollTop = 0;
        this.renderStart();
      });
      btn.addEventListener('dblclick', () => {
        const id = btn.dataset.missionId;
        if (id && getMissionLockState(getCampaignProgress(), id).unlocked) this.callbacks.onStartMission(id);
      });
    });

    root.querySelectorAll<HTMLButtonElement>('[data-toggle-upgrade]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.toggleUpgrade as UpgradeId | undefined;
        if (!id) return;
        const disabled = new Set(getSettings().disabledUpgrades ?? []);
        if (disabled.has(id)) disabled.delete(id);
        else disabled.add(id);
        this.settings = updateSettings({ disabledUpgrades: Array.from(disabled) });
        this.renderStart();
      });
    });

    this.bindForcePreview();

    root
      .querySelector<HTMLButtonElement>('[data-action="resume-demolition"]')
      ?.addEventListener('click', () => this.callbacks.onResume());

    root
      .querySelector<HTMLButtonElement>('[data-action="start-demolition"]')
      ?.addEventListener('click', () => {
        if (this.startTab === 'freeplay') {
          this.callbacks.onStartSeed(this.readNormalizedSeedInput());
          return;
        }
        const id = this.selectedMissionId;
        if (id && getMissionLockState(getCampaignProgress(), id).unlocked) {
          this.callbacks.onStartMission(id);
        }
      });
  }

  // ─── Pause ─────────────────────────────────────────────────────────────────

  private renderPause(): void {
    if (!this.backdrop) return;
    this.backdrop.classList.remove('is-shell');
    const mission = getMission(this.activeMissionId);
    if (mission) {
      this.renderMissionPause(mission);
      return;
    }
    const parsed = parseSeedCode(this.currentSeed);
    const seedKey = `${parsed.archetype}:${parsed.normalized}`;
    const record = getSeedRecord(seedKey) ?? getSeedRecord(this.currentSeed);
    const live = this.callbacks.getLiveGoals?.() ?? null;

    const families = ARCHETYPE_IDS.map((id) => {
      const sel = id === this.selectedArchetype ? ' is-selected' : '';
      return `<button type="button" class="um-arch-btn${sel}" data-archetype="${id}">${esc(ARCHETYPE_LABELS[id])}<small>${id}</small></button>`;
    }).join('');

    this.backdrop.innerHTML = `
      <div class="um-panel" role="dialog" aria-modal="true" aria-label="Paused">
        <div class="um-panel-header">
          <div>
            <div class="um-kicker">Free play · ${esc(ARCHETYPE_LABELS[parsed.archetype])}</div>
            <h2 class="um-title um-title-sm">PAUSED</h2>
            <p class="um-tagline">Seed <strong>${esc(this.currentSeed)}</strong></p>
          </div>
          <div class="um-chip-stars">Best ${starsHtml(record?.stars ?? 0)}</div>
        </div>

        ${live ? `<div class="um-section"><div class="um-section-label">Objectives</div>${this.liveObjectivesHtml(live)}</div>` : ''}

        <div class="um-btn-grid um-actions-sticky">
          <button type="button" class="um-btn um-btn-primary um-btn-span" data-action="resume">Resume</button>
          <button type="button" class="um-btn" data-action="retry-seed">Restart (R)</button>
          <button type="button" class="um-btn" data-action="next-seed">Next seed (N)</button>
          <button type="button" class="um-btn um-btn-span" data-action="open-contracts">Campaign</button>
        </div>

        <div class="um-section">
          <div class="um-section-label">Switch structure</div>
          <div class="um-arch-grid">${families}</div>
          <div class="um-seed-row">
            <input id="um-seed-input-pause" name="seed" type="text" class="um-seed-input" data-role="seed-input"
              value="${escAttr(this.currentSeed)}" spellcheck="false" autocomplete="off" maxlength="24" aria-label="Seed code" />
            <button type="button" class="um-btn" data-action="random-seed">Random</button>
            <button type="button" class="um-btn" data-action="load-seed">Load</button>
          </div>
        </div>

        <div class="um-section">
          <div class="um-section-label">Settings</div>
          ${this.renderSettingsToggles()}
        </div>

        ${this.renderInstallControl()}
      </div>
    `;

    this.bindSeedAndSettingsHandlers();
    this.bindPauseButtons();
    this.backdrop
      .querySelector('[data-action="next-seed"]')
      ?.addEventListener('click', () => this.callbacks.onNextSeed(this.selectedArchetype));
    this.backdrop
      .querySelector('[data-action="load-seed"]')
      ?.addEventListener('click', () => this.callbacks.onStartSeed(this.readNormalizedSeedInput()));
  }

  private liveObjectivesHtml(goals: GoalProgress[]): string {
    const stateText: Record<GoalLiveStatus, string> = {
      done: '✓ Done',
      failed: '✗ Failed',
      track: 'On track',
      pending: 'Open',
    };
    const rows = goals
      .map((gp) => {
        const st = goalLiveStatus(gp);
        return `
          <div class="um-obj is-${st}">
            <span class="um-obj-tier">${'★'.repeat(gp.goal.star)}</span>
            <span>${esc(gp.goal.label)}<span class="um-obj-val">${esc(goalValueText(gp))}</span></span>
            <span class="um-obj-state">${stateText[st]}</span>
          </div>`;
      })
      .join('');
    return `<div class="um-obj-list">${rows}</div>`;
  }

  private renderMissionPause(mission: MissionDef): void {
    if (!this.backdrop) return;
    const p = getCampaignProgress();
    const live = this.callbacks.getLiveGoals?.() ?? null;
    const goals = live ?? null;
    const s = getMissionStars(p, mission.id);
    const objectives = goals
      ? this.liveObjectivesHtml(goals)
      : `<div class="um-obj-list">${this.objectiveRows(mission, this.callbacks.getMissionGoals?.(mission.id, false) ?? null)}</div>`;

    this.backdrop.innerHTML = `
      <div class="um-panel" role="dialog" aria-modal="true" aria-label="Paused">
        <div class="um-panel-header">
          <div>
            <div class="um-kicker">${esc(missionKicker(mission))} · ${esc(mission.structure)}</div>
            <h2 class="um-title um-title-sm">${esc(mission.title.toUpperCase())}</h2>
            <p class="um-tagline">Paused</p>
          </div>
          <div class="um-chip-stars">Best ${starsHtml(s)}</div>
        </div>

        <div class="um-section">
          <div class="um-section-label">Objectives · live</div>
          ${objectives}
        </div>

        <div class="um-callout"><b>INTEL</b>${esc(mission.intel)}</div>

        <div class="um-btn-grid um-btn-grid-3 um-actions-sticky">
          <button type="button" class="um-btn um-btn-primary" data-action="resume">Resume</button>
          <button type="button" class="um-btn" data-action="retry-seed">Restart mission</button>
          <button type="button" class="um-btn" data-action="open-contracts">Campaign</button>
        </div>

        <div class="um-section">
          <div class="um-section-label">Settings</div>
          ${this.renderSettingsToggles()}
        </div>

        ${this.renderInstallControl()}
      </div>
    `;

    this.bindSeedAndSettingsHandlers();
    this.bindPauseButtons();
  }

  private bindPauseButtons(): void {
    if (!this.backdrop) return;
    this.backdrop
      .querySelector('[data-action="resume"]')
      ?.addEventListener('click', () => this.callbacks.onResume());
    this.backdrop
      .querySelector('[data-action="retry-seed"]')
      ?.addEventListener('click', () => this.callbacks.onRetrySeed());
    this.backdrop
      .querySelector('[data-action="open-contracts"]')
      ?.addEventListener('click', () => {
        if (this.callbacks.onOpenContracts) {
          this.callbacks.onOpenContracts();
        } else {
          this.showStart(this.currentSeed, this.selectedArchetype, true, { tab: 'campaign' });
        }
      });
  }

  // ─── Victory ───────────────────────────────────────────────────────────────

  /** The mission "Next Mission" leads to (null = back to the campaign screen). */
  private victoryNextMission(stats: VictoryStats): MissionDef | null {
    const camp = stats.campaign;
    if (!camp || !stats.missionId) return null;
    const p = getCampaignProgress();
    const next = getMission(camp.nextMissionId);
    if (next && !isMissionCleared(p, next.id)) return next;
    // Replaying a cleared mission: continue where the campaign actually stands.
    const rec = getRecommendedMission(p);
    if (rec.id !== stats.missionId && !isMissionCleared(p, rec.id) && getMissionLockState(p, rec.id).unlocked) return rec;
    return null;
  }

  private describeUnlock(u: CampaignUnlock): { tag: string; text: string } | null {
    switch (u.kind) {
      case 'mission': {
        const m = getMission(u.missionId);
        return m ? { tag: 'Mission', text: `${missionCode(m)} · ${m.title} unlocked` } : null;
      }
      case 'finale': {
        const m = getMission(u.missionId);
        return m ? { tag: 'Finale', text: `${m.title} is open — Act ${ROMAN[m.actIndex]} finale` } : null;
      }
      case 'act': {
        const a = getAct(u.actId);
        return { tag: 'New act', text: `Act ${ROMAN[a.index]} · ${a.name} — ${a.tagline}` };
      }
      case 'rank':
        return { tag: 'Rank up', text: `You are now ${u.rank.name}` };
      case 'tool':
        return { tag: 'Tool', text: `${upgradeDef(u.upgradeId).name} added to your kit` };
      case 'campaign_complete':
        return { tag: 'Campaign', text: 'Meridian is flat — the campaign is complete' };
    }
  }

  private renderVictory(stats: VictoryStats): void {
    if (!this.backdrop) return;
    this.backdrop.classList.remove('is-shell');
    const p = getCampaignProgress();
    const totalStars = getCampaignStars(p);
    const collapsedPct = Math.max(0, Math.min(100, Math.round(stats.collapsedRatio * 100)));
    const stars = Math.max(1, Math.min(3, Math.round(stats.stars)));
    const mission = getMission(stats.missionId);
    const camp = stats.campaign;

    const campaignComplete = Boolean(camp?.unlocks.some((u) => u.kind === 'campaign_complete'));
    const actComplete = Boolean(mission?.finale && camp?.firstClear);
    const headline = !mission
      ? 'STRUCTURE DOWN'
      : campaignComplete
        ? 'CAMPAIGN COMPLETE'
        : actComplete
          ? `ACT ${ROMAN[mission.actIndex]} COMPLETE`
          : 'MISSION CLEARED';

    const badges: string[] = [];
    if (camp?.firstClear) badges.push('<span class="um-tag um-tag-amber">First clear</span>');
    else if (stats.isNewBest) badges.push('<span class="um-tag um-tag-green">New personal best</span>');
    if (camp && camp.starsGained > 0 && !camp.firstClear) badges.push(`<span class="um-tag um-tag-amber">+${camp.starsGained}★</span>`);

    const starHtml = [1, 2, 3]
      .map((i) => `<span class="um-victory-star${i <= stars ? ' is-lit' : ''}">★</span>`)
      .join('');

    const objectives = stats.goals
      .map((g) => {
        const st = g.completed ? 'done' : 'failed';
        return `
          <div class="um-obj is-${st}">
            <span class="um-obj-tier">${'★'.repeat(g.goal.star)}</span>
            <span>${esc(g.goal.label)}<span class="um-obj-val">${esc(goalValueText(g))}</span></span>
            <span class="um-obj-state">${g.completed ? '✓ Met' : '✗ Missed'}</span>
          </div>`;
      })
      .join('');

    // New personal bests (only when there was a previous record to beat).
    const prev = stats.previousRecord;
    const bestChips: string[] = [];
    if (mission && prev && camp && !camp.firstClear) {
      if (stars > prev.stars) bestChips.push(`Best stars ${starsHtml(stars)}`);
      if (prev.bestTime != null && stats.elapsedSeconds < prev.bestTime)
        bestChips.push(`Best time ${formatTime(stats.elapsedSeconds)} <small>(was ${formatTime(prev.bestTime)})</small>`);
      if (prev.fewestDrilled != null && stats.drilledCount < prev.fewestDrilled)
        bestChips.push(`Fewest drilled ${Math.round(stats.drilledCount)} <small>(was ${prev.fewestDrilled})</small>`);
      if (mission.loadout.c4Charges > 0 && prev.fewestCharges != null && stats.chargesUsed < prev.fewestCharges)
        bestChips.push(`Fewest C4 ${stats.chargesUsed} <small>(was ${prev.fewestCharges})</small>`);
      if (stats.largestDrop > prev.largestDrop)
        bestChips.push(`Largest drop ${Math.round(stats.largestDrop)} <small>(was ${Math.round(prev.largestDrop)})</small>`);
    }
    const bestsHtml = bestChips.length
      ? `<div class="um-section"><div class="um-section-label">New personal bests</div><div class="um-bests">${bestChips
          .map((c) => `<span class="um-tool" style="border-color:rgba(74,222,128,0.5);color:#bbf7d0">${c}</span>`)
          .join('')}</div></div>`
      : '';

    // Reward card
    let rewardHtml = '';
    if (camp?.rewardGranted) {
      const def = upgradeDef(camp.rewardGranted);
      rewardHtml = `
        <div class="um-newtool">
          <span class="um-glyph">${TOOL_GLYPH[camp.rewardGranted]}</span>
          <div>
            <div class="um-newtool-kicker">NEW TOOL</div>
            <div class="um-newtool-name">${esc(def.name)}</div>
            <div class="um-newtool-desc">${esc(def.summary)}</div>
            <div class="um-newtool-use">${esc(TOOL_USE[camp.rewardGranted])}</div>
          </div>
        </div>`;
    } else if (camp?.rewardNote) {
      rewardHtml = `
        <div class="um-newtool">
          <span class="um-glyph">★</span>
          <div>
            <div class="um-newtool-kicker">REWARD</div>
            <div class="um-newtool-name">${esc(camp.rewardNote)}</div>
            <div class="um-newtool-desc">Every structure in the campaign has come down.</div>
          </div>
        </div>`;
    }

    // Unlocks
    const unlockItems: string[] = [];
    if (camp) {
      const order: CampaignUnlock['kind'][] = ['act', 'finale', 'mission', 'rank'];
      const sorted = [...camp.unlocks].sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
      for (const u of sorted) {
        if (u.kind === 'tool' || u.kind === 'campaign_complete') continue;
        const d = this.describeUnlock(u);
        if (d) unlockItems.push(`<div class="um-unlock"><span class="um-tag um-tag-amber">${esc(d.tag)}</span><span>${esc(d.text)}</span></div>`);
      }
      if (camp.finaleGate) {
        const fm = getMission(camp.finaleGate.missionId);
        unlockItems.push(
          `<div class="um-unlock is-gate"><span class="um-tag">${LOCK_SVG} Finale</span><span>${esc(fm?.title ?? 'The finale')} needs ${camp.finaleGate.need}★ from this act's missions 1–5 — you have ${camp.finaleGate.have}★. Replay missions for more stars.</span></div>`
        );
      }
    }
    const unlocksHtml = unlockItems.length
      ? `<div class="um-section"><div class="um-section-label">Unlocked</div><div class="um-unlocks">${unlockItems.join('')}</div></div>`
      : '';

    const side = `${rewardHtml}${unlocksHtml}${bestsHtml}`.trim();
    const next = this.victoryNextMission(stats);
    const primary = mission
      ? next
        ? `<button type="button" class="um-btn um-btn-primary um-btn-span" data-action="next-mission" data-mission="${next.id}">Next mission · ${missionCode(next)} ${esc(next.title)} ▸</button>`
        : `<button type="button" class="um-btn um-btn-primary um-btn-span" data-action="to-campaign">Back to campaign</button>`
      : `<button type="button" class="um-btn um-btn-primary um-btn-span" data-action="next-seed">Next seed</button>`;
    const secondary = mission
      ? `
        <button type="button" class="um-btn" data-action="retry-seed">Retry</button>
        <button type="button" class="um-btn" data-action="keep-demolishing">Keep demolishing</button>
        ${next ? '<button type="button" class="um-btn" data-action="to-campaign">Campaign</button>' : ''}`
      : `
        <button type="button" class="um-btn" data-action="retry-seed">Retry seed</button>
        <button type="button" class="um-btn" data-action="keep-demolishing">Keep demolishing</button>
        <button type="button" class="um-btn" data-action="to-campaign">Campaign</button>`;
    const gridCls = mission && !next ? 'um-btn-grid' : 'um-btn-grid um-btn-grid-3';

    this.backdrop.innerHTML = `
      <div class="um-panel um-panel-wide${side ? ' has-side' : ''}" role="dialog" aria-modal="true" aria-label="${escAttr(headline)}">
        <div class="um-v-head">
          <div class="um-kicker">${mission ? `${esc(missionKicker(mission))} — ${esc(mission.title)}` : `Free play · ${esc(stats.seedCode)}`}</div>
          <h2 class="um-v-headline${campaignComplete || actComplete ? ' is-big' : ''}">${headline}</h2>
          <div class="um-stars-row" aria-label="${stars} out of 3 stars">${starHtml}</div>
          ${badges.length ? `<div class="um-v-badges">${badges.join('')}</div>` : ''}
          ${camp ? `<div class="um-v-total">Campaign <b>★ ${totalStars}</b> / ${MAX_CAMPAIGN_STARS} · ${esc(camp.rank.name)}</div>` : ''}
        </div>

        <div class="um-v-body">
          <div class="um-v-col">
            <div class="um-section">
              <div class="um-section-label">Objectives</div>
              <div class="um-obj-list">${objectives}</div>
            </div>
            <div class="um-stat-grid">
              <div class="um-stat"><span class="um-stat-label">Time</span><span class="um-stat-val">${formatTime(stats.elapsedSeconds)}</span></div>
              <div class="um-stat"><span class="um-stat-label">Drilled</span><span class="um-stat-val">${Math.round(stats.drilledCount)}</span></div>
              <div class="um-stat"><span class="um-stat-label">Largest drop</span><span class="um-stat-val">${Math.round(stats.largestDrop)}</span></div>
              <div class="um-stat"><span class="um-stat-label">${mission && mission.loadout.c4Charges > 0 ? 'C4 used · Collapse' : 'Collapsed'}</span><span class="um-stat-val">${mission && mission.loadout.c4Charges > 0 ? `${stats.chargesUsed} · ` : ''}${collapsedPct}%</span></div>
            </div>
          </div>
          ${side ? `<div class="um-v-col">${side}</div>` : ''}
        </div>

        <div class="${gridCls} um-actions-sticky">
          ${primary}
          ${secondary}
        </div>
      </div>
    `;

    const root = this.backdrop;
    root.querySelector<HTMLButtonElement>('[data-action="next-mission"]')?.addEventListener('click', (e) => {
      const id = (e.currentTarget as HTMLButtonElement).dataset.mission;
      if (id) this.callbacks.onStartMission(id);
    });
    root
      .querySelector('[data-action="next-seed"]')
      ?.addEventListener('click', () => this.callbacks.onNextSeed(this.selectedArchetype));
    root.querySelector('[data-action="retry-seed"]')?.addEventListener('click', () => this.callbacks.onRetrySeed());
    root.querySelector('[data-action="keep-demolishing"]')?.addEventListener('click', () => this.callbacks.onResume());
    root.querySelectorAll('[data-action="to-campaign"]').forEach((el) =>
      el.addEventListener('click', () =>
        this.showStart(this.currentSeed, this.selectedArchetype, true, {
          tab: mission ? 'campaign' : this.startTab === 'freeplay' ? 'freeplay' : 'campaign',
        })
      )
    );
  }

  // ─── Shared handlers ───────────────────────────────────────────────────────

  private bindSeedAndSettingsHandlers(): void {
    if (!this.backdrop) return;

    const archBtns = this.backdrop.querySelectorAll<HTMLButtonElement>('[data-archetype]');
    const seedInput = this.backdrop.querySelector<HTMLInputElement>('[data-role="seed-input"]');

    archBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const arch = btn.dataset.archetype as ArchetypeId | undefined;
        if (!arch || !ARCHETYPE_IDS.includes(arch)) return;
        this.selectedArchetype = arch;
        archBtns.forEach((b) => {
          b.classList.toggle('is-selected', b === btn);
          b.setAttribute('aria-pressed', String(b === btn));
        });
        const nextCode = generateRandomSeedCode(arch);
        this.currentSeed = nextCode;
        if (seedInput) seedInput.value = nextCode;
        this.onFreeSeedChanged();
      });
    });

    this.backdrop.querySelector('[data-action="random-seed"]')?.addEventListener('click', () => {
      const nextCode = generateRandomSeedCode(this.selectedArchetype);
      this.currentSeed = nextCode;
      if (seedInput) seedInput.value = nextCode;
      this.onFreeSeedChanged();
    });

    seedInput?.addEventListener('input', () => {
      if (this.mode !== 'start') return;
      const raw = seedInput.value.trim();
      if (!raw) return;
      const parsed = parseSeedCode(raw);
      this.currentSeed = parsed.normalized;
      if (parsed.archetype !== this.selectedArchetype) {
        this.selectedArchetype = parsed.archetype;
        archBtns.forEach((b) => {
          const on = b.dataset.archetype === parsed.archetype;
          b.classList.toggle('is-selected', on);
          b.setAttribute('aria-pressed', String(on));
        });
      }
      this.onFreeSeedChanged(700);
    });

    this.backdrop
      .querySelector('[data-action="toggle-mute"]')
      ?.addEventListener('click', () => this.callbacks.onToggleMute());

    this.backdrop
      .querySelector('[data-action="toggle-knockback"]')
      ?.addEventListener('click', () => this.callbacks.onToggleKnockback());

    this.backdrop.querySelector('[data-action="toggle-fullscreen"]')?.addEventListener('click', () => {
      void pwaController.toggleFullscreen(true);
    });

    this.backdrop.querySelector('[data-action="install-app"]')?.addEventListener('click', async () => {
      const result = await pwaController.promptInstall();
      if (result === 'ios-hint') {
        const hint = this.backdrop?.querySelector<HTMLElement>('[data-role="ios-install-hint"]');
        if (hint) {
          hint.style.display = hint.style.display === 'none' ? 'block' : 'none';
        }
      }
    });

    seedInput?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this.callbacks.onStartSeed(this.readNormalizedSeedInput());
      }
    });
  }

  /** Free Play tab: the seed changed — refresh the deploy label and preview it (debounced). */
  private onFreeSeedChanged(delayMs = 260): void {
    if (this.mode !== 'start' || this.startTab !== 'freeplay') return;
    const sub = this.backdrop?.querySelector('.um-deploy .um-btn-primary small');
    const parsed = parseSeedCode(this.currentSeed);
    if (sub) sub.textContent = `${ARCHETYPE_LABELS[parsed.archetype]} · ${parsed.normalized}`;
    this.schedulePreview({ seed: parsed.normalized }, false, delayMs);
  }

  private readNormalizedSeedInput(): string {
    const seedInput = this.backdrop?.querySelector<HTMLInputElement>('[data-role="seed-input"]');
    const raw = seedInput?.value.trim() ?? '';
    if (!raw) {
      return generateRandomSeedCode(this.selectedArchetype);
    }
    const parsed = parseSeedCode(raw);
    this.selectedArchetype = parsed.archetype;
    this.currentSeed = parsed.normalized;
    return parsed.normalized;
  }

  dispose(): void {
    this.mode = 'hidden';
    this.resetPreview();
    if (this.container) {
      this.container.classList.remove('is-active');
      this.container.innerHTML = '';
    }
    this.backdrop = null;
  }
}
