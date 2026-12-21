import {
  ARCHETYPE_IDS,
  UPGRADE_DEFS,
  getMissionRecord,
  getSeedRecord,
  getSettings,
  getTotalStars,
  isUpgradeUnlocked,
  parseSeedCode,
  updateSettings,
  type ArchetypeId,
  type GoalDef,
  type GoalProgress,
  type SaveSettings,
  type UpgradeId,
} from '../core';
import {
  ACTS,
  describeObjectiveSpec,
  getAct,
  getActMissions,
  getActStars,
  getCampaignProgress,
  getMission,
  getMissionLockState,
  getMissionStars,
  getRank,
  getRecommendedMission,
  getRewardMission,
  isActUnlocked,
  type CampaignUnlock,
  type MissionClearResult,
  type MissionDef,
} from '../campaign';
import { generateRandomSeedCode } from './seedControls';
import { pwaController } from './pwa';

export type OverlayMode = 'hidden' | 'start' | 'pause' | 'victory';

export type StartTab = 'contracts' | 'freeplay' | 'upgrades';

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
   * if not available. Used by the mission briefing; may generate the level (cached by caller).
   */
  getMissionGoals?: (missionId: string) => GoalDef[] | null;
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
}

const OVERLAY_STYLE_ID = 'undermine-overlay-style';

const OVERLAY_CSS = `
#overlay {
  font-family: ui-monospace, SFMono-Regular, 'Cascadia Mono', 'Segoe UI Mono', Menlo, Consolas, monospace;
  color: #f3f4f6;
  pointer-events: none;
}

#overlay.is-active {
  pointer-events: auto;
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

.um-panel {
  width: 100%;
  max-width: 560px;
  margin: auto 0;
  background: #14171c;
  border: 1px solid rgba(156, 163, 175, 0.35);
  border-top: 4px solid #f59e0b;
  box-shadow: 0 24px 60px rgba(0, 0, 0, 0.65);
  padding: 24px 26px;
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.um-panel-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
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
  font-size: 22px;
}

.um-tagline {
  margin: 6px 0 0;
  font-size: 12px;
  letter-spacing: 0.06em;
  color: #9ca3af;
}

.um-total-stars {
  flex-shrink: 0;
  padding: 6px 10px;
  font-size: 12px;
  font-weight: 700;
  color: #fbbf24;
  background: rgba(245, 158, 11, 0.1);
  border: 1px solid rgba(245, 158, 11, 0.45);
  letter-spacing: 0.06em;
}

.um-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.um-section-label {
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: #9ca3af;
}

.um-arch-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}

.um-arch-btn {
  appearance: none;
  cursor: pointer;
  touch-action: manipulation;
  padding: 9px 6px;
  font-family: inherit;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  background: #1f242b;
  color: #d1d5db;
  border: 1px solid rgba(156, 163, 175, 0.28);
  transition: background 100ms ease, border-color 100ms ease, color 100ms ease;
}

.um-arch-btn:hover {
  background: #272d36;
  border-color: rgba(245, 158, 11, 0.6);
}

.um-arch-btn.is-selected {
  background: rgba(245, 158, 11, 0.18);
  border-color: #f59e0b;
  color: #fef3c7;
}

.um-seed-row {
  display: flex;
  gap: 8px;
}

.um-arch-select {
  padding: 9px 10px;
  font-family: inherit;
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: #f9fafb;
  background: #0d0f12;
  border: 1px solid rgba(156, 163, 175, 0.35);
  outline: none;
  cursor: pointer;
  touch-action: manipulation;
}

.um-arch-select:focus {
  border-color: #f59e0b;
}

.um-seed-input {
  flex: 1;
  min-width: 0;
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
}

.um-seed-input:focus {
  border-color: #f59e0b;
}

.um-btn {
  appearance: none;
  cursor: pointer;
  touch-action: manipulation;
  padding: 10px 14px;
  font-family: inherit;
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  background: #232931;
  color: #f3f4f6;
  border: 1px solid rgba(156, 163, 175, 0.35);
  transition: background 100ms ease, border-color 100ms ease, transform 60ms ease;
}

.um-btn:hover {
  background: #2c343e;
  border-color: #d1d5db;
}

.um-btn:active {
  transform: translateY(1px);
}

.um-btn-primary {
  padding: 13px 18px;
  font-size: 13px;
  font-weight: 800;
  letter-spacing: 0.14em;
  background: #f59e0b;
  color: #111317;
  border: 1px solid #fbbf24;
}

.um-btn-primary:hover {
  background: #fbbf24;
  border-color: #fde68a;
}

.um-btn-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}

.um-settings-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.um-toggle-btn {
  flex: 1;
  min-width: 170px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 12px;
  font-family: inherit;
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
  padding: 2px 6px;
  background: #2b313a;
  color: #9ca3af;
}

.um-toggle-btn.is-on .um-toggle-state {
  background: #f59e0b;
  color: #111317;
}

.um-record-box {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
  padding: 10px;
  background: #0e1115;
  border: 1px solid rgba(156, 163, 175, 0.2);
}

.um-stat {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.um-stat-label {
  font-size: 10px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: #9ca3af;
}

.um-stat-val {
  font-size: 14px;
  font-weight: 800;
  font-variant-numeric: tabular-nums;
  color: #f9fafb;
}

.um-stars-row {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 14px;
  padding: 6px 0;
}

.um-victory-star {
  font-size: 38px;
  line-height: 1;
  color: #374151;
}

.um-victory-star.is-lit {
  color: #f59e0b;
  text-shadow: 0 0 18px rgba(245, 158, 11, 0.7);
  animation: um-star-pop 420ms cubic-bezier(0.2, 1.35, 0.4, 1) both;
}

.um-victory-star:nth-child(2).is-lit {
  animation-delay: 120ms;
}

.um-victory-star:nth-child(3).is-lit {
  animation-delay: 240ms;
}

@keyframes um-star-pop {
  0% {
    opacity: 0;
    transform: scale(0.35) rotate(-18deg);
  }
  100% {
    opacity: 1;
    transform: scale(1) rotate(0deg);
  }
}

.um-new-best {
  display: inline-block;
  padding: 3px 8px;
  font-size: 10px;
  font-weight: 800;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  background: #22c55e;
  color: #052e16;
}

.um-stats-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
  padding: 12px;
  background: #0e1115;
  border: 1px solid rgba(156, 163, 175, 0.25);
}

.um-footer-note {
  font-size: 10px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: #6b7280;
  text-align: center;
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

.um-btn-install:hover {
  background: #1e2d3d;
  border-color: #38bdf8;
}

.um-install-hint {
  font-size: 11px;
  line-height: 1.45;
  color: #bae6fd;
  padding: 8px 10px;
  background: rgba(14, 116, 144, 0.18);
  border: 1px solid rgba(56, 189, 248, 0.35);
}

.um-tabs {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 6px;
}

.um-tab-btn {
  padding: 8px 6px;
  font-family: inherit;
  font-size: 11px;
  font-weight: 800;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  cursor: pointer;
  touch-action: manipulation;
  background: #14181e;
  color: #9ca3af;
  border: 1px solid rgba(156, 163, 175, 0.25);
}

.um-tab-btn.is-active {
  background: rgba(245, 158, 11, 0.16);
  color: #fbbf24;
  border-color: #f59e0b;
}

.um-contracts-scroll {
  display: flex;
  flex-direction: column;
  gap: 10px;
  max-height: 260px;
  overflow-y: auto;
  padding-right: 4px;
  touch-action: pan-y;
}

.um-tier-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 10px;
  font-weight: 800;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: #9ca3af;
  margin-bottom: 5px;
}

.um-tier-lock {
  color: #f59e0b;
}

.um-contract-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
}

.um-contract-card {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 3px;
  padding: 8px 9px;
  font-family: inherit;
  text-align: left;
  cursor: pointer;
  touch-action: manipulation;
  background: #171b21;
  color: #e5e7eb;
  border: 1px solid rgba(156, 163, 175, 0.25);
  transition: border-color 120ms ease, background 120ms ease;
}

.um-contract-card:hover:not(:disabled) {
  border-color: rgba(245, 158, 11, 0.7);
  background: #1f252e;
}

.um-contract-card.is-selected {
  border-color: #f59e0b;
  background: rgba(245, 158, 11, 0.16);
}

.um-contract-card:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.um-contract-title {
  font-size: 11px;
  font-weight: 800;
  color: #f9fafb;
}

.um-contract-seed {
  font-size: 9px;
  color: #9ca3af;
  letter-spacing: 0.05em;
}

.um-contract-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
  width: 100%;
}

.um-contract-stars {
  font-size: 11px;
  color: #f59e0b;
  letter-spacing: 0.06em;
}

.um-req-badge {
  font-size: 9px;
  font-weight: 800;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  padding: 1px 5px;
  color: #fecaca;
  background: rgba(153, 27, 27, 0.45);
  border: 1px solid rgba(248, 113, 113, 0.55);
}

.um-contract-hint {
  font-size: 10px;
  color: #fbbf24;
  padding: 6px 9px;
  background: rgba(245, 158, 11, 0.08);
  border: 1px solid rgba(245, 158, 11, 0.35);
}

.um-upgrade-list {
  display: flex;
  flex-direction: column;
  gap: 7px;
  max-height: 260px;
  overflow-y: auto;
  padding-right: 4px;
  touch-action: pan-y;
}

.um-upgrade-card {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 9px 11px;
  background: #171b21;
  border: 1px solid rgba(156, 163, 175, 0.25);
  touch-action: manipulation;
}

.um-upgrade-card.is-unlocked {
  border-color: rgba(245, 158, 11, 0.55);
}

.um-upgrade-card.is-locked {
  opacity: 0.55;
}

.um-upgrade-info {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.um-upgrade-name {
  font-size: 12px;
  font-weight: 800;
  color: #f9fafb;
}

.um-upgrade-desc {
  font-size: 10px;
  color: #9ca3af;
}

.um-contract-card.is-cleared {
  border-color: rgba(34, 197, 94, 0.45);
}

.um-tier-tagline {
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: none;
  color: #6b7280;
}

.um-mission-detail {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 230px;
  overflow-y: auto;
  padding: 10px 12px;
  background: #0e1115;
  border: 1px solid rgba(156, 163, 175, 0.25);
  touch-action: pan-y;
}

.um-mission-title {
  font-size: 14px;
  font-weight: 900;
  letter-spacing: 0.06em;
  color: #f9fafb;
}

.um-mission-sub {
  font-size: 10px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: #9ca3af;
}

.um-mission-text {
  font-size: 11px;
  line-height: 1.45;
  color: #e5e7eb;
}

.um-mission-intel {
  font-size: 11px;
  line-height: 1.4;
  color: #fbbf24;
}

.um-goal-line {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  font-size: 11px;
  color: #d1d5db;
}

.um-goal-line.is-done {
  color: #86efac;
}

.um-goal-line .um-goal-star {
  color: #f59e0b;
  margin-right: 6px;
}

.um-unlock-line {
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.04em;
  color: #fde68a;
  padding: 6px 9px;
  background: rgba(245, 158, 11, 0.1);
  border: 1px solid rgba(245, 158, 11, 0.4);
}

.um-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
`;

function injectOverlayStyle(): void {
  if (typeof document === 'undefined') return;
  if (document.getElementById(OVERLAY_STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = OVERLAY_STYLE_ID;
  style.textContent = OVERLAY_CSS;
  document.head.appendChild(style);
}

function formatTime(totalSeconds: number): string {
  const safe = Math.max(0, totalSeconds);
  const mins = Math.floor(safe / 60);
  const secs = Math.floor(safe % 60);
  const tenths = Math.floor((safe - Math.floor(safe)) * 10);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${tenths}`;
}

function starText(stars: number): string {
  const n = Math.max(0, Math.min(3, Math.round(stars)));
  return '★'.repeat(n) + '☆'.repeat(3 - n);
}

function upgradeName(id: UpgradeId): string {
  return UPGRADE_DEFS.find((u) => u.id === id)?.name ?? id;
}

function missionCode(m: MissionDef): string {
  return `${m.actIndex}-${m.index}`;
}

export class OverlayController {
  private container: HTMLElement | null;
  private backdrop: HTMLDivElement | null = null;
  private callbacks: OverlayCallbacks;
  private mode: OverlayMode = 'hidden';
  private settings: SaveSettings;
  private selectedArchetype: ArchetypeId = 'ARCH';
  private currentSeed = 'ARCH-4821';
  private hasActiveLevel = false;
  private startTab: StartTab = 'contracts';
  /** Mission highlighted in the Contracts tab. */
  private selectedMissionId: string | null = null;
  /** Mission of the active level (null = free play). */
  private activeMissionId: string | null = null;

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

  syncSettings(settings: SaveSettings): void {
    this.settings = { ...settings };
    if (!this.backdrop) return;

    const muteBtn = this.backdrop.querySelector<HTMLButtonElement>('[data-action="toggle-mute"]');
    if (muteBtn) {
      muteBtn.classList.toggle('is-on', !settings.muted);
      const state = muteBtn.querySelector('.um-toggle-state');
      if (state) state.textContent = settings.muted ? 'MUTED' : 'ON';
    }

    const kbBtn = this.backdrop.querySelector<HTMLButtonElement>(
      '[data-action="toggle-knockback"]'
    );
    if (kbBtn) {
      kbBtn.classList.toggle('is-on', settings.rubbleKnockback);
      const state = kbBtn.querySelector('.um-toggle-state');
      if (state) state.textContent = settings.rubbleKnockback ? 'ON' : 'OFF';
    }
  }

  /**
   * Start / mission-select screen. `opts.missionId` = mission of the active level (null for
   * free play; omitted = unchanged); `opts.selectMissionId` highlights a mission in the
   * Contracts tab; `opts.tab` switches tab.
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
    this.setActive(true);
    this.renderStart();
  }

  showPause(currentSeed: string, archetype: ArchetypeId, missionId?: string | null): void {
    this.mode = 'pause';
    this.currentSeed = currentSeed;
    this.selectedArchetype = archetype;
    if (missionId !== undefined) this.activeMissionId = missionId;
    this.hasActiveLevel = true;
    this.setActive(true);
    this.renderPause();
  }

  showVictory(stats: VictoryStats): void {
    this.mode = 'victory';
    this.currentSeed = stats.seedCode;
    this.selectedArchetype = parseSeedCode(stats.seedCode).archetype;
    this.activeMissionId = stats.missionId ?? null;
    if (stats.missionId) this.selectedMissionId = stats.campaign?.nextMissionId ?? stats.missionId;
    this.hasActiveLevel = true;
    this.setActive(true);
    this.renderVictory(stats);
  }

  hide(): void {
    this.mode = 'hidden';
    this.setActive(false);
  }

  private setActive(active: boolean): void {
    if (this.container) {
      this.container.classList.toggle('is-active', active);
    }
    if (this.backdrop) {
      this.backdrop.classList.toggle('is-hidden', !active);
    }
  }

  private renderArchetypeButtons(): string {
    return ARCHETYPE_IDS.map((id) => {
      const selected = id === this.selectedArchetype ? ' is-selected' : '';
      return `<button type="button" class="um-arch-btn${selected}" data-archetype="${id}">${id}</button>`;
    }).join('');
  }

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
        </button>
      `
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

  private renderArchetypeSelectOptions(): string {
    return ARCHETYPE_IDS.map((id) => {
      const selected = id === this.selectedArchetype ? ' selected' : '';
      return `<option value="${id}"${selected}>${id}</option>`;
    }).join('');
  }

  private lockLabel(missionId: string): string {
    const p = getCampaignProgress();
    const lock = getMissionLockState(p, missionId);
    switch (lock.reason) {
      case null:
        return '';
      case 'act_locked':
        return 'Act locked';
      case 'previous_mission': {
        const prev = getMission(lock.requiresMissionId);
        return prev ? `Clear ${prev.title}` : 'Locked';
      }
      case 'finale_stars':
        return `Needs ${lock.gateNeeded}★ (${lock.gateStars}/${lock.gateNeeded})`;
    }
  }

  private renderContractsTab(): string {
    const p = getCampaignProgress();
    const selected = getMission(this.selectedMissionId) ?? getRecommendedMission(p);
    this.selectedMissionId = selected.id;
    const acts = ACTS.map((act) => {
      const unlocked = isActUnlocked(p, act.id);
      const stars = getActStars(p, act.id);
      const prevFinale = act.index > 1 ? getActMissions(ACTS[act.index - 2].id).find((m) => m.finale) : undefined;
      const headRight = unlocked
        ? `★ ${stars.earned}/${stars.max}`
        : `🔒 Clear ${this.escapeHtml(prevFinale?.title ?? 'previous act')}`;
      const cards = getActMissions(act.id)
        .map((m) => {
          const lock = getMissionLockState(p, m.id);
          const s = getMissionStars(p, m.id);
          const cls = [
            'um-contract-card',
            m.id === selected.id ? 'is-selected' : '',
            s > 0 ? 'is-cleared' : '',
          ]
            .filter(Boolean)
            .join(' ');
          const status = lock.unlocked ? starText(s) : `🔒 ${this.escapeHtml(this.lockLabel(m.id))}`;
          return `
            <button type="button" class="${cls}" data-mission-id="${m.id}">
              <span class="um-contract-title">${missionCode(m)} · ${this.escapeHtml(m.title)}${m.finale ? ' (Finale)' : ''}</span>
              <span class="um-contract-seed">${this.escapeHtml(m.structure)}</span>
              <span class="um-contract-meta"><span class="um-contract-stars">${status}</span></span>
            </button>
          `;
        })
        .join('');
      return `
        <div>
          <div class="um-tier-head">
            <span>Act ${act.index} · ${this.escapeHtml(act.name)} <span class="um-tier-tagline">${this.escapeHtml(act.tagline)}</span></span>
            <span class="um-tier-lock">${headRight}</span>
          </div>
          <div class="um-contract-grid">${cards}</div>
        </div>
      `;
    }).join('');
    return `
      <div class="um-contracts-scroll">${acts}</div>
      ${this.renderMissionDetail(selected)}
    `;
  }

  private renderMissionDetail(m: MissionDef): string {
    const act = getAct(m.act);
    const goals = this.callbacks.getMissionGoals?.(m.id) ?? null;
    const objectives = m.objectives
      .map((spec, i) => {
        const label = goals?.[i]?.label ?? describeObjectiveSpec(spec);
        return `<div class="um-goal-line"><span><span class="um-goal-star">${'★'.repeat(i + 1)}</span>${this.escapeHtml(label)}</span></div>`;
      })
      .join('');
    const c4 = m.loadout.c4Charges;
    const shaped = c4 > 0 && isUpgradeUnlocked('shapedC4') ? ' (+1 Shaped C4)' : '';
    const loadout = `Drill · Burst${c4 > 0 ? ` · C4 ×${c4}${shaped}` : ' · no C4'}`;
    const armor = m.blueprint.armor === 'heavy' ? 'Heavy armor — C4 required' : m.blueprint.armor === 'light' ? 'Light armor' : 'No steel';
    const reward = m.reward
      ? `Reward: ${this.escapeHtml(upgradeName(m.reward))}`
      : m.rewardNote
        ? `Reward: ${this.escapeHtml(m.rewardNote)}`
        : '';
    const rec = getMissionRecord(m.id);
    const best = rec
      ? `Best: ${starText(rec.stars)} · ${rec.bestTime != null ? formatTime(rec.bestTime) : '—'} · ${rec.fewestDrilled ?? '—'} drilled`
      : 'Not cleared yet';
    return `
      <div class="um-mission-detail" data-role="mission-detail">
        <div class="um-mission-title">${missionCode(m)} · ${this.escapeHtml(m.title)}</div>
        <div class="um-mission-sub">Act ${act.index} · ${this.escapeHtml(act.name)} · ${this.escapeHtml(m.structure)} · ${armor}</div>
        <div class="um-mission-text">${this.escapeHtml(m.briefing)}</div>
        <div class="um-mission-intel">Intel: ${this.escapeHtml(m.intel)}</div>
        ${objectives}
        <div class="um-mission-sub">Loadout: ${loadout}${reward ? ` · ${reward}` : ''}</div>
        <div class="um-mission-sub">${best}</div>
      </div>
    `;
  }

  private renderUpgradesTab(): string {
    const disabled = new Set(this.settings.disabledUpgrades ?? []);
    return `
      <div class="um-upgrade-list">
        ${UPGRADE_DEFS.map((u) => {
          const unlocked = isUpgradeUnlocked(u.id);
          const enabled = unlocked && !disabled.has(u.id);
          const source = getRewardMission(u.id);
          return `
            <div class="um-upgrade-card ${unlocked ? 'is-unlocked' : 'is-locked'}">
              <div class="um-upgrade-info">
                <span class="um-upgrade-name">${this.escapeHtml(u.name)}</span>
                <span class="um-upgrade-desc">${this.escapeHtml(u.summary)}</span>
              </div>
              ${
                unlocked
                  ? `<button type="button" class="um-btn" data-toggle-upgrade="${u.id}">${enabled ? 'ON' : 'OFF'}</button>`
                  : `<span class="um-toggle-state">${source ? `Clear ${missionCode(source)} ${this.escapeHtml(source.title)}` : 'Locked'}</span>`
              }
            </div>
          `;
        }).join('')}
      </div>
    `;
  }

  private renderStart(): void {
    if (!this.backdrop) return;
    this.settings = getSettings();
    const totalStars = getTotalStars();
    const rank = getRank(totalStars);
    const unlockedCount = UPGRADE_DEFS.filter((u) => isUpgradeUnlocked(u.id)).length;

    let tabBody = '';
    let selectedMission: MissionDef | undefined;
    let missionLocked = false;
    if (this.startTab === 'contracts') {
      tabBody = this.renderContractsTab();
      selectedMission = getMission(this.selectedMissionId);
      missionLocked = selectedMission ? !getMissionLockState(getCampaignProgress(), selectedMission.id).unlocked : true;
    } else if (this.startTab === 'upgrades') {
      tabBody = this.renderUpgradesTab();
    } else {
      tabBody = `
        <div class="um-section">
          <div class="um-section-label">Archetype Blueprint</div>
          <div class="um-arch-grid">${this.renderArchetypeButtons()}</div>
        </div>

        <div class="um-section">
          <div class="um-section-label">Custom Seed</div>
          <div class="um-seed-row">
            <select
              class="um-arch-select"
              data-role="archetype-select"
              aria-label="Structure Archetype"
            >
              ${this.renderArchetypeSelectOptions()}
            </select>
            <input
              id="um-seed-input-start"
              name="seed"
              type="text"
              class="um-seed-input"
              data-role="seed-input"
              value="${this.escapeAttr(this.currentSeed)}"
              spellcheck="false"
              maxlength="24"
            />
            <button type="button" class="um-btn" data-action="random-seed">Random</button>
          </div>
        </div>

        <div class="um-section">
          <div class="um-section-label">Settings</div>
          ${this.renderSettingsToggles()}
        </div>
      `;
    }

    let startLabel = 'Deploy Free Play';
    if (this.startTab === 'contracts' && selectedMission) {
      startLabel = missionLocked
        ? `Locked: ${this.lockLabel(selectedMission.id)}`
        : `Deploy: ${selectedMission.title}`;
    } else if (this.startTab === 'upgrades') {
      startLabel = 'Deploy Free Play';
    }
    const startDisabled = this.startTab === 'contracts' && (missionLocked || !selectedMission);

    const versionTag = pwaController.getUpdatingToVersion()
      ? `Updating to v${pwaController.getUpdatingToVersion()}...`
      : `v${pwaController.getVersion()}`;

    const startBtn = (primary: boolean): string => `
      <button type="button" class="um-btn${primary ? ' um-btn-primary' : ''}" data-action="start-demolition"${startDisabled ? ' disabled' : ''}>
        ${this.escapeHtml(startLabel)}
      </button>`;

    const actionButtons = this.hasActiveLevel
      ? `
        <div class="um-btn-grid">
          <button type="button" class="um-btn um-btn-primary" data-action="resume-demolition">
            Resume Demolition
          </button>
          ${startBtn(false)}
        </div>
      `
      : startBtn(true);

    this.backdrop.innerHTML = `
      <div class="um-panel" role="dialog" aria-modal="true" aria-label="UNDERMINE Start">
        <div class="um-panel-header">
          <div>
            <h1 class="um-title">UNDERMINE</h1>
            <p class="um-tagline">Read the load paths. Bore the weak substrate. Bring it down. <span style="opacity:0.6">· ${versionTag}</span></p>
          </div>
          <div class="um-total-stars">★ ${totalStars} · ${this.escapeHtml(rank.name)}</div>
        </div>

        <div class="um-tabs">
          <button type="button" class="um-tab-btn${this.startTab === 'contracts' ? ' is-active' : ''}" data-start-tab="contracts">Contracts</button>
          <button type="button" class="um-tab-btn${this.startTab === 'freeplay' ? ' is-active' : ''}" data-start-tab="freeplay">Free Play</button>
          <button type="button" class="um-tab-btn${this.startTab === 'upgrades' ? ' is-active' : ''}" data-start-tab="upgrades">Upgrades (${unlockedCount}/${UPGRADE_DEFS.length})</button>
        </div>

        ${tabBody}

        ${actionButtons}

        ${this.renderInstallControl()}

        <div class="um-footer-note">
          WASD Move · Mouse Look · LMB Drill · RMB/E Burst · [G] Plant C4 · [X] Detonate · Q Scan · F Fullscreen · M Mute
        </div>
      </div>
    `;

    this.bindSeedAndSettingsHandlers();

    this.backdrop.querySelectorAll<HTMLButtonElement>('[data-start-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextTab = btn.dataset.startTab as StartTab | undefined;
        if (nextTab && nextTab !== this.startTab) {
          this.startTab = nextTab;
          this.renderStart();
        }
      });
    });

    this.backdrop.querySelectorAll<HTMLButtonElement>('[data-mission-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.missionId;
        if (!id) return;
        // Keep the list scroll position across the re-render.
        const scroll = this.backdrop?.querySelector('.um-contracts-scroll')?.scrollTop ?? 0;
        this.selectedMissionId = id;
        this.renderStart();
        const list = this.backdrop?.querySelector('.um-contracts-scroll');
        if (list) list.scrollTop = scroll;
      });
    });

    this.backdrop.querySelectorAll<HTMLButtonElement>('[data-toggle-upgrade]').forEach((btn) => {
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

    this.backdrop
      .querySelector<HTMLButtonElement>('[data-action="resume-demolition"]')
      ?.addEventListener('click', () => this.callbacks.onResume());

    this.backdrop
      .querySelector<HTMLButtonElement>('[data-action="start-demolition"]')
      ?.addEventListener('click', () => {
        if (this.startTab === 'contracts') {
          const id = this.selectedMissionId;
          if (id && getMissionLockState(getCampaignProgress(), id).unlocked) {
            this.callbacks.onStartMission(id);
          }
          return;
        }
        const code = this.startTab === 'freeplay' ? this.readNormalizedSeedInput() : this.currentSeed;
        this.callbacks.onStartSeed(code);
      });

    // Bring the selected mission card into view on first render.
    const sel = this.backdrop.querySelector<HTMLElement>('.um-contract-card.is-selected');
    const list = this.backdrop.querySelector<HTMLElement>('.um-contracts-scroll');
    if (sel && list && list.scrollTop === 0) {
      list.scrollTop = Math.max(0, sel.offsetTop - list.offsetTop - 40);
    }
  }

  private renderPause(): void {
    if (!this.backdrop) return;
    const mission = getMission(this.activeMissionId);
    if (mission) {
      this.renderMissionPause(mission);
      return;
    }
    const totalStars = getTotalStars();
    const parsed = parseSeedCode(this.currentSeed);
    const seedKey = `${parsed.archetype}:${parsed.normalized}`;
    const record = getSeedRecord(seedKey) ?? getSeedRecord(this.currentSeed);

    const bestTimeStr = record?.bestTime != null ? formatTime(record.bestTime) : '—';
    const bestDrillStr = record?.fewestDrilled != null ? String(record.fewestDrilled) : '—';
    const bestStars = record?.stars ?? 0;

    this.backdrop.innerHTML = `
      <div class="um-panel" role="dialog" aria-modal="true" aria-label="Paused">
        <div class="um-panel-header">
          <div>
            <h2 class="um-title um-title-sm">PAUSED</h2>
            <p class="um-tagline">Free play seed: <strong>${this.escapeHtml(this.currentSeed)}</strong></p>
          </div>
          <div class="um-total-stars">★ ${totalStars}</div>
        </div>

        <div class="um-btn-grid">
          <button type="button" class="um-btn um-btn-primary" data-action="resume">Resume</button>
          <button type="button" class="um-btn" data-action="retry-seed">Retry Seed (R)</button>
          <button type="button" class="um-btn" data-action="next-seed">Next Seed (N)</button>
          <button type="button" class="um-btn" data-action="load-seed">Load Seed</button>
        </div>

        <button type="button" class="um-btn" data-action="open-contracts">
          Campaign &amp; Upgrades
        </button>

        <div class="um-section">
          <div class="um-section-label">Archetype / Seed Switcher</div>
          <div class="um-arch-grid">${this.renderArchetypeButtons()}</div>
          <div class="um-seed-row">
            <input
              id="um-seed-input-pause"
              name="seed"
              type="text"
              class="um-seed-input"
              data-role="seed-input"
              value="${this.escapeAttr(this.currentSeed)}"
              spellcheck="false"
              maxlength="24"
            />
            <button type="button" class="um-btn" data-action="random-seed">Random</button>
          </div>
        </div>

        <div class="um-section">
          <div class="um-section-label">Seed Best Record</div>
          <div class="um-record-box">
            <div class="um-stat">
              <span class="um-stat-label">Stars</span>
              <span class="um-stat-val">${starText(bestStars)}</span>
            </div>
            <div class="um-stat">
              <span class="um-stat-label">Best Time</span>
              <span class="um-stat-val">${bestTimeStr}</span>
            </div>
            <div class="um-stat">
              <span class="um-stat-label">Fewest Drilled</span>
              <span class="um-stat-val">${bestDrillStr}</span>
            </div>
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

  private renderMissionPause(mission: MissionDef): void {
    if (!this.backdrop) return;
    const totalStars = getTotalStars();
    const rec = getMissionRecord(mission.id);
    const goals = this.callbacks.getMissionGoals?.(mission.id) ?? null;
    const objectives = mission.objectives
      .map((spec, i) => {
        const label = goals?.[i]?.label ?? describeObjectiveSpec(spec);
        return `<div class="um-goal-line"><span><span class="um-goal-star">${'★'.repeat(i + 1)}</span>${this.escapeHtml(label)}</span></div>`;
      })
      .join('');

    this.backdrop.innerHTML = `
      <div class="um-panel" role="dialog" aria-modal="true" aria-label="Paused">
        <div class="um-panel-header">
          <div>
            <h2 class="um-title um-title-sm">PAUSED</h2>
            <p class="um-tagline">Mission ${missionCode(mission)} · <strong>${this.escapeHtml(mission.title)}</strong> · ${this.escapeHtml(mission.structure)}</p>
          </div>
          <div class="um-total-stars">★ ${totalStars}</div>
        </div>

        <div class="um-btn-grid">
          <button type="button" class="um-btn um-btn-primary" data-action="resume">Resume</button>
          <button type="button" class="um-btn" data-action="retry-seed">Retry Mission (R)</button>
        </div>

        <button type="button" class="um-btn" data-action="open-contracts">
          Mission Select &amp; Upgrades
        </button>

        <div class="um-mission-detail">
          <div class="um-mission-intel">Intel: ${this.escapeHtml(mission.intel)}</div>
          ${objectives}
          <div class="um-mission-sub">Best: ${rec ? `${starText(rec.stars)} · ${rec.bestTime != null ? formatTime(rec.bestTime) : '—'}` : 'not cleared yet'}</div>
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
          this.showStart(this.currentSeed, this.selectedArchetype, true);
        }
      });
  }

  private describeUnlock(u: CampaignUnlock): string {
    switch (u.kind) {
      case 'mission': {
        const m = getMission(u.missionId);
        return m ? `Unlocked: ${missionCode(m)} ${m.title}` : '';
      }
      case 'finale': {
        const m = getMission(u.missionId);
        return m ? `Finale unlocked: ${m.title}` : '';
      }
      case 'act': {
        const a = getAct(u.actId);
        return `Act ${a.index} unlocked: ${a.name}`;
      }
      case 'tool':
        return `New tool: ${upgradeName(u.upgradeId)}`;
      case 'rank':
        return `New rank: ${u.rank.name}`;
      case 'campaign_complete':
        return 'Campaign complete — Meridian is flat';
    }
  }

  private renderVictory(stats: VictoryStats): void {
    if (!this.backdrop) return;
    const totalStars = getTotalStars();
    const collapsedPct = Math.max(0, Math.min(100, Math.round(stats.collapsedRatio * 100)));
    const stars = Math.max(1, Math.min(3, Math.round(stats.stars)));
    const mission = getMission(stats.missionId);
    const camp = stats.campaign;

    const starHtml = [1, 2, 3]
      .map((i) => `<span class="um-victory-star${i <= stars ? ' is-lit' : ''}">★</span>`)
      .join('');

    const goalsHtml = stats.goals
      .map(
        (g) => `
        <div class="um-goal-line${g.completed ? ' is-done' : ''}">
          <span><span class="um-goal-star">${'★'.repeat(g.goal.star)}</span>${this.escapeHtml(g.goal.label)}</span>
          <span>${g.completed ? '✓' : '✗'}</span>
        </div>`
      )
      .join('');

    const unlockLines: string[] = [];
    if (camp) {
      if (camp.rewardGranted) {
        const def = UPGRADE_DEFS.find((u) => u.id === camp.rewardGranted);
        unlockLines.push(`Reward: ${def?.name ?? camp.rewardGranted}${def ? ` — ${def.summary}` : ''}`);
      }
      if (camp.rewardNote) unlockLines.push(`Reward: ${camp.rewardNote}`);
      for (const u of camp.unlocks) {
        if (u.kind === 'tool' && u.upgradeId === camp.rewardGranted) continue;
        const line = this.describeUnlock(u);
        if (line) unlockLines.push(line);
      }
      if (camp.finaleGate) {
        const fm = getMission(camp.finaleGate.missionId);
        unlockLines.push(
          `${fm?.title ?? 'Finale'} needs ${camp.finaleGate.need}★ from this act's first five missions (${camp.finaleGate.have}/${camp.finaleGate.need}) — replay for more stars`
        );
      }
    }
    const unlocksHtml = unlockLines.map((l) => `<div class="um-unlock-line">${this.escapeHtml(l)}</div>`).join('');

    const nextMission = getMission(camp?.nextMissionId);
    const primaryButton = mission
      ? nextMission
        ? `<button type="button" class="um-btn um-btn-primary" data-action="next-mission" data-mission="${nextMission.id}">Next Mission: ${this.escapeHtml(nextMission.title)}</button>`
        : `<button type="button" class="um-btn um-btn-primary" data-action="choose-archetype">Mission Select</button>`
      : `<button type="button" class="um-btn um-btn-primary" data-action="next-seed">Next Seed</button>`;

    this.backdrop.innerHTML = `
      <div class="um-panel" role="dialog" aria-modal="true" aria-label="Level Clear">
        <div class="um-panel-header">
          <div>
            <h2 class="um-title um-title-sm">${mission ? 'MISSION CLEARED' : 'STRUCTURE CLEARED'}</h2>
            <p class="um-tagline">
              ${mission ? `${missionCode(mission)} · ${this.escapeHtml(mission.title)}` : this.escapeHtml(stats.seedCode)}
              ${stats.isNewBest ? ' · <span class="um-new-best">New Best</span>' : ''}
            </p>
          </div>
          <div class="um-total-stars">★ ${totalStars}${camp ? ` · ${this.escapeHtml(camp.rank.name)}` : ''}</div>
        </div>

        <div class="um-stars-row" aria-label="${stars} out of 3 stars">${starHtml}</div>

        <div class="um-section">${goalsHtml}</div>

        ${unlocksHtml}

        <div class="um-stats-grid">
          <div class="um-stat">
            <span class="um-stat-label">Time</span>
            <span class="um-stat-val">${formatTime(stats.elapsedSeconds)}</span>
          </div>
          <div class="um-stat">
            <span class="um-stat-label">Drilled Voxels</span>
            <span class="um-stat-val">${Math.round(stats.drilledCount)}</span>
          </div>
          <div class="um-stat">
            <span class="um-stat-label">Largest Single Drop</span>
            <span class="um-stat-val">${Math.round(stats.largestDrop)}</span>
          </div>
          <div class="um-stat">
            <span class="um-stat-label">${mission && mission.loadout.c4Charges > 0 ? 'C4 Used · % Collapsed' : '% Collapsed'}</span>
            <span class="um-stat-val">${mission && mission.loadout.c4Charges > 0 ? `${stats.chargesUsed} · ` : ''}${collapsedPct}%</span>
          </div>
        </div>

        <div class="um-btn-grid">
          ${primaryButton}
          <button type="button" class="um-btn" data-action="retry-seed">
            ${mission ? 'Retry Mission' : 'Retry Seed'}
          </button>
          <button type="button" class="um-btn" data-action="keep-demolishing">
            Keep Demolishing
          </button>
          <button type="button" class="um-btn" data-action="choose-archetype">
            ${mission ? 'Mission Select' : 'Campaign &amp; Upgrades'}
          </button>
        </div>
      </div>
    `;

    this.backdrop
      .querySelector<HTMLButtonElement>('[data-action="next-mission"]')
      ?.addEventListener('click', (e) => {
        const id = (e.currentTarget as HTMLButtonElement).dataset.mission;
        if (id) this.callbacks.onStartMission(id);
      });
    this.backdrop
      .querySelector('[data-action="next-seed"]')
      ?.addEventListener('click', () => this.callbacks.onNextSeed(this.selectedArchetype));
    this.backdrop
      .querySelector('[data-action="retry-seed"]')
      ?.addEventListener('click', () => this.callbacks.onRetrySeed());
    this.backdrop
      .querySelector('[data-action="keep-demolishing"]')
      ?.addEventListener('click', () => this.callbacks.onResume());
    this.backdrop.querySelectorAll('[data-action="choose-archetype"]').forEach((el) =>
      el.addEventListener('click', () =>
        this.showStart(this.currentSeed, this.selectedArchetype, true, {
          tab: mission ? 'contracts' : this.startTab,
        })
      )
    );
  }

  private bindSeedAndSettingsHandlers(): void {
    if (!this.backdrop) return;

    const archBtns = this.backdrop.querySelectorAll<HTMLButtonElement>('[data-archetype]');
    const archSelect = this.backdrop.querySelector<HTMLSelectElement>(
      '[data-role="archetype-select"]'
    );
    const seedInput = this.backdrop.querySelector<HTMLInputElement>('[data-role="seed-input"]');

    archBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const arch = btn.dataset.archetype as ArchetypeId | undefined;
        if (!arch || !ARCHETYPE_IDS.includes(arch)) return;
        this.selectedArchetype = arch;
        archBtns.forEach((b) => b.classList.toggle('is-selected', b === btn));
        if (archSelect) archSelect.value = arch;
        const nextCode = generateRandomSeedCode(arch);
        this.currentSeed = nextCode;
        if (seedInput) seedInput.value = nextCode;
      });
    });

    archSelect?.addEventListener('change', () => {
      const arch = archSelect.value as ArchetypeId;
      if (!ARCHETYPE_IDS.includes(arch)) return;
      this.selectedArchetype = arch;
      archBtns.forEach((b) => b.classList.toggle('is-selected', b.dataset.archetype === arch));
      const nextCode = generateRandomSeedCode(arch);
      this.currentSeed = nextCode;
      if (seedInput) seedInput.value = nextCode;
    });

    this.backdrop
      .querySelector('[data-action="random-seed"]')
      ?.addEventListener('click', () => {
        const nextCode = generateRandomSeedCode(this.selectedArchetype);
        this.currentSeed = nextCode;
        if (seedInput) seedInput.value = nextCode;
      });

    this.backdrop
      .querySelector('[data-action="toggle-mute"]')
      ?.addEventListener('click', () => this.callbacks.onToggleMute());

    this.backdrop
      .querySelector('[data-action="toggle-knockback"]')
      ?.addEventListener('click', () => this.callbacks.onToggleKnockback());

    this.backdrop
      .querySelector('[data-action="toggle-fullscreen"]')
      ?.addEventListener('click', () => {
        void pwaController.toggleFullscreen(true);
      });

    this.backdrop
      .querySelector('[data-action="install-app"]')
      ?.addEventListener('click', async () => {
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

  private escapeHtml(str: string): string {
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  private escapeAttr(str: string): string {
    return this.escapeHtml(str).replace(/"/g, '&quot;');
  }

  dispose(): void {
    this.mode = 'hidden';
    if (this.container) {
      this.container.classList.remove('is-active');
      this.container.innerHTML = '';
    }
    this.backdrop = null;
  }
}
