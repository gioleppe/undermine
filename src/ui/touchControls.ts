import { pwaController } from './pwa';
import type { HudC4State } from './hud';

const TOUCH_STYLE_ID = 'undermine-touch-controls-style';

const TOUCH_CSS = `
#touch-controls {
  font-family: ui-monospace, SFMono-Regular, 'Cascadia Mono', 'Segoe UI Mono', Menlo, Consolas, monospace;
  color: #f3f4f6;
  user-select: none;
  -webkit-user-select: none;
  touch-action: none;
}

.um-rotate-overlay {
  position: fixed;
  inset: 0;
  z-index: 50;
  display: none;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 18px;
  padding: 28px;
  text-align: center;
  background: radial-gradient(circle at center, #1b1f26, #0d1014);
  pointer-events: auto;
}

.um-rotate-overlay.is-visible {
  display: flex;
}

.um-rotate-icon {
  width: 68px;
  height: 68px;
  border: 3px solid #f59e0b;
  border-radius: 12px;
  position: relative;
  animation: um-phone-tilt 2.2s ease-in-out infinite;
}

.um-rotate-icon::after {
  content: '';
  position: absolute;
  bottom: 7px;
  left: 50%;
  transform: translateX(-50%);
  width: 14px;
  height: 3px;
  background: #f59e0b;
  border-radius: 2px;
}

@keyframes um-phone-tilt {
  0%, 20% { transform: rotate(0deg); }
  50%, 80% { transform: rotate(-90deg); }
  100% { transform: rotate(0deg); }
}

.um-rotate-title {
  margin: 0;
  font-size: 20px;
  font-weight: 900;
  letter-spacing: 0.14em;
  color: #f9fafb;
}

.um-rotate-desc {
  margin: 0;
  max-width: 300px;
  font-size: 13px;
  line-height: 1.5;
  color: #9ca3af;
}

.um-rotate-install {
  margin-top: 8px;
  padding: 14px 16px;
  max-width: 310px;
  width: 100%;
  border: 1px solid rgba(245, 158, 11, 0.4);
  background: rgba(245, 158, 11, 0.08);
  border-radius: 10px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
}

.um-rotate-install.is-hidden {
  display: none;
}

.um-rotate-install-title {
  font-size: 12px;
  font-weight: 800;
  letter-spacing: 0.12em;
  color: #fbbf24;
}

.um-rotate-install-text {
  margin: 0;
  font-size: 12px;
  line-height: 1.45;
  color: #d1d5db;
}

.um-rotate-install-btn {
  padding: 10px 18px;
  border: 2px solid #f59e0b;
  border-radius: 8px;
  background: #f59e0b;
  color: #111827;
  font-family: inherit;
  font-size: 13px;
  font-weight: 900;
  letter-spacing: 0.1em;
  cursor: pointer;
  touch-action: manipulation;
  -webkit-tap-highlight-color: transparent;
}

.um-rotate-install-btn:active {
  transform: scale(0.96);
}

.um-touch-layer {
  position: fixed;
  inset: 0;
  z-index: 15;
  display: none;
  pointer-events: none;
}

.um-touch-layer.is-visible {
  display: block;
}

.um-look-zone {
  position: fixed;
  top: 0;
  right: 0;
  bottom: 0;
  left: 38%;
  pointer-events: auto;
  touch-action: none;
}

.um-joy-zone {
  position: fixed;
  left: max(18px, env(safe-area-inset-left));
  bottom: max(18px, env(safe-area-inset-bottom));
  width: 136px;
  height: 136px;
  border-radius: 50%;
  background: rgba(18, 22, 27, 0.45);
  border: 2px solid rgba(156, 163, 175, 0.42);
  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.38);
  pointer-events: auto;
  touch-action: none;
  display: flex;
  align-items: center;
  justify-content: center;
}

.um-joy-knob {
  width: 54px;
  height: 54px;
  border-radius: 50%;
  background: radial-gradient(circle at 35% 35%, #fbbf24, #d97706);
  border: 2px solid rgba(255, 255, 255, 0.35);
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.5);
  transform: translate(0px, 0px);
  pointer-events: none;
}

.um-action-cluster {
  position: fixed;
  right: max(18px, env(safe-area-inset-right));
  bottom: max(16px, env(safe-area-inset-bottom));
  display: grid;
  grid-template-columns: 64px 86px;
  grid-template-rows: auto 58px 86px;
  gap: 10px;
  align-items: center;
  justify-items: center;
  pointer-events: none;
}

.um-c4-touch-row {
  grid-column: 1 / span 2;
  grid-row: 1;
  display: none;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  width: 100%;
  pointer-events: none;
}

.um-c4-touch-row.is-visible {
  display: flex;
}

.um-btn-c4 {
  height: 38px;
  min-width: 72px;
  padding: 0 10px;
  border-radius: 10px;
  font-size: 11px;
  border-color: #f59e0b;
  background: rgba(180, 83, 9, 0.34);
  color: #fef3c7;
  white-space: nowrap;
}

.um-btn-c4.is-empty {
  opacity: 0.45;
  border-color: rgba(156, 163, 175, 0.35);
}

.um-btn-c4:active {
  transform: scale(0.95);
}

.um-btn-det {
  height: 38px;
  min-width: 68px;
  padding: 0 10px;
  border-radius: 10px;
  font-size: 11px;
  border-color: rgba(156, 163, 175, 0.38);
  background: rgba(20, 23, 28, 0.72);
  color: #9ca3af;
  white-space: nowrap;
}

.um-btn-det.is-armed {
  border-color: #fca5a5;
  background: rgba(220, 38, 38, 0.85);
  color: #fff7ed;
  box-shadow: 0 0 14px rgba(239, 68, 68, 0.85);
  animation: um-det-pulse 750ms ease-in-out infinite alternate;
}

.um-btn-det:active {
  transform: scale(0.95);
}

@keyframes um-det-pulse {
  from {
    box-shadow: 0 0 8px rgba(239, 68, 68, 0.65);
    border-color: #f87171;
    background: rgba(220, 38, 38, 0.82);
  }
  to {
    box-shadow: 0 0 20px rgba(251, 191, 36, 0.95);
    border-color: #fde68a;
    background: rgba(234, 88, 12, 0.9);
  }
}

.um-touch-btn {
  pointer-events: auto;
  touch-action: none;
  border: 2px solid rgba(229, 231, 235, 0.38);
  background: rgba(20, 23, 28, 0.72);
  color: #f9fafb;
  font-family: inherit;
  font-weight: 800;
  letter-spacing: 0.08em;
  display: flex;
  align-items: center;
  justify-content: center;
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.45);
  -webkit-tap-highlight-color: transparent;
}

.um-btn-drill {
  grid-column: 2;
  grid-row: 3;
  width: 84px;
  height: 84px;
  border-radius: 50%;
  font-size: 13px;
  border-color: #f59e0b;
  background: rgba(245, 158, 11, 0.28);
  color: #fef3c7;
}

.um-btn-drill.is-pressed {
  background: rgba(245, 158, 11, 0.85);
  color: #111827;
  transform: scale(0.95);
}

.um-btn-burst {
  grid-column: 1;
  grid-row: 3;
  width: 62px;
  height: 62px;
  border-radius: 50%;
  font-size: 11px;
  border-color: #ef4444;
  background: rgba(239, 68, 68, 0.26);
  color: #fee2e2;
}

.um-btn-burst.is-cooling {
  opacity: 0.45;
  border-color: rgba(156, 163, 175, 0.35);
}

.um-btn-burst:active {
  transform: scale(0.94);
}

.um-btn-jump {
  grid-column: 2;
  grid-row: 2;
  width: 62px;
  height: 48px;
  border-radius: 10px;
  font-size: 11px;
}

.um-btn-jump:active {
  background: rgba(245, 158, 11, 0.4);
  transform: scale(0.95);
}

.um-btn-auto {
  grid-column: 1;
  grid-row: 2;
  width: 62px;
  height: 48px;
  border-radius: 10px;
  font-size: 11px;
  border-color: rgba(156, 163, 175, 0.45);
  color: #d1d5db;
}

.um-btn-auto.is-active {
  border-color: #10b981;
  background: rgba(16, 185, 129, 0.34);
  color: #d1fae5;
  box-shadow: 0 0 14px rgba(16, 185, 129, 0.45);
}

.um-btn-auto:active {
  transform: scale(0.95);
}

.um-touch-topbar {
  position: fixed;
  top: max(10px, env(safe-area-inset-top));
  left: 50%;
  transform: translateX(-50%);
  display: flex;
  gap: 8px;
  pointer-events: auto;
}

.um-touch-pill {
  pointer-events: auto;
  touch-action: none;
  padding: 6px 12px;
  font-size: 11px;
  font-weight: 800;
  letter-spacing: 0.08em;
  border: 1px solid rgba(156, 163, 175, 0.4);
  background: rgba(20, 23, 28, 0.78);
  color: #f3f4f6;
  font-family: inherit;
  -webkit-tap-highlight-color: transparent;
}

.um-touch-pill:active {
  background: rgba(245, 158, 11, 0.35);
  border-color: #f59e0b;
}

/* Compact phone landscape responsive overrides for HUD & Overlay */
@media (max-height: 500px), (pointer: coarse) {
  .um-controls-hint {
    display: none !important;
  }

  .um-overlay-backdrop {
    padding: 10px !important;
    align-items: flex-start !important;
    overflow-y: auto !important;
  }

  .um-panel {
    max-height: 94dvh !important;
    overflow-y: auto !important;
    padding: 14px 16px !important;
    gap: 10px !important;
    margin: auto 0 !important;
  }

  .um-title {
    font-size: 22px !important;
  }
}
`;

export function isTouchDevice(): boolean {
  if (typeof window === 'undefined') return false;
  const hasTouch = 'ontouchstart' in window || navigator.maxTouchPoints > 0;
  const coarse = window.matchMedia?.('(pointer: coarse)').matches ?? false;
  return hasTouch && (coarse || window.innerWidth <= 1024);
}

export interface TouchControlsCallbacks {
  onLookDelta: (dx: number, dy: number) => void;
  onJump: () => void;
  onBurst: () => void;
  onPlantC4?: () => void;
  onDetonateC4?: () => void;
  onAutoDrillToggle?: (enabled: boolean) => void;
  onPause: () => void;
  onReset: () => void;
  onNextSeed: () => void;
  onScan?: () => void;
  onToggleFullscreen?: () => void;
  onUserGesture: () => void;
}

export interface TouchMoveState {
  moveX: number;
  moveZ: number;
  sprint: boolean;
  drilling: boolean;
  autoDrill: boolean;
}

const JOY_MAX_RADIUS = 44;
const LOOK_SENSITIVITY_MULTIPLIER = 1.65;

export class TouchControls {
  private readonly container: HTMLElement;
  private readonly callbacks: TouchControlsCallbacks;
  private readonly enabled: boolean;

  private readonly rotateOverlay: HTMLDivElement;
  private readonly rotateInstallBox: HTMLDivElement;
  private readonly rotateInstallText: HTMLParagraphElement;
  private readonly rotateInstallBtn: HTMLButtonElement;
  private readonly touchLayer: HTMLDivElement;
  private readonly lookZone: HTMLDivElement;
  private readonly joyZone: HTMLDivElement;
  private readonly joyKnob: HTMLDivElement;
  private readonly drillBtn: HTMLButtonElement;
  private readonly burstBtn: HTMLButtonElement;
  private readonly jumpBtn: HTMLButtonElement;
  private readonly autoDrillBtn: HTMLButtonElement;
  private readonly c4Row: HTMLDivElement;
  private readonly c4Btn: HTMLButtonElement;
  private readonly detBtn: HTMLButtonElement;

  private playingVisible = false;
  private portraitBlocked = false;

  // Active multi-touch tracking
  private joyTouchId: number | null = null;
  private joyCenterX = 0;
  private joyCenterY = 0;
  private lookTouchId: number | null = null;
  private lookLastX = 0;
  private lookLastY = 0;
  private drillTouchId: number | null = null;

  private moveX = 0;
  private moveZ = 0;
  private sprint = false;
  private drilling = false;
  private autoDrill = false;

  private readonly onResizeBound: () => void;
  private readonly unsubPwa: () => void;

  constructor(callbacks: TouchControlsCallbacks, container?: HTMLElement | null) {
    this.callbacks = callbacks;
    this.container =
      container ?? document.getElementById('touch-controls') ?? document.body;
    this.enabled = isTouchDevice();

    this.injectStyles();

    // Portrait -> Landscape prompt (+ PWA install prompt when not installed)
    this.rotateOverlay = document.createElement('div');
    this.rotateOverlay.className = 'um-rotate-overlay';
    this.rotateOverlay.innerHTML = `
      <div class="um-rotate-icon" aria-hidden="true"></div>
      <h2 class="um-rotate-title">ROTATE TO LANDSCAPE</h2>
      <p class="um-rotate-desc">Turn your phone sideways for full-screen dual-thumb demolition controls.</p>
    `;

    this.rotateInstallBox = document.createElement('div');
    this.rotateInstallBox.className = 'um-rotate-install is-hidden';
    const installTitle = document.createElement('div');
    installTitle.className = 'um-rotate-install-title';
    installTitle.textContent = 'INSTALL AS APP';
    this.rotateInstallText = document.createElement('p');
    this.rotateInstallText.className = 'um-rotate-install-text';
    this.rotateInstallBtn = document.createElement('button');
    this.rotateInstallBtn.type = 'button';
    this.rotateInstallBtn.className = 'um-rotate-install-btn';
    this.rotateInstallBtn.textContent = 'INSTALL UNDERMINE';
    this.rotateInstallBtn.addEventListener('click', async () => {
      this.callbacks.onUserGesture();
      await pwaController.promptInstall();
      this.updateInstallPromptUi();
    });
    this.rotateInstallBox.append(installTitle, this.rotateInstallText, this.rotateInstallBtn);
    this.rotateOverlay.appendChild(this.rotateInstallBox);

    // Active gameplay dual-thumb controls
    this.touchLayer = document.createElement('div');
    this.touchLayer.className = 'um-touch-layer';

    this.lookZone = document.createElement('div');
    this.lookZone.className = 'um-look-zone';

    this.joyZone = document.createElement('div');
    this.joyZone.className = 'um-joy-zone';
    this.joyKnob = document.createElement('div');
    this.joyKnob.className = 'um-joy-knob';
    this.joyZone.appendChild(this.joyKnob);

    const actions = document.createElement('div');
    actions.className = 'um-action-cluster';

    this.c4Row = document.createElement('div');
    this.c4Row.className = 'um-c4-touch-row';

    this.c4Btn = document.createElement('button');
    this.c4Btn.type = 'button';
    this.c4Btn.className = 'um-touch-btn um-btn-c4';
    this.c4Btn.textContent = 'C4 · 0';

    this.detBtn = document.createElement('button');
    this.detBtn.type = 'button';
    this.detBtn.className = 'um-touch-btn um-btn-det';
    this.detBtn.textContent = 'DET';

    this.c4Row.append(this.c4Btn, this.detBtn);

    this.autoDrillBtn = document.createElement('button');
    this.autoDrillBtn.type = 'button';
    this.autoDrillBtn.className = 'um-touch-btn um-btn-auto';
    this.autoDrillBtn.textContent = 'AUTO';
    this.autoDrillBtn.setAttribute('aria-pressed', 'false');

    this.jumpBtn = document.createElement('button');
    this.jumpBtn.type = 'button';
    this.jumpBtn.className = 'um-touch-btn um-btn-jump';
    this.jumpBtn.textContent = 'JUMP';

    this.burstBtn = document.createElement('button');
    this.burstBtn.type = 'button';
    this.burstBtn.className = 'um-touch-btn um-btn-burst';
    this.burstBtn.textContent = 'BURST';

    this.drillBtn = document.createElement('button');
    this.drillBtn.type = 'button';
    this.drillBtn.className = 'um-touch-btn um-btn-drill';
    this.drillBtn.textContent = 'DRILL';

    actions.append(this.c4Row, this.autoDrillBtn, this.jumpBtn, this.burstBtn, this.drillBtn);

    const topbar = document.createElement('div');
    topbar.className = 'um-touch-topbar';
    topbar.innerHTML = `
      <button type="button" class="um-touch-pill" data-touch-action="pause">PAUSE</button>
      <button type="button" class="um-touch-pill" data-touch-action="reset">RESET</button>
      <button type="button" class="um-touch-pill" data-touch-action="next">NEXT</button>
      <button type="button" class="um-touch-pill" data-touch-action="scan" style="display:none">SCAN</button>
      <button type="button" class="um-touch-pill" data-touch-action="fullscreen" style="display:none">FULL</button>
    `;
    const handleTopbarAction = (target: HTMLButtonElement): void => {
      this.callbacks.onUserGesture();
      const action = target.dataset.touchAction;
      if (action === 'pause') this.callbacks.onPause();
      else if (action === 'reset') this.callbacks.onReset();
      else if (action === 'next') this.callbacks.onNextSeed();
      else if (action === 'scan') this.callbacks.onScan?.();
      else if (action === 'fullscreen') this.callbacks.onToggleFullscreen?.();
    };
    topbar.addEventListener('touchstart', (e) => {
      const target = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-touch-action]');
      if (!target) return;
      e.preventDefault();
      e.stopPropagation();
      handleTopbarAction(target);
    }, { passive: false });
    topbar.addEventListener('click', (e) => {
      const target = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-touch-action]');
      if (!target) return;
      e.stopPropagation();
      handleTopbarAction(target);
    });

    this.touchLayer.append(this.lookZone, this.joyZone, actions, topbar);
    this.container.innerHTML = '';
    this.container.append(this.touchLayer, this.rotateOverlay);

    this.bindTouchHandlers();

    this.onResizeBound = () => this.updateOrientationState();
    window.addEventListener('resize', this.onResizeBound);
    window.addEventListener('orientationchange', this.onResizeBound);
    this.unsubPwa = pwaController.subscribe(() => this.updateInstallPromptUi());
    this.updateInstallPromptUi();
    this.updateOrientationState();
  }

  private injectStyles(): void {
    if (document.getElementById(TOUCH_STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = TOUCH_STYLE_ID;
    style.textContent = TOUCH_CSS;
    document.head.appendChild(style);
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  isPortraitBlocked(): boolean {
    return this.enabled && this.portraitBlocked;
  }

  getState(): TouchMoveState {
    return {
      moveX: this.moveX,
      moveZ: this.moveZ,
      sprint: this.sprint,
      drilling: this.drilling,
      autoDrill: this.autoDrill,
    };
  }

  setVisible(visible: boolean): void {
    this.playingVisible = visible;
    if (!visible) {
      this.resetInputs();
    }
    this.updateVisibility();
  }

  setBurstReady(ready: boolean): void {
    this.burstBtn.classList.toggle('is-cooling', !ready);
  }

  setFullscreenState(supported: boolean, active: boolean): void {
    const btn = this.touchLayer.querySelector<HTMLButtonElement>('[data-touch-action="fullscreen"]');
    if (!btn) return;
    btn.style.display = supported ? '' : 'none';
    btn.textContent = active ? 'EXIT' : 'FULL';
  }

  setScannerState(unlocked: boolean, ready: boolean): void {
    const btn = this.touchLayer.querySelector<HTMLButtonElement>('[data-touch-action="scan"]');
    if (!btn) return;
    btn.style.display = unlocked ? '' : 'none';
    btn.style.opacity = ready ? '1' : '0.45';
  }

  private lastC4Key = '';

  setC4State(state: HudC4State): void {
    const avail = Math.max(0, Math.floor(state.availableCharges));
    const count = Math.max(0, Math.floor(state.plantedCount));
    const total = Math.max(0, Math.floor(state.maxCharges));
    const fixed = state.mode === 'fixed';
    const firing = Boolean(state.sequenceActive);
    const key = `${state.unlocked}|${avail}|${count}|${total}|${fixed}|${firing}`;
    if (key === this.lastC4Key) return;
    this.lastC4Key = key;

    this.c4Row.classList.toggle('is-visible', state.unlocked);
    // Fixed loadouts show "left/issued"; the free-play pack shows charges in hand.
    this.c4Btn.textContent = fixed ? `C4 · ${avail}/${total}` : `C4 · ${avail}`;
    this.c4Btn.classList.toggle('is-empty', avail <= 0 || firing);
    this.detBtn.textContent = firing ? 'FIRING' : count > 0 ? `DET (${count})` : 'DET';
    this.detBtn.classList.toggle('is-armed', count > 0);
  }

  tryLockLandscape(): void {
    if (!this.enabled) return;
    try {
      const orientation = screen.orientation as ScreenOrientation & {
        lock?: (mode: string) => Promise<void>;
      };
      orientation?.lock?.('landscape')?.catch(() => {});
    } catch {
      // iOS Safari does not support ScreenOrientation.lock; rotate prompt handles it
    }
  }

  private updateInstallPromptUi(): void {
    if (!this.enabled || pwaController.isStandalone()) {
      this.rotateInstallBox.classList.add('is-hidden');
      return;
    }

    this.rotateInstallBox.classList.remove('is-hidden');
    if (pwaController.canPromptInstall()) {
      this.rotateInstallText.innerHTML =
        'Install UNDERMINE for true fullscreen landscape without browser bars.';
      this.rotateInstallBtn.style.display = '';
    } else if (pwaController.canShowIosInstallHint()) {
      this.rotateInstallText.innerHTML =
        'In Safari, tap <strong>Share</strong> then <strong>Add to Home Screen</strong> for fullscreen landscape.';
      this.rotateInstallBtn.style.display = 'none';
    } else {
      this.rotateInstallText.innerHTML =
        'Use your browser menu → <strong>Install App</strong> / <strong>Add to Home Screen</strong> for fullscreen landscape.';
      this.rotateInstallBtn.style.display = 'none';
    }
  }

  private updateOrientationState(): void {
    if (!this.enabled) {
      this.portraitBlocked = false;
      this.rotateOverlay.classList.remove('is-visible');
      return;
    }
    this.portraitBlocked = window.innerHeight > window.innerWidth;
    this.rotateOverlay.classList.toggle('is-visible', this.portraitBlocked);
    if (this.portraitBlocked) {
      this.resetInputs();
    }
    this.updateVisibility();
  }

  private updateVisibility(): void {
    const show = this.enabled && this.playingVisible && !this.portraitBlocked;
    this.touchLayer.classList.toggle('is-visible', show);
  }

  private resetInputs(): void {
    this.joyTouchId = null;
    this.lookTouchId = null;
    this.drillTouchId = null;
    this.moveX = 0;
    this.moveZ = 0;
    this.sprint = false;
    this.drilling = false;
    this.joyKnob.style.transform = 'translate(0px, 0px)';
    this.drillBtn.classList.remove('is-pressed');
  }

  private bindTouchHandlers(): void {
    // Virtual Joystick
    this.joyZone.addEventListener('touchstart', (e) => {
      e.preventDefault();
      this.callbacks.onUserGesture();
      if (this.joyTouchId !== null) return;
      const touch = e.changedTouches[0];
      if (!touch) return;
      this.joyTouchId = touch.identifier;
      const rect = this.joyZone.getBoundingClientRect();
      this.joyCenterX = rect.left + rect.width / 2;
      this.joyCenterY = rect.top + rect.height / 2;
      this.updateJoystick(touch.clientX, touch.clientY);
    }, { passive: false });

    this.joyZone.addEventListener('touchmove', (e) => {
      if (this.joyTouchId === null) return;
      for (let i = 0; i < e.changedTouches.length; i++) {
        const t = e.changedTouches[i];
        if (t.identifier === this.joyTouchId) {
          e.preventDefault();
          this.updateJoystick(t.clientX, t.clientY);
          break;
        }
      }
    }, { passive: false });

    const endJoy = (e: TouchEvent): void => {
      if (this.joyTouchId === null) return;
      for (let i = 0; i < e.changedTouches.length; i++) {
        if (e.changedTouches[i].identifier === this.joyTouchId) {
          this.joyTouchId = null;
          this.moveX = 0;
          this.moveZ = 0;
          this.sprint = false;
          this.joyKnob.style.transform = 'translate(0px, 0px)';
          break;
        }
      }
    };
    this.joyZone.addEventListener('touchend', endJoy, { passive: true });
    this.joyZone.addEventListener('touchcancel', endJoy, { passive: true });

    // Right-half Touch Look
    this.lookZone.addEventListener('touchstart', (e) => {
      e.preventDefault();
      this.callbacks.onUserGesture();
      if (this.lookTouchId !== null) return;
      const touch = e.changedTouches[0];
      if (!touch) return;
      this.lookTouchId = touch.identifier;
      this.lookLastX = touch.clientX;
      this.lookLastY = touch.clientY;
    }, { passive: false });

    this.lookZone.addEventListener('touchmove', (e) => {
      if (this.lookTouchId === null) return;
      for (let i = 0; i < e.changedTouches.length; i++) {
        const t = e.changedTouches[i];
        if (t.identifier === this.lookTouchId) {
          e.preventDefault();
          const dx = (t.clientX - this.lookLastX) * LOOK_SENSITIVITY_MULTIPLIER;
          const dy = (t.clientY - this.lookLastY) * LOOK_SENSITIVITY_MULTIPLIER;
          this.lookLastX = t.clientX;
          this.lookLastY = t.clientY;
          this.callbacks.onLookDelta(dx, dy);
          break;
        }
      }
    }, { passive: false });

    const endLook = (e: TouchEvent): void => {
      if (this.lookTouchId === null) return;
      for (let i = 0; i < e.changedTouches.length; i++) {
        if (e.changedTouches[i].identifier === this.lookTouchId) {
          this.lookTouchId = null;
          break;
        }
      }
    };
    this.lookZone.addEventListener('touchend', endLook, { passive: true });
    this.lookZone.addEventListener('touchcancel', endLook, { passive: true });

    // DRILL hold button
    this.drillBtn.addEventListener('touchstart', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.callbacks.onUserGesture();
      if (this.drillTouchId !== null) return;
      const touch = e.changedTouches[0];
      if (!touch) return;
      this.drillTouchId = touch.identifier;
      this.drilling = true;
      this.drillBtn.classList.add('is-pressed');
    }, { passive: false });

    const endDrill = (e: TouchEvent): void => {
      if (this.drillTouchId === null) return;
      for (let i = 0; i < e.changedTouches.length; i++) {
        if (e.changedTouches[i].identifier === this.drillTouchId) {
          this.drillTouchId = null;
          this.drilling = false;
          this.drillBtn.classList.remove('is-pressed');
          break;
        }
      }
    };
    this.drillBtn.addEventListener('touchend', endDrill, { passive: true });
    this.drillBtn.addEventListener('touchcancel', endDrill, { passive: true });

    // BURST tap button
    this.burstBtn.addEventListener('touchstart', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.callbacks.onUserGesture();
      this.callbacks.onBurst();
    }, { passive: false });

    // JUMP tap button
    this.jumpBtn.addEventListener('touchstart', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.callbacks.onUserGesture();
      this.callbacks.onJump();
    }, { passive: false });

    // C4 plant tap button
    this.c4Btn.addEventListener('touchstart', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.callbacks.onUserGesture();
      this.callbacks.onPlantC4?.();
    }, { passive: false });

    // DET detonate tap button
    this.detBtn.addEventListener('touchstart', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.callbacks.onUserGesture();
      this.callbacks.onDetonateC4?.();
    }, { passive: false });

    // AUTO-DRILL toggle button
    const toggleAutoDrill = (): void => {
      this.callbacks.onUserGesture();
      this.autoDrill = !this.autoDrill;
      this.autoDrillBtn.classList.toggle('is-active', this.autoDrill);
      this.autoDrillBtn.setAttribute('aria-pressed', String(this.autoDrill));
      this.autoDrillBtn.textContent = this.autoDrill ? 'AUTO ON' : 'AUTO';
      this.callbacks.onAutoDrillToggle?.(this.autoDrill);
    };
    this.autoDrillBtn.addEventListener('touchstart', (e) => {
      e.preventDefault();
      e.stopPropagation();
      toggleAutoDrill();
    }, { passive: false });
  }

  private updateJoystick(clientX: number, clientY: number): void {
    const rawDx = clientX - this.joyCenterX;
    const rawDy = clientY - this.joyCenterY;
    const dist = Math.hypot(rawDx, rawDy);
    const clampedDist = Math.min(JOY_MAX_RADIUS, dist);
    const angle = Math.atan2(rawDy, rawDx);

    const knobX = Math.cos(angle) * clampedDist;
    const knobY = Math.sin(angle) * clampedDist;
    this.joyKnob.style.transform = `translate(${knobX.toFixed(1)}px, ${knobY.toFixed(1)}px)`;

    const norm = clampedDist / JOY_MAX_RADIUS;
    if (norm < 0.12) {
      this.moveX = 0;
      this.moveZ = 0;
      this.sprint = false;
      return;
    }

    this.moveX = knobX / JOY_MAX_RADIUS;
    // Screen up (-Y) maps to forward (+Z in virtualMoveZ)
    this.moveZ = -knobY / JOY_MAX_RADIUS;
    this.sprint = norm > 0.85;
  }

  dispose(): void {
    window.removeEventListener('resize', this.onResizeBound);
    window.removeEventListener('orientationchange', this.onResizeBound);
    this.unsubPwa();
    this.container.innerHTML = '';
  }
}
