import { MATERIALS, VoxelMaterial, type GoalProgress, type LevelConfig } from '../core';
import { getMission } from '../campaign/missions';
import { goalLiveStatus } from './goalStatus';

/** Mission title card shown when a mission is deployed. */
export interface MissionCardInfo {
  /** e.g. "ACT II · 3". */
  kicker: string;
  title: string;
  /** Primary objective label. */
  objective: string;
  intel: string;
}

export interface HudProgressData {
  goals: GoalProgress[];
  collapsedRatio: number;
  drilledCount: number;
  drillBudget: number;
  elapsedSeconds: number;
}

export interface HudC4State {
  unlocked: boolean;
  /** 'fixed' = level loadout (pips, no recharge); 'recharge' = free-play pack. */
  mode?: 'disabled' | 'recharge' | 'fixed';
  availableCharges: number;
  maxCharges: number;
  plantedCount: number;
  /** Fixed loadouts: charges already detonated. */
  spentCount?: number;
  rechargeProgress: number;
  /** A detonation sequence is running. */
  sequenceActive?: boolean;
}

export type ToastAccent = 'amber' | 'green' | 'red';

const HUD_STYLE_ID = 'undermine-hud-style';
const RING_RADIUS = 21;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

const HUD_CSS = `
#hud {
  font-family: ui-monospace, SFMono-Regular, 'Cascadia Mono', 'Segoe UI Mono', Menlo, Consolas, monospace;
  color: #f3f4f6;
  pointer-events: none;
  user-select: none;
}

.um-hud-root {
  position: relative;
  width: 100%;
  height: 100%;
  pointer-events: none;
}

.um-hud-root.is-hidden {
  display: none;
}

/* Top-left status cluster */
.um-hud-status {
  position: absolute;
  top: 16px;
  left: 16px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 224px;
  padding: 10px 12px;
  background: rgba(18, 21, 25, 0.84);
  border: 1px solid rgba(156, 163, 175, 0.3);
  border-left: 3px solid #f59e0b;
  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.35);
}

.um-hud-status-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  font-size: 11px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}

.um-seed-badge {
  font-size: 12px;
  font-weight: 700;
  color: #f59e0b;
  letter-spacing: 0.1em;
}

.um-hud-timer {
  font-size: 12px;
  font-weight: 600;
  color: #e5e7eb;
  font-variant-numeric: tabular-nums;
}

.um-mute-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 10px;
  font-weight: 700;
  padding: 2px 6px;
  border: 1px solid rgba(156, 163, 175, 0.35);
  color: #d1d5db;
  background: rgba(31, 41, 55, 0.7);
}

.um-mute-badge.is-muted {
  color: #fca5a5;
  border-color: rgba(239, 68, 68, 0.55);
  background: rgba(127, 29, 29, 0.45);
}

.um-bar-block {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.um-bar-track {
  width: 100%;
  height: 7px;
  background: rgba(55, 65, 81, 0.8);
  border: 1px solid rgba(156, 163, 175, 0.25);
  overflow: hidden;
}

.um-bar-fill {
  height: 100%;
  width: 0%;
  background: #f59e0b;
  transition: width 110ms linear;
}

.um-drilled-val {
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  color: #e5e7eb;
}

.um-drilled-val.is-warn {
  color: #fbbf24;
}

.um-drilled-val.is-over {
  color: #f87171;
}

/* Top-right 3-goal tracker */
.um-hud-goals {
  position: absolute;
  top: 16px;
  right: 16px;
  display: flex;
  flex-direction: column;
  gap: 7px;
  width: 318px;
  max-width: calc(50vw - 24px);
  padding: 10px 12px;
  background: rgba(18, 21, 25, 0.86);
  border: 1px solid rgba(156, 163, 175, 0.3);
  border-right: 3px solid #9ca3af;
  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.35);
}

.um-goals-title {
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: #9ca3af;
  padding-bottom: 4px;
  border-bottom: 1px solid rgba(156, 163, 175, 0.2);
}

.um-goal-item {
  display: grid;
  grid-template-columns: 30px minmax(0, 1fr) auto;
  align-items: start;
  column-gap: 7px;
  font-size: 11px;
  line-height: 1.3;
  color: #d1d5db;
}

.um-goal-item.is-done {
  color: #fef3c7;
}

.um-goal-item.is-failed {
  color: #9ca3af;
}

.um-goal-stars {
  font-size: 11px;
  letter-spacing: -1px;
  color: #4b5563;
  white-space: nowrap;
}

.um-goal-item.is-done .um-goal-stars {
  color: #f59e0b;
  text-shadow: 0 0 8px rgba(245, 158, 11, 0.65);
}

.um-goal-item.is-failed .um-goal-stars {
  color: #7f1d1d;
}

.um-goal-label {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  overflow-wrap: anywhere;
}

.um-goal-item.is-failed .um-goal-label {
  text-decoration: line-through;
  text-decoration-color: rgba(248, 113, 113, 0.7);
}

.um-goal-count {
  font-size: 11px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  color: #9ca3af;
  white-space: nowrap;
  text-align: right;
}

.um-goal-item.is-done .um-goal-count {
  color: #f59e0b;
}

.um-goal-item.is-failed .um-goal-count {
  color: #f87171;
}

.um-goal-item.is-track .um-goal-count {
  color: #86efac;
}

/* Mission start title card (never takes input) */
.um-mission-card {
  position: absolute;
  top: 19%;
  left: 50%;
  width: min(560px, calc(100vw - 32px));
  transform: translate(-50%, 0);
  padding: 14px 20px 15px;
  background: linear-gradient(90deg, rgba(14, 17, 21, 0.0), rgba(14, 17, 21, 0.88) 12%, rgba(14, 17, 21, 0.88) 88%, rgba(14, 17, 21, 0.0));
  text-align: center;
  pointer-events: none;
  opacity: 0;
  visibility: hidden;
}

.um-mission-card.is-visible {
  visibility: visible;
  animation: um-card-life var(--um-card-ms, 5200ms) ease both;
}

@keyframes um-card-life {
  0% { opacity: 0; transform: translate(-50%, -8px); }
  8% { opacity: 1; transform: translate(-50%, 0); }
  78% { opacity: 1; transform: translate(-50%, 0); }
  100% { opacity: 0; transform: translate(-50%, 0); }
}

@media (prefers-reduced-motion: reduce) {
  @keyframes um-card-life {
    0% { opacity: 0; }
    6% { opacity: 1; }
    80% { opacity: 1; }
    100% { opacity: 0; }
  }
}

.um-mc-kicker {
  font-size: 11px;
  font-weight: 800;
  letter-spacing: 0.22em;
  color: #f59e0b;
}

.um-mc-title {
  margin-top: 4px;
  font-size: 30px;
  font-weight: 900;
  letter-spacing: 0.12em;
  color: #f9fafb;
  line-height: 1.05;
  text-shadow: 0 2px 14px rgba(0, 0, 0, 0.6);
}

.um-mc-rule {
  width: 64px;
  height: 2px;
  margin: 9px auto 8px;
  background: #f59e0b;
}

.um-mc-objective {
  font-size: 13px;
  font-weight: 700;
  color: #fef3c7;
  letter-spacing: 0.04em;
}

.um-mc-objective .um-mc-star {
  color: #f59e0b;
  margin-right: 6px;
}

.um-mc-intel {
  margin-top: 6px;
  font-size: 11px;
  line-height: 1.45;
  color: #d1d5db;
}

.um-mc-intel b {
  color: #fbbf24;
  font-weight: 800;
  letter-spacing: 0.1em;
  margin-right: 4px;
}

@media (max-height: 500px) {
  .um-mission-card {
    top: 36%;
    padding: 8px 14px 9px;
  }
  .um-mc-kicker {
    font-size: 10px;
  }
  .um-mc-rule {
    margin: 6px auto 5px;
  }
  .um-mc-objective {
    font-size: 12px;
  }
  /* Clear the touch top bar (PAUSE / RESET / …) that sits centred at the top edge. */
  .um-hud-status,
  .um-hud-goals {
    top: 50px;
  }
  .um-hud-status {
    left: 10px;
    min-width: 176px;
    padding: 7px 9px;
    gap: 5px;
  }
  .um-hud-status-row {
    font-size: 10px;
  }
  .um-mc-title {
    font-size: 21px;
  }
  .um-mc-intel {
    display: none;
  }
  .um-hud-goals {
    right: 10px;
    width: 268px;
    padding: 7px 9px;
    gap: 5px;
  }
  .um-goal-item,
  .um-goal-count {
    font-size: 10px;
  }
}

/* Center crosshair + cooldown ring */
.um-crosshair-wrap {
  position: absolute;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  display: flex;
  flex-direction: column;
  align-items: center;
  pointer-events: none;
}

.um-crosshair-ring {
  position: relative;
  width: 50px;
  height: 50px;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: transform 60ms ease-out;
}

.um-crosshair-ring.is-hitting {
  transform: scale(1.16);
}

.um-crosshair-svg {
  position: absolute;
  inset: 0;
  width: 50px;
  height: 50px;
  transform: rotate(-90deg);
}

.um-ring-track {
  fill: none;
  stroke: rgba(255, 255, 255, 0.14);
  stroke-width: 2;
}

.um-ring-arc {
  fill: none;
  stroke: #f59e0b;
  stroke-width: 2.5;
  stroke-linecap: butt;
  transition: stroke-dashoffset 60ms linear, stroke 120ms ease;
}

.um-ring-arc.is-ready {
  stroke: #fbbf24;
  filter: drop-shadow(0 0 3px rgba(245, 158, 11, 0.65));
}

.um-crosshair-outline {
  position: absolute;
  width: 24px;
  height: 24px;
  border: 2px solid #9aa0a6;
  transition: border-color 100ms ease, transform 60ms ease-out;
  box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.45);
}

.um-crosshair-ring.is-hitting .um-crosshair-outline {
  transform: rotate(45deg) scale(0.92);
}

.um-crosshair-dot {
  position: relative;
  width: 4px;
  height: 4px;
  background: #f9fafb;
  box-shadow: 0 0 3px rgba(0, 0, 0, 0.9);
}

.um-material-badge {
  margin-top: 6px;
  padding: 2px 8px;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  background: rgba(15, 18, 22, 0.85);
  border: 1px solid rgba(156, 163, 175, 0.4);
  color: #e5e7eb;
  white-space: nowrap;
  opacity: 0;
  transition: opacity 90ms ease;
}

.um-material-badge.is-visible {
  opacity: 1;
}

/* Toast banner */
.um-toast {
  position: absolute;
  bottom: 48px;
  left: 50%;
  transform: translate(-50%, 8px);
  padding: 6px 14px;
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  background: rgba(15, 18, 22, 0.9);
  border: 1px solid #f59e0b;
  color: #fef3c7;
  box-shadow: 0 6px 22px rgba(0, 0, 0, 0.45);
  opacity: 0;
  transition: opacity 160ms ease, transform 160ms ease;
  white-space: nowrap;
}

.um-toast.is-visible {
  opacity: 1;
  transform: translate(-50%, 0);
}

.um-toast.accent-amber {
  border-color: #f59e0b;
  color: #fef3c7;
}

.um-toast.accent-green {
  border-color: #22c55e;
  color: #dcfce7;
}

.um-toast.accent-red {
  border-color: #ef4444;
  color: #fee2e2;
}

/* C4 demolition widget */
.um-c4-widget {
  display: none;
  flex-direction: column;
  gap: 5px;
  padding-top: 6px;
  border-top: 1px solid rgba(156, 163, 175, 0.22);
}

.um-c4-widget.is-visible {
  display: flex;
}

.um-c4-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}

.um-c4-pill {
  color: #fde68a;
  font-variant-numeric: tabular-nums;
}

.um-c4-detonate {
  display: none;
  padding: 2px 7px;
  font-size: 10px;
  font-weight: 800;
  letter-spacing: 0.08em;
  color: #fef2f2;
  background: rgba(220, 38, 38, 0.78);
  border: 1px solid #fca5a5;
  box-shadow: 0 0 12px rgba(239, 68, 68, 0.7);
  animation: um-detonate-glow 900ms ease-in-out infinite alternate;
}

.um-c4-detonate.is-visible {
  display: inline-block;
}

@keyframes um-detonate-glow {
  from {
    box-shadow: 0 0 6px rgba(239, 68, 68, 0.55);
    border-color: #f87171;
  }
  to {
    box-shadow: 0 0 16px rgba(251, 191, 36, 0.85);
    border-color: #fde68a;
  }
}

.um-c4-pips {
  display: none;
  gap: 4px;
  align-items: center;
}

.um-c4-pips.is-visible {
  display: flex;
}

.um-c4-pip {
  width: 9px;
  height: 9px;
  border-radius: 2px;
  border: 1px solid rgba(156, 163, 175, 0.45);
  background: transparent;
}

.um-c4-pip.is-ready {
  background: #f59e0b;
  border-color: #fde68a;
}

.um-c4-pip.is-planted {
  background: #dc2626;
  border-color: #fca5a5;
  box-shadow: 0 0 6px rgba(239, 68, 68, 0.8);
}

.um-c4-pip.is-spent {
  background: rgba(55, 65, 81, 0.6);
  border-color: rgba(107, 114, 128, 0.5);
}

.um-c4-track.is-hidden {
  display: none;
}

.um-c4-track {
  width: 100%;
  height: 4px;
  background: rgba(55, 65, 81, 0.75);
  overflow: hidden;
}

.um-c4-fill {
  height: 100%;
  width: 100%;
  background: #f59e0b;
  transition: width 90ms linear;
}

/* Bottom controls hint */
.um-controls-hint {
  position: absolute;
  bottom: 14px;
  left: 50%;
  transform: translateX(-50%);
  padding: 4px 12px;
  font-size: 10px;
  letter-spacing: 0.09em;
  text-transform: uppercase;
  color: rgba(229, 231, 235, 0.78);
  background: rgba(15, 18, 22, 0.62);
  border: 1px solid rgba(156, 163, 175, 0.22);
  white-space: nowrap;
}
`;

function injectHudStyle(): void {
  if (typeof document === 'undefined') return;
  if (document.getElementById(HUD_STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = HUD_STYLE_ID;
  style.textContent = HUD_CSS;
  document.head.appendChild(style);
}

function getMaterialRingColor(material: VoxelMaterial): string {
  switch (material) {
    case VoxelMaterial.Keystone:
      return '#f59e0b';
    case VoxelMaterial.Sandstone:
      return '#d2a872';
    case VoxelMaterial.Rebar:
      return '#93c5fd';
    case VoxelMaterial.Stone:
      return '#94a3b8';
    case VoxelMaterial.Bedrock:
      return '#ef4444';
    case VoxelMaterial.Concrete:
      return '#cbd5e1';
    case VoxelMaterial.ArmoredSteel:
      return '#7dd3fc';
    default:
      return '#9aa0a6';
  }
}

function formatTime(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export class HudController {
  private container: HTMLElement | null;
  private root: HTMLDivElement | null = null;
  private seedEl: HTMLElement | null = null;
  private timerEl: HTMLElement | null = null;
  private muteEl: HTMLElement | null = null;
  private collapsedValEl: HTMLElement | null = null;
  private collapsedBarEl: HTMLElement | null = null;
  private drilledValEl: HTMLElement | null = null;
  private goalsListEl: HTMLElement | null = null;
  private crosshairRingEl: HTMLElement | null = null;
  private crosshairOutlineEl: HTMLElement | null = null;
  private ringArcEl: SVGCircleElement | null = null;
  private materialBadgeEl: HTMLElement | null = null;
  private c4WidgetEl: HTMLElement | null = null;
  private c4PillEl: HTMLElement | null = null;
  private c4DetonateEl: HTMLElement | null = null;
  private c4FillEl: HTMLElement | null = null;
  private c4PipsEl: HTMLElement | null = null;
  private c4TrackEl: HTMLElement | null = null;
  private lastC4PipsKey = '';
  private toastEl: HTMLElement | null = null;

  private toastTimer: ReturnType<typeof setTimeout> | null = null;
  private missionCardEl: HTMLElement | null = null;
  private missionCardTimer: ReturnType<typeof setTimeout> | null = null;
  private currentConfig: LevelConfig | null = null;
  private muted = false;
  private c4Unlocked = false;
  private lastAimedMaterial: VoxelMaterial = VoxelMaterial.Air;

  constructor(container?: HTMLElement | null) {
    this.container =
      container ?? (typeof document !== 'undefined' ? document.getElementById('hud') : null);
    if (!this.container) return;

    injectHudStyle();
    this.buildDom();
  }

  private buildDom(): void {
    if (!this.container) return;
    this.container.innerHTML = '';

    const root = document.createElement('div');
    root.className = 'um-hud-root is-hidden';

    root.innerHTML = `
      <div class="um-hud-status">
        <div class="um-hud-status-row">
          <span class="um-seed-badge" data-role="seed">ARCH-0000</span>
          <span class="um-hud-timer" data-role="timer">00:00</span>
          <span class="um-mute-badge" data-role="mute">[M] SFX</span>
        </div>
        <div class="um-bar-block">
          <div class="um-hud-status-row">
            <span>Collapsed</span>
            <span data-role="collapsed-val">0%</span>
          </div>
          <div class="um-bar-track">
            <div class="um-bar-fill" data-role="collapsed-bar"></div>
          </div>
        </div>
        <div class="um-hud-status-row">
          <span>Drilled</span>
          <span class="um-drilled-val" data-role="drilled-val">0 / 0</span>
        </div>
        <div class="um-c4-widget" data-role="c4-widget">
          <div class="um-c4-row">
            <span class="um-c4-pill" data-role="c4-pill">[G] C4 0/0</span>
            <span class="um-c4-detonate" data-role="c4-detonate">[X] DETONATE (0)</span>
          </div>
          <div class="um-c4-pips" data-role="c4-pips"></div>
          <div class="um-c4-track" data-role="c4-track">
            <div class="um-c4-fill" data-role="c4-fill"></div>
          </div>
        </div>
      </div>

      <div class="um-hud-goals">
        <div class="um-goals-title">Demolition Objectives</div>
        <div data-role="goals-list"></div>
      </div>

      <div class="um-crosshair-wrap">
        <div class="um-crosshair-ring" data-role="crosshair-ring">
          <svg class="um-crosshair-svg" viewBox="0 0 50 50" aria-hidden="true">
            <circle class="um-ring-track" cx="25" cy="25" r="${RING_RADIUS}"></circle>
            <circle
              class="um-ring-arc is-ready"
              data-role="ring-arc"
              cx="25"
              cy="25"
              r="${RING_RADIUS}"
              stroke-dasharray="${RING_CIRCUMFERENCE.toFixed(2)}"
              stroke-dashoffset="0"
            ></circle>
          </svg>
          <div class="um-crosshair-outline" data-role="crosshair-outline"></div>
          <div class="um-crosshair-dot"></div>
        </div>
        <div class="um-material-badge" data-role="material-badge"></div>
      </div>

      <div class="um-toast accent-amber" data-role="toast"></div>

      <div class="um-mission-card" data-role="mission-card" aria-live="polite"></div>

      <div class="um-controls-hint" data-role="controls-hint">
        LMB Drill · RMB/E Burst · [G] C4 · [X] Detonate · R Reset · N Next Seed · ESC Pause
      </div>
    `;

    this.container.appendChild(root);

    this.root = root;
    this.seedEl = root.querySelector('[data-role="seed"]');
    this.timerEl = root.querySelector('[data-role="timer"]');
    this.muteEl = root.querySelector('[data-role="mute"]');
    this.collapsedValEl = root.querySelector('[data-role="collapsed-val"]');
    this.collapsedBarEl = root.querySelector('[data-role="collapsed-bar"]');
    this.drilledValEl = root.querySelector('[data-role="drilled-val"]');
    this.goalsListEl = root.querySelector('[data-role="goals-list"]');
    this.crosshairRingEl = root.querySelector('[data-role="crosshair-ring"]');
    this.crosshairOutlineEl = root.querySelector('[data-role="crosshair-outline"]');
    this.ringArcEl = root.querySelector('[data-role="ring-arc"]');
    this.materialBadgeEl = root.querySelector('[data-role="material-badge"]');
    this.c4WidgetEl = root.querySelector('[data-role="c4-widget"]');
    this.c4PillEl = root.querySelector('[data-role="c4-pill"]');
    this.c4DetonateEl = root.querySelector('[data-role="c4-detonate"]');
    this.c4FillEl = root.querySelector('[data-role="c4-fill"]');
    this.c4PipsEl = root.querySelector('[data-role="c4-pips"]');
    this.c4TrackEl = root.querySelector('[data-role="c4-track"]');
    this.toastEl = root.querySelector('[data-role="toast"]');
    this.missionCardEl = root.querySelector('[data-role="mission-card"]');

    this.setMuted(this.muted);
  }

  setLevel(config: LevelConfig): void {
    this.currentConfig = config;
    const hint = this.root?.querySelector<HTMLElement>('[data-role="controls-hint"]');
    if (hint) {
      const m = getMission(config.missionId);
      const c4 = !m || m.loadout.c4Charges > 0 ? ' · [G] C4 · [X] Detonate' : '';
      hint.textContent = `LMB Drill · RMB/E Burst${c4} · Q Scan · R Restart · ${m ? 'N Next Mission' : 'N Next Seed'} · ESC Pause`;
    }
    if (this.seedEl) {
      const mission = getMission(config.missionId);
      this.seedEl.textContent = mission
        ? `${mission.actIndex}-${mission.index} · ${mission.title.toUpperCase()}`
        : config.seedCode;
    }

    const initialGoals: GoalProgress[] = config.goals.map((goal) => ({
      goal,
      current: 0,
      completed: false,
    }));
    this.renderGoals(initialGoals);
  }

  updateTarget(
    material: VoxelMaterial,
    isHitting: boolean,
    burstCooldownRatio: number,
    burstReady: boolean
  ): void {
    const color = getMaterialRingColor(material);
    if (this.crosshairOutlineEl) {
      this.crosshairOutlineEl.style.borderColor = color;
    }
    if (this.crosshairRingEl) {
      this.crosshairRingEl.classList.toggle('is-hitting', isHitting);
    }

    if (this.ringArcEl) {
      const clamped = Math.max(0, Math.min(1, burstCooldownRatio));
      // When burstReady is true, fill full ring; otherwise fill proportionally from 0 -> 1.
      const fill = burstReady ? 1 : clamped;
      const offset = RING_CIRCUMFERENCE * (1 - fill);
      this.ringArcEl.style.strokeDashoffset = String(offset);
      this.ringArcEl.classList.toggle('is-ready', burstReady);
    }

    if (this.materialBadgeEl) {
      this.renderMaterialBadge(material);
    }
  }

  setAimedMaterial(material: VoxelMaterial): void {
    this.lastAimedMaterial = material;
    if (this.crosshairOutlineEl) {
      this.crosshairOutlineEl.style.borderColor = getMaterialRingColor(material);
    }
    this.renderMaterialBadge(material);
  }

  setC4State(state: HudC4State): void {
    const unlockedChanged = this.c4Unlocked !== state.unlocked;
    this.c4Unlocked = state.unlocked;
    const fixed = state.mode === 'fixed';
    const avail = Math.max(0, Math.floor(state.availableCharges));
    const max = Math.max(0, Math.floor(state.maxCharges));
    const planted = Math.max(0, Math.floor(state.plantedCount));
    const spent = Math.max(0, Math.floor(state.spentCount ?? 0));
    const firing = Boolean(state.sequenceActive);

    if (this.c4WidgetEl) {
      this.c4WidgetEl.classList.toggle('is-visible', state.unlocked);
    }
    if (this.c4PillEl) {
      this.c4PillEl.textContent = fixed ? `[G] C4 ${avail} LEFT` : `[G] C4 ${avail}/${max}`;
    }
    if (this.c4DetonateEl) {
      this.c4DetonateEl.classList.toggle('is-visible', state.unlocked && planted > 0);
      this.c4DetonateEl.textContent = firing ? 'FIRING…' : `[X] DETONATE (${planted})`;
    }
    if (this.c4TrackEl) {
      this.c4TrackEl.classList.toggle('is-hidden', fixed);
    }
    if (this.c4FillEl && !fixed) {
      const full = state.availableCharges >= state.maxCharges;
      const pct = full ? 100 : Math.max(0, Math.min(100, state.rechargeProgress * 100));
      this.c4FillEl.style.width = `${pct.toFixed(1)}%`;
    }
    if (this.c4PipsEl) {
      // Fixed loadouts: one pip per issued charge — ready / planted / spent.
      const key = fixed ? `${avail}|${planted}|${spent}|${max}` : '';
      if (key !== this.lastC4PipsKey) {
        this.lastC4PipsKey = key;
        this.c4PipsEl.classList.toggle('is-visible', fixed);
        this.c4PipsEl.textContent = '';
        if (fixed) {
          for (let i = 0; i < max; i++) {
            const pip = document.createElement('span');
            const cls = i < spent ? 'is-spent' : i < spent + planted ? 'is-planted' : 'is-ready';
            pip.className = `um-c4-pip ${cls}`;
            this.c4PipsEl.appendChild(pip);
          }
        }
      }
    }
    if (unlockedChanged && this.lastAimedMaterial === VoxelMaterial.ArmoredSteel) {
      this.renderMaterialBadge(this.lastAimedMaterial);
    }
  }

  private renderMaterialBadge(material: VoxelMaterial): void {
    if (!this.materialBadgeEl) return;
    this.lastAimedMaterial = material;
    if (material === VoxelMaterial.Air) {
      this.materialBadgeEl.classList.remove('is-visible');
      this.materialBadgeEl.textContent = '';
      return;
    }

    const color = getMaterialRingColor(material);
    if (material === VoxelMaterial.ArmoredSteel) {
      this.materialBadgeEl.textContent = 'ARMORED · C4 ONLY';
    } else {
      const spec = MATERIALS[material];
      const suffix = spec && !spec.destructible ? ' [INDESTRUCTIBLE]' : '';
      this.materialBadgeEl.textContent = `${spec ? spec.name.toUpperCase() : 'UNKNOWN'}${suffix}`;
    }
    this.materialBadgeEl.style.borderColor = color;
    this.materialBadgeEl.classList.add('is-visible');
  }

  updateProgress(data: HudProgressData): void {
    const pct = Math.max(0, Math.min(100, Math.round(data.collapsedRatio * 100)));
    if (this.collapsedValEl) {
      this.collapsedValEl.textContent = `${pct}%`;
    }
    if (this.collapsedBarEl) {
      this.collapsedBarEl.style.width = `${pct}%`;
    }

    if (this.drilledValEl) {
      const budget = Math.max(0, Math.round(data.drillBudget));
      const drilled = Math.max(0, Math.round(data.drilledCount));
      this.drilledValEl.textContent = budget > 0 ? `${drilled} / ${budget}` : `${drilled}`;
      this.drilledValEl.classList.toggle('is-over', budget > 0 && drilled > budget);
      this.drilledValEl.classList.toggle(
        'is-warn',
        budget > 0 && drilled <= budget && drilled >= budget * 0.8
      );
    }

    if (this.timerEl) {
      this.timerEl.textContent = formatTime(data.elapsedSeconds);
    }

    this.renderGoals(data.goals);
  }

  private renderGoals(goals: GoalProgress[]): void {
    if (!this.goalsListEl) return;

    const fragment = document.createDocumentFragment();
    for (const entry of goals) {
      const row = document.createElement('div');
      const status = goalLiveStatus(entry);
      row.className = `um-goal-item is-${status}`;

      const stars = document.createElement('span');
      stars.className = 'um-goal-stars';
      stars.textContent = '★'.repeat(entry.goal.star);

      const label = document.createElement('span');
      label.className = 'um-goal-label';
      label.textContent = entry.goal.label;
      label.title = entry.goal.label;

      const count = document.createElement('span');
      count.className = 'um-goal-count';
      const unit = entry.goal.unit ?? '';
      const cur = Math.round(entry.current);
      const tgt = Math.round(entry.goal.target);
      if (entry.goal.type === 'no_burst') {
        count.textContent = cur === 0 ? (entry.completed ? '✓' : 'CLEAN') : 'USED';
      } else if (entry.goal.type === 'charge_limit') {
        count.textContent = `${cur}/${tgt} C4`;
      } else {
        const unitSuffix = unit ? (unit === '%' || unit === 's' ? unit : ` ${unit}`) : '';
        count.textContent = `${cur}/${tgt}${unitSuffix}`;
      }

      row.appendChild(stars);
      row.appendChild(label);
      row.appendChild(count);
      fragment.appendChild(row);
    }

    this.goalsListEl.innerHTML = '';
    this.goalsListEl.appendChild(fragment);
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (!this.muteEl) return;
    this.muteEl.classList.toggle('is-muted', muted);
    this.muteEl.textContent = muted ? '[M] MUTE' : '[M] SFX';
  }

  showToast(text: string, accent: ToastAccent = 'amber'): void {
    if (!this.toastEl) return;
    if (this.toastTimer) {
      clearTimeout(this.toastTimer);
      this.toastTimer = null;
    }

    this.toastEl.textContent = text;
    this.toastEl.className = `um-toast accent-${accent} is-visible`;

    this.toastTimer = setTimeout(() => {
      this.toastEl?.classList.remove('is-visible');
      this.toastTimer = null;
    }, 2600);
  }

  /**
   * Mission title card ("ACT II · 3 — THE OLD STACK", primary objective, intel). Purely
   * visual (pointer-events: none) and fades out by itself.
   */
  showMissionCard(info: MissionCardInfo, durationMs = 5200): void {
    const el = this.missionCardEl;
    if (!el) return;
    if (this.missionCardTimer) clearTimeout(this.missionCardTimer);
    const esc = (t: string): string => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    el.innerHTML = `
      <div class="um-mc-kicker">${esc(info.kicker)}</div>
      <div class="um-mc-title">${esc(info.title.toUpperCase())}</div>
      <div class="um-mc-rule"></div>
      <div class="um-mc-objective"><span class="um-mc-star">★</span>${esc(info.objective)}</div>
      <div class="um-mc-intel"><b>INTEL</b>${esc(info.intel)}</div>
    `;
    el.style.setProperty('--um-card-ms', `${durationMs}ms`);
    el.classList.remove('is-visible');
    void el.offsetWidth; // restart the animation
    el.classList.add('is-visible');
    this.missionCardTimer = setTimeout(() => {
      el.classList.remove('is-visible');
      this.missionCardTimer = null;
    }, durationMs + 50);
  }

  hideMissionCard(): void {
    if (this.missionCardTimer) clearTimeout(this.missionCardTimer);
    this.missionCardTimer = null;
    this.missionCardEl?.classList.remove('is-visible');
  }

  setVisible(visible: boolean): void {
    if (!this.root) return;
    this.root.classList.toggle('is-hidden', !visible);
  }

  dispose(): void {
    if (this.missionCardTimer) clearTimeout(this.missionCardTimer);
    if (this.toastTimer) {
      clearTimeout(this.toastTimer);
      this.toastTimer = null;
    }
    if (this.container) {
      this.container.innerHTML = '';
    }
    this.root = null;
    this.currentConfig = null;
  }
}
