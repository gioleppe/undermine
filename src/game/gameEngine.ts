import * as THREE from 'three';
import {
  MATERIALS,
  VOXEL_SIZE,
  VoxelMaterial,
  gameEvents,
  formatSeedCode,
  getActiveUpgrades,
  getLastMissionId,
  getMissionRecord,
  getSettings,
  parseSeedCode,
  setLastMissionId,
  updateSettings,
  type ArchetypeBuildOptions,
  type ArchetypeId,
  type GoalDef,
  type GoalProgress,
  type LevelLoadout,
  type MissionRecord,
  type VoxBinModuleData,
} from '../core';
import {
  getCampaignProgress,
  getMission,
  getNextMissionInOrder,
  getRecommendedMission,
  isMissionCleared,
  isMissionUnlocked,
  resolveMissionGoals,
  type MissionDef,
} from '../campaign';
import { loadVoxBinCatalog, raycastVoxels, VoxelChunkMeshManager, VoxelGrid } from '../voxel';
import { DetachmentSystem, RapierPhysicsWorld } from '../physics';
import { generateLevel, type GeneratedLevel } from '../procgen';
import {
  C4_MAX_PLANT_DISTANCE_M,
  C4System,
  DrillActions,
  DrillViewmodel,
  FpsController,
  type C4State,
} from '../player';
import { CameraShake, ParticleSystem, SparkSystem, XRayOverlay } from '../fx';
import { AudioManager } from '../audio';
import {
  HudController,
  OverlayController,
  TouchControls,
  generateRandomSeedCode,
  getMissionFromUrl,
  getSeedFromUrl,
  isTouchDevice,
  pwaController,
  setMissionInUrl,
  setSeedInUrl,
  type PreviewResult,
} from '../ui';
import { LevelSession } from './levelSession';
import { RegionMarkers } from './regionMarkers';
import { createSceneSetup, type SceneSetup } from './sceneSetup';

/**
 * Per-level options a caller (e.g. the campaign) can pin when loading a seed.
 * Remembered by the engine so Retry / [R] reloads the same level with the same options.
 */
export interface LevelLoadOptions {
  /** Pinned blueprint options (variant / armor) passed to `generateLevel`. */
  build?: ArchetypeBuildOptions;
  /** Tools issued for the level (stored on `config.loadout`). undefined = free-play defaults. */
  loadout?: LevelLoadout;
  /** Campaign mission id (stored on `config.missionId`). */
  missionId?: string;
}

const ROMAN = ['0', 'I', 'II', 'III', 'IV', 'V', 'VI'];

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false);
}

export interface UndermineDebugApi {
  getState: () => {
    ready: boolean;
    seedCode: string;
    archetype: ArchetypeId;
    overlayMode: string;
    isLocked: boolean;
    drillLoaded: boolean;
    solidVoxels: number;
    drilledCount: number;
    collapsedRatio: number;
    /** Campaign mission of the current level (null = free play). */
    missionId: string | null;
    /** The start screen is orbiting the camera around the loaded structure. */
    previewing: boolean;
    /** The current level has been played (entered play at least once). */
    levelTouched: boolean;
    activeDebris: number;
    activeTelegraphs: number;
    stars: number;
    cleared: boolean;
    blastedCount: number;
    chargesUsed: number;
    burstsUsed: number;
    c4: C4State;
  };
  startPlay: () => void;
  loadSeed: (seedCode: string, levelOptions?: LevelLoadOptions) => void;
  /** Loads a campaign mission by id, ignoring lock state (QA). Returns false for unknown ids. */
  startMission: (missionId: string) => boolean;
  /** Sets the current level's C4 loadout (number = fixed charges, null = free play). Reloads nothing. */
  setC4Loadout: (charges: number | null) => void;
  triggerTestDrill: (steps?: number) => { broken: number; detached: number };
  triggerTestBurst: () => { broken: number };
  triggerUndercutCollapse: () => { detachedClusters: number; activeDebris: number };
  /** QA: the loaded level in voxel space (grid size, load zones, regions, goals, metrics). */
  getLevelInfo: () => QaLevelInfo | null;
  /** QA: material id at a voxel (0 = air). */
  getVoxel: (x: number, y: number, z: number) => number;
  /**
   * QA: drills (non-piercing: Armored Steel and Bedrock survive) up to `maxVoxels` voxels of a
   * sphere / box shape, nearest-to-`from` first, emitting the same `voxel:broken` (cause 'drill')
   * events as the real drill; the next frame runs the usual detachment pass.
   */
  drillShape: (shape: QaDrillShape, maxVoxels?: number) => { broken: number; remaining: number };
  /**
   * QA: plants one C4 charge like a player standing in open air next to voxel (x, y, z) and
   * aiming at it (real `C4System` path: surface anchoring, reach, loadout).
   */
  plantC4At: (x: number, y: number, z: number) => QaPlantResult;
  /** QA: presses DET (arms every planted charge; they fire in sequence from the main loop). */
  detonateC4: () => number;
  /** QA: live goal progress and session counters. */
  getGoals: () => QaGoalState | null;
  /** QA: active debris bodies and play clock (stall / NaN detection). */
  getPhysicsInfo: () => QaPhysicsInfo;
  /** QA: recent detachments (play-clock seconds, voxel count), oldest first. */
  getDetachLog: () => Array<{ t: number; voxels: number }>;
}

export interface QaLevelInfo {
  missionId: string | null;
  seedCode: string;
  size: [number, number, number];
  voxelSize: number;
  loadZones: Array<[number, number, number]>;
  regions: Array<{ id: string; kind: string; label: string; min: [number, number, number]; max: [number, number, number] }>;
  goals: GoalDef[];
  structuralVoxels: number;
  coreVoxels: number;
  c4Charges: number | null;
}

export interface QaDrillShape {
  center: [number, number, number];
  /** Sphere radius (voxels); ignored when `box` is set. */
  radius?: number;
  /** Box half extents (voxels). */
  box?: [number, number, number];
  /** Skip voxels inside `preserve` regions. */
  spare?: boolean;
  /** Voxel-space point the player drills from (nearest voxels go first). Default: the centre. */
  from?: [number, number, number];
  /** Lowest layer drilled (default 2, like the solvability simulator). */
  minY?: number;
}

export interface QaPlantResult {
  result: string;
  /** Anchor voxel and its distance (voxels) from the requested target. */
  anchor?: [number, number, number];
  distance?: number;
}

export interface QaGoalState {
  elapsedSeconds: number;
  cleared: boolean;
  stars: number;
  collapsedPct: number;
  coresDropped: number;
  coreVoxels: number;
  drilledCount: number;
  blastedCount: number;
  chargesUsed: number;
  burstsUsed: number;
  largestDrop: number;
  maxChainCount: number;
  preserved: Record<string, number>;
  goals: Array<{ id: string; type: string; star: number; target: number; current: number; completed: boolean }>;
}

export interface QaPhysicsInfo {
  /** Largest active debris bodies. */
  top: Array<{ voxels: number; pos: [number, number, number]; initialY: number; tiltDeg: number }>;
  playClock: number;
  bodies: number;
  telegraphs: number;
  uncountedVoxels: number;
  /** Bodies with a non-finite position or velocity. */
  nanBodies: number;
  /** Highest body still moving (y in metres, -1 when none). */
  movingMaxY: number;
  /** Bodies still moving faster than 0.25 m/s. */
  moving: number;
}

declare global {
  interface Window {
    __UNDERMINE__?: UndermineDebugApi;
  }
}

export class GameEngine {
  private readonly canvasContainer: HTMLElement;
  private readonly hudContainer: HTMLElement;
  private readonly overlayContainer: HTMLElement;
  private readonly touchContainer: HTMLElement | null;

  private sceneSetup!: SceneSetup;
  private meshManager!: VoxelChunkMeshManager;
  private physicsWorld!: RapierPhysicsWorld;
  private detachment!: DetachmentSystem;
  private fpsController!: FpsController;
  private drillViewmodel!: DrillViewmodel;
  private drillActions!: DrillActions;
  private c4System!: C4System;
  private particles!: ParticleSystem;
  private sparks!: SparkSystem;
  private cameraShake!: CameraShake;
  private steelXRay!: XRayOverlay;
  private audio!: AudioManager;
  private hud!: HudController;
  private overlay!: OverlayController;
  private touchControls!: TouchControls;
  private regionMarkers!: RegionMarkers;

  private modules: Record<string, VoxBinModuleData> = {};
  private currentGrid: VoxelGrid | null = null;
  private currentLevel: GeneratedLevel | null = null;
  private session: LevelSession | null = null;
  /** Options of the level currently loaded (re-used by Retry / [R]). */
  private lastLevelOptions: LevelLoadOptions | undefined;
  /** Blast waiting for its detachment pass, so freshly cut debris also gets pushed. */
  private pendingBlastImpulse: { pos: [number, number, number]; radius: number } | null = null;
  private c4BrokenFxCounter = 0;
  /** Resolved mission goals for the briefing UI (generating a level is not free). */
  private readonly missionGoalCache = new Map<string, GoalDef[]>();
  /** Mission record when the current mission level was loaded (victory "new best" diff). */
  private recordAtLoad: MissionRecord | undefined;
  /** The current level has entered play at least once (a preview must not replace it silently). */
  private levelTouched = false;

  // Start-screen structure preview (establishing-shot orbit)
  private previewActive = false;
  private previewAngle = 0;
  private previewStatic = false;
  private readonly previewCenter = new THREE.Vector3();
  private readonly previewSize = new THREE.Vector3(6, 6, 6);
  private viewOffsetApplied = false;
  /** Player FOV, restored when the preview (which uses a longer lens) ends. */
  private playerFov: number | null = null;

  private ready = false;
  private disposed = false;
  private rafId = 0;
  private lastTimestamp = 0;

  // Input state
  private lmbDown = false;
  private rmbPressed = false;
  private burstKeyPressed = false;
  private voxelsBrokenThisFrame = false;
  /** Sum (x, y, z, count) of world positions of the voxels the player broke this frame. */
  private readonly brokenSum: [number, number, number, number] = [0, 0, 0, 0];
  private burstFlash = 0;
  private recentDropTimes: number[] = [];
  private scanActiveRemaining = 0;
  private scanCooldownRemaining = 0;
  private scannedIndices: number[] = [];
  private hudUpdateAccum = 0;
  private reconcileAccum = 0;
  private resumingUntil = 0;
  /** Game seconds simulated while in play (QA clock; keeps running after a clear in sandbox). */
  private playClock = 0;
  /** QA: recent detachments (play-clock time, voxels), newest last. */
  private readonly qaDetachLog: Array<{ t: number; voxels: number }> = [];

  private readonly unsubscribers: Array<() => void> = [];

  constructor(
    canvasContainer: HTMLElement,
    hudContainer: HTMLElement,
    overlayContainer: HTMLElement,
    touchContainer?: HTMLElement | null
  ) {
    this.canvasContainer = canvasContainer;
    this.hudContainer = hudContainer;
    this.overlayContainer = overlayContainer;
    this.touchContainer = touchContainer ?? null;
  }

  async init(): Promise<void> {
    const isMobile = isTouchDevice();
    this.sceneSetup = createSceneSetup(this.canvasContainer, { mobile: isMobile });

    this.meshManager = new VoxelChunkMeshManager();
    this.sceneSetup.scene.add(this.meshManager.group);

    this.physicsWorld = new RapierPhysicsWorld({ mobile: isMobile });
    this.detachment = new DetachmentSystem(this.sceneSetup.scene, this.physicsWorld, {
      mobile: isMobile,
    });

    this.fpsController = new FpsController(this.sceneSetup.camera, this.sceneSetup.renderer.domElement);
    this.drillViewmodel = new DrillViewmodel(this.sceneSetup.camera);
    this.drillActions = new DrillActions();
    this.c4System = new C4System(this.sceneSetup.scene, this.sceneSetup.camera, null, gameEvents);

    this.particles = new ParticleSystem();
    this.sparks = new SparkSystem();
    this.cameraShake = new CameraShake();
    this.sceneSetup.scene.add(this.particles.group);
    this.sceneSetup.scene.add(this.sparks.group);
    this.steelXRay = new XRayOverlay(0x7dd3fc);
    this.sceneSetup.scene.add(this.steelXRay.group);
    this.regionMarkers = new RegionMarkers();
    this.sceneSetup.scene.add(this.regionMarkers.group);

    this.audio = new AudioManager();
    this.hud = new HudController(this.hudContainer);
    this.overlay = new OverlayController(
      {
        onResume: () => this.resumePlay(),
        onStartSeed: (seedCode) => {
          this.audio.unlock();
          this.audio.playUiClick();
          this.loadSeed(seedCode, true);
        },
        onStartMission: (missionId) => {
          this.audio.unlock();
          this.audio.playUiClick();
          this.startMission(missionId, true);
        },
        getMissionGoals: (missionId, allowGenerate) => this.getMissionGoals(missionId, allowGenerate),
        getLiveGoals: () => this.session?.getGoalProgress() ?? null,
        onPreviewMission: (missionId, force) => this.requestPreview(missionId, force),
        onPreviewSeed: (seedCode, force) => this.requestSeedPreview(seedCode, force),
        onRetrySeed: () => {
          this.audio.unlock();
          this.audio.playUiClick();
          this.reloadCurrentLevel(true);
        },
        onNextSeed: (archetype) => {
          this.audio.unlock();
          this.audio.playUiClick();
          const nextArch = archetype ?? this.currentLevel?.config.archetype;
          this.loadSeed(generateRandomSeedCode(nextArch), true);
        },
        onOpenContracts: () => {
          this.audio.unlock();
          this.audio.playUiClick();
          if (this.currentLevel) {
            const missionId = this.getCurrentMissionId();
            this.overlay.showStart(
              this.currentLevel.config.seedCode,
              this.currentLevel.config.archetype,
              true,
              missionId
                ? { missionId, selectMissionId: missionId, tab: 'campaign' }
                : { missionId: null }
            );
          }
        },
        onToggleMute: () => {
          this.audio.unlock();
          const muted = this.audio.toggleMute();
          this.hud.setMuted(muted);
          this.overlay.syncSettings(getSettings());
        },
        onToggleKnockback: () => {
          this.audio.unlock();
          this.audio.playUiClick();
          const current = getSettings();
          const updated = updateSettings({ rubbleKnockback: !current.rubbleKnockback });
          this.overlay.syncSettings(updated);
        },
      },
      this.overlayContainer
    );

    const settings = getSettings();
    this.hud.setMuted(settings.muted);
    this.overlay.syncSettings(settings);

    this.touchControls = new TouchControls(
      {
        onLookDelta: (dx, dy) => {
          this.fpsController.addTouchLookDelta(dx, dy);
        },
        onJump: () => {
          this.fpsController.queueJump();
        },
        onBurst: () => {
          this.burstKeyPressed = true;
        },
        onAutoDrillToggle: (enabled) => {
          this.audio.playUiClick();
          this.hud.showToast(enabled ? 'AUTO-DRILL: ON' : 'AUTO-DRILL: OFF', enabled ? 'green' : 'amber');
        },
        onPause: () => {
          this.audio.playUiClick();
          if (this.currentLevel) {
            this.touchControls.setVisible(false);
            this.hud.setVisible(false);
            this.overlay.showPause(
              this.currentLevel.config.seedCode,
              this.currentLevel.config.archetype,
              this.getCurrentMissionId()
            );
          }
        },
        onReset: () => {
          this.audio.playUiClick();
          this.reloadCurrentLevel(true);
        },
        onNextSeed: () => {
          this.audio.playUiClick();
          this.advance(true);
        },
        onScan: () => {
          this.triggerStructuralScan();
        },
        onPlantC4: () => {
          this.plantC4();
        },
        onDetonateC4: () => {
          this.detonateC4();
        },
        onToggleFullscreen: () => {
          this.audio.playUiClick();
          void pwaController.toggleFullscreen(true);
        },
        onUserGesture: () => {
          this.audio.unlock();
        },
      },
      this.touchContainer
    );
    this.fpsController.setTouchActive(this.touchControls.isEnabled());

    pwaController.init();
    const syncFullscreenUi = (): void => {
      this.touchControls.setFullscreenState(
        pwaController.isFullscreenSupported(),
        pwaController.isFullscreen()
      );
    };
    syncFullscreenUi();
    this.unsubscribers.push(pwaController.subscribe(syncFullscreenUi));

    // Load voxel catalog, Rapier WASM, and drill CAD GLBs in parallel
    const [catalogResult] = await Promise.all([
      loadVoxBinCatalog('./voxels'),
      this.physicsWorld.init(),
      this.drillViewmodel.load('./models').catch((err) => {
        console.warn('Drill viewmodel load warning:', err);
      }),
    ]);

    this.modules = catalogResult.modules;

    this.bindEvents();
    this.bindInput();

    // Initial level (behind the start overlay): ?mission= (if unlocked) > ?seed= (free play) >
    // the last / recommended campaign mission.
    const progress = getCampaignProgress();
    const urlMission = getMission(getMissionFromUrl());
    const urlSeed = getSeedFromUrl();
    const lastMission = getMission(getLastMissionId());
    let initialMission: MissionDef | undefined;
    if (urlMission && isMissionUnlocked(progress, urlMission.id)) {
      initialMission = urlMission;
    } else if (!urlSeed) {
      initialMission =
        lastMission && isMissionUnlocked(progress, lastMission.id)
          ? lastMission
          : getRecommendedMission(progress);
    }
    if (initialMission) {
      this.startMission(initialMission.id, false, true);
      this.overlay.showStart(this.currentLevel!.config.seedCode, initialMission.blueprint.archetype, false, {
        missionId: initialMission.id,
        selectMissionId: initialMission.id,
        tab: 'campaign',
      });
    } else {
      const initialSeed = urlSeed ? parseSeedCode(urlSeed).normalized : 'ARCH-4821';
      this.loadSeed(initialSeed, false);
      this.overlay.showStart(initialSeed, parseSeedCode(initialSeed).archetype, false, {
        missionId: null,
        tab: 'freeplay',
      });
    }
    this.hud.setVisible(false);

    this.ready = true;
    this.exposeDebugApi();

    this.lastTimestamp = performance.now();
    this.rafId = requestAnimationFrame(this.loop);
  }

  private bindEvents(): void {
    this.unsubscribers.push(
      gameEvents.on('voxel:damaged', (ev) => {
        const spec = MATERIALS[ev.material];
        this.particles.spawnVoxelChips(ev.worldPos, ev.material, 2, 0.7);
        if (spec.sparks) {
          this.sparks.spawnSparks(ev.worldPos, [0, 1, 0], 6, 0xffe48a);
        }
        this.audio.playMaterialChip(ev.material);
      }),
      gameEvents.on('voxel:broken', (ev) => {
        const spec = MATERIALS[ev.material];
        // A C4 blast breaks up to ~1-2k voxels at once: only every 4th spawns FX.
        const spawnFx = ev.cause !== 'c4' || this.c4BrokenFxCounter++ % 4 === 0;
        if (spawnFx) {
          this.particles.spawnVoxelChips(ev.worldPos, ev.material, ev.cause === 'c4' ? 3 : 5, ev.cause === 'c4' ? 1.6 : 1.0);
          this.particles.spawnDustPuff(ev.worldPos, spec.colorHex, 2, 0.7);
          if (spec.sparks) {
            this.sparks.spawnSparks(ev.worldPos, [0, 1, 0], 10, 0xfff0aa);
          }
        }
        this.session?.onVoxelBroken(ev.cause, ev.material);
        if (ev.byPlayer) {
          this.voxelsBrokenThisFrame = true;
          // Where support is being removed this frame (debris tips away from it).
          this.brokenSum[0] += ev.worldPos[0];
          this.brokenSum[1] += ev.worldPos[1];
          this.brokenSum[2] += ev.worldPos[2];
          this.brokenSum[3]++;
        }
      }),
      gameEvents.on('drill:burst', (ev) => {
        this.session?.onBurstUsed();
        this.burstFlash = 1.0;
        this.cameraShake.addTrauma(0.55);
        this.audio.playBurstBlast();
        this.particles.spawnDustPuff(ev.worldPos, 0xc9bca4, 10, 1.4);
        this.sparks.spawnSparks(ev.worldPos, ev.direction, 18, 0xffb347);
      }),
      gameEvents.on('c4:detonated', (ev) => {
        this.onC4Detonated(ev.worldPos, ev.radius, ev.shockRadius, ev.brokenCount, ev.sequenceIndex, ev.sequenceLength);
      }),
      gameEvents.on('c4:refunded', () => {
        this.hud.showToast('C4 LOST ITS ANCHOR — CHARGE REFUNDED', 'amber');
      }),
      gameEvents.on('physics:stress', (ev) => {
        this.audio.playStressCreak();
        this.particles.spawnDustPuff(ev.worldCenter, 0xd4b483, 8, 1.2);
        this.cameraShake.addTrauma(0.22);
        this.hud.showToast('STRUCTURAL STRESS DETECTED', 'amber');
      }),
      gameEvents.on('physics:detached', (ev) => {
        this.qaDetachLog.push({ t: this.playClock, voxels: ev.voxelCount });
        if (this.qaDetachLog.length > 400) this.qaDetachLog.shift();
        const massRatio = Math.min(1, ev.voxelCount / 600);
        this.audio.playCollapseThud(massRatio);
        this.particles.spawnCollapseDust(ev.worldCenter, Math.min(28, 6 + Math.floor(ev.voxelCount / 30)));
        this.cameraShake.addTrauma(0.35 + massRatio * 0.55);
        if (ev.voxelCount >= 40) {
          this.cameraShake.triggerHitstop(0.04);
        }
        if (ev.voxelCount >= 250) {
          this.hud.showToast(`MASSIVE COLLAPSE: ${ev.voxelCount.toLocaleString()} VOXELS`, 'amber');
        }
        // Cascade combo tracking (2+ significant detachments within 3.2s)
        if (ev.voxelCount >= 20) {
          const nowSec = performance.now() / 1000;
          this.recentDropTimes = this.recentDropTimes.filter((t) => nowSec - t <= 3.2);
          this.recentDropTimes.push(nowSec);
          if (this.recentDropTimes.length >= 2) {
            const count = this.recentDropTimes.length;
            const label =
              count >= 4
                ? `${count}× CATACLYSM CASCADE!`
                : count === 3
                  ? `3× STRUCTURAL CASCADE!`
                  : `2× CHAIN COLLAPSE!`;
            this.hud.showToast(label, 'green');
            this.audio.playCascadeCombo(count);
          }
        }
        this.session?.onDetachment(ev);
      }),
      gameEvents.on('physics:shatter', (ev) => {
        this.audio.playDebrisImpact(ev.material, Math.max(0.55, ev.intensity), 28);
        this.particles.spawnVoxelChips(ev.worldPos, ev.material, Math.min(18, ev.pieceCount * 3), 1.3);
        this.particles.spawnCollapseDust(ev.worldPos, 8);
        this.cameraShake.addTrauma(Math.min(0.4, ev.intensity * 0.25));
      }),
      gameEvents.on('physics:impact', (ev) => {
        this.audio.playDebrisImpact(ev.material, ev.intensity, ev.massKg);
        const spec = MATERIALS[ev.material];
        this.particles.spawnVoxelChips(ev.worldPos, ev.material, Math.max(2, Math.round(ev.intensity * 6)), 0.85);
        this.particles.spawnDustPuff(ev.worldPos, spec.colorHex, Math.max(1, Math.round(ev.intensity * 4)), 0.85);
        if (ev.massKg >= 18 && ev.intensity >= 0.45) {
          this.cameraShake.addTrauma(Math.min(0.22, ev.intensity * 0.16));
        }
      }),
      gameEvents.on('physics:crumble', (ev) => {
        this.audio.playCrumbleTick(ev.material);
        const spec = MATERIALS[ev.material];
        this.particles.spawnVoxelChips(ev.worldPos, ev.material, 2, 0.7);
        this.particles.spawnDustPuff(ev.worldPos, spec.colorHex, 1, 0.55);
      }),
      gameEvents.on('level:cleared', (ev) => {
        this.audio.playLevelClear();
        this.hud.showToast(`STRUCTURE DEMOLISHED — ${ev.stars}★`, 'green');
        this.touchControls.setVisible(false);
        this.fpsController.exitPointerLock();
        const stats = this.session?.getVictoryStats();
        if (stats) {
          this.hud.hideMissionCard();
          this.overlay.showVictory({ ...stats, previousRecord: this.recordAtLoad });
        }
      }),
      gameEvents.on('audio:mute', (ev) => {
        this.hud.setMuted(ev.muted);
      })
    );
  }

  private bindInput(): void {
    const dom = this.sceneSetup.renderer.domElement;

    const onMouseDown = (e: MouseEvent): void => {
      this.audio.unlock();
      if (this.overlay.getMode() !== 'hidden') return;
      if (!this.fpsController.isLocked) {
        this.fpsController.requestPointerLock();
        return;
      }
      if (e.button === 0) {
        this.lmbDown = true;
      } else if (e.button === 2) {
        this.rmbPressed = true;
      }
    };

    const onMouseUp = (e: MouseEvent): void => {
      if (e.button === 0) {
        this.lmbDown = false;
      }
    };

    const onContextMenu = (e: MouseEvent): void => {
      e.preventDefault();
    };

    const onKeyDown = (e: KeyboardEvent): void => {
      // Ignore shortcuts while typing in the seed input box
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;

      if (e.code === 'KeyM') {
        this.audio.unlock();
        const muted = this.audio.toggleMute();
        this.hud.setMuted(muted);
        this.overlay.syncSettings(getSettings());
        return;
      }

      // The start / campaign screen owns its own navigation (and may be showing a preview).
      if ((e.code === 'KeyR' || e.code === 'KeyN') && this.overlay.getMode() === 'start') return;

      if (e.code === 'KeyR' && this.currentLevel) {
        this.audio.unlock();
        this.audio.playUiClick();
        const playNow = this.overlay.getMode() === 'hidden';
        this.reloadCurrentLevel(playNow);
        return;
      }

      if (e.code === 'KeyN') {
        this.audio.unlock();
        this.audio.playUiClick();
        const playNow = this.overlay.getMode() === 'hidden';
        this.advance(playNow);
        return;
      }

      if (e.code === 'KeyF' && pwaController.isFullscreenSupported()) {
        this.audio.unlock();
        void pwaController.toggleFullscreen(this.touchControls.isEnabled());
        return;
      }

      if (e.code === 'KeyQ' && this.overlay.getMode() === 'hidden') {
        this.triggerStructuralScan();
        return;
      }

      if (e.code === 'KeyG' && this.overlay.getMode() === 'hidden') {
        this.plantC4();
        return;
      }

      if (e.code === 'KeyX' && this.overlay.getMode() === 'hidden') {
        this.detonateC4();
        return;
      }

      if (e.code === 'KeyE' && this.overlay.getMode() === 'hidden') {
        this.burstKeyPressed = true;
      }
    };

    const onPointerLockChange = (): void => {
      const locked = document.pointerLockElement === dom;
      if (!locked) {
        this.lmbDown = false;
        this.audio.setDrillState(false, false, VoxelMaterial.Air);
        // Ignore stale unlock events fired right after resumePlay() (e.g. from Victory screen exitPointerLock)
        if (performance.now() < this.resumingUntil) {
          return;
        }
        if (this.overlay.getMode() === 'hidden' && this.currentLevel) {
          this.overlay.showPause(
            this.currentLevel.config.seedCode,
            this.currentLevel.config.archetype,
            this.getCurrentMissionId()
          );
          this.hud.setVisible(false);
        }
      } else {
        this.resumingUntil = 0;
        this.overlay.hide();
        this.hud.setVisible(true);
      }
    };

    const unlockOnGesture = (): void => {
      this.audio.unlock();
    };
    window.addEventListener('pointerdown', unlockOnGesture, { passive: true });
    window.addEventListener('touchstart', unlockOnGesture, { passive: true });
    window.addEventListener('keydown', unlockOnGesture, { passive: true });

    dom.addEventListener('mousedown', onMouseDown);
    window.addEventListener('mouseup', onMouseUp);
    dom.addEventListener('contextmenu', onContextMenu);
    window.addEventListener('keydown', onKeyDown);
    document.addEventListener('pointerlockchange', onPointerLockChange);

    this.unsubscribers.push(() => {
      window.removeEventListener('pointerdown', unlockOnGesture);
      window.removeEventListener('touchstart', unlockOnGesture);
      window.removeEventListener('keydown', unlockOnGesture);
      dom.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('mouseup', onMouseUp);
      dom.removeEventListener('contextmenu', onContextMenu);
      window.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('pointerlockchange', onPointerLockChange);
    });
  }

  /**
   * Loads (or reloads) a level. `levelOptions` pins the blueprint and issues the loadout;
   * omit it for free play. The options are remembered so Retry reloads the same level.
   */
  loadSeed(
    seedCode: string,
    enterPlay: boolean,
    levelOptions?: LevelLoadOptions,
    opts?: { preview?: boolean }
  ): void {
    const generated = generateLevel(seedCode, this.modules, levelOptions?.build);
    if (levelOptions?.loadout) {
      generated.config.loadout = { ...levelOptions.loadout };
    }
    if (levelOptions?.missionId !== undefined) {
      generated.config.missionId = levelOptions.missionId;
    }
    this.lastLevelOptions = levelOptions
      ? {
          build: levelOptions.build ? { ...levelOptions.build } : undefined,
          loadout: levelOptions.loadout ? { ...levelOptions.loadout } : undefined,
          missionId: levelOptions.missionId,
        }
      : undefined;
    this.currentLevel = generated;
    this.currentGrid = generated.grid;

    // A start-screen preview is not a deployment: leave the URL alone.
    if (!opts?.preview) {
      if (generated.config.missionId) {
        setMissionInUrl(generated.config.missionId);
      } else {
        setSeedInUrl(generated.config.seedCode);
      }
    }
    this.levelTouched = false;
    this.recordAtLoad = generated.config.missionId ? getMissionRecord(generated.config.missionId) : undefined;

    // Reset physics, FX, and mesher
    this.detachment.reset(this.currentGrid);
    this.c4System.setGrid(this.currentGrid);
    this.c4System.setLoadout(generated.config.loadout);
    this.c4System.clearCharges();
    this.pendingBlastImpulse = null;
    this.particles.clear();
    this.sparks.clear();
    this.steelXRay.clear();
    this.cameraShake.reset();
    this.drillActions.resetCooldown();
    this.lmbDown = false;
    this.rmbPressed = false;
    this.burstKeyPressed = false;
    this.recentDropTimes = [];
    this.scanActiveRemaining = 0;
    this.scanCooldownRemaining = 0;
    this.scannedIndices = [];
    this.reconcileAccum = 0;
    this.qaDetachLog.length = 0;

    this.meshManager.rebuildAll(this.currentGrid);
    this.physicsWorld.syncTerrainColliders(this.currentGrid, true);

    // Position player at spawn facing the center of the structure
    const lookTarget: [number, number, number] = [0, Math.min(3.0, generated.grid.height * 0.15 * 0.4), 0];
    this.fpsController.setPosition(generated.playerSpawn, lookTarget);

    this.session = new LevelSession(generated);
    this.hud.setLevel(generated.config);
    this.hud.updateProgress(this.session.getHudProgress());
    this.regionMarkers.setLevel(generated.grid, generated.config.regions, generated.config.goals);
    if (this.previewActive) this.computePreviewBounds();

    gameEvents.emit('level:loaded', { config: generated.config });

    if (enterPlay) {
      this.resumePlay();
      const mission = getMission(generated.config.missionId);
      if (mission) this.showMissionCard(mission);
    } else {
      this.hud.hideMissionCard();
    }
  }

  private showMissionCard(mission: MissionDef): void {
    const primary = this.currentLevel?.config.goals.find((g) => g.star === 1);
    this.hud.showMissionCard({
      kicker: `ACT ${ROMAN[mission.actIndex] ?? mission.actIndex} · ${mission.finale ? 'FINALE' : mission.index}`,
      title: mission.title,
      objective: primary?.label ?? '',
      intel: mission.intel,
    });
  }

  // ─── Start-screen structure preview ───────────────────────────────────────

  /**
   * Shows `missionId`'s structure behind the start screen (null = whatever level is loaded),
   * orbiting the camera around it. Never records progress or starts timers: the level is
   * loaded without entering play. A level that has been played is only replaced when
   * `force` is set (the player confirmed abandoning the run).
   */
  /** Free Play tab: show a free-play seed behind the start screen (same rules as missions). */
  requestSeedPreview(seedCode: string, force = false): PreviewResult {
    const inProgress = this.levelTouched && !!this.session && !this.session.cleared;
    const normalized = parseSeedCode(seedCode).normalized;
    const cfg = this.currentLevel?.config;
    const isCurrent = !!cfg && !cfg.missionId && cfg.seedCode === normalized;
    if (isCurrent && !this.levelTouched) {
      this.beginPreview();
      return { status: 'ready', replacedRun: false };
    }
    if (inProgress && !force) {
      this.previewActive = false;
      return { status: isCurrent ? 'active_run' : 'blocked', replacedRun: false };
    }
    const replacedRun = this.levelTouched;
    this.loadSeed(normalized, false, undefined, { preview: true });
    this.beginPreview();
    return { status: 'ready', replacedRun };
  }

  requestPreview(missionId: string | null, force = false): PreviewResult {
    const inProgress = this.levelTouched && !!this.session && !this.session.cleared;
    if (missionId === null) {
      if (this.levelTouched || !this.currentLevel) {
        this.previewActive = false;
        return { status: 'active_run', replacedRun: false };
      }
      this.beginPreview();
      return { status: 'ready', replacedRun: false };
    }
    const mission = getMission(missionId);
    if (!mission) return { status: 'missing', replacedRun: false };
    const isCurrent = this.getCurrentMissionId() === mission.id;
    if (isCurrent && !this.levelTouched) {
      this.beginPreview();
      return { status: 'ready', replacedRun: false };
    }
    if (inProgress && !force) {
      this.previewActive = false;
      return { status: isCurrent ? 'active_run' : 'blocked', replacedRun: false };
    }
    const replacedRun = this.levelTouched;
    this.startMission(mission.id, false, true);
    this.beginPreview();
    return { status: 'ready', replacedRun };
  }

  private beginPreview(): void {
    if (!this.previewActive) {
      this.previewAngle = 0.42;
    }
    this.previewActive = true;
    this.previewStatic = prefersReducedMotion();
    if (this.previewStatic) this.previewAngle = 0.62;
    this.computePreviewBounds();
  }

  /** Bounds of the structure (solid, non-bedrock voxels) in world space. */
  private computePreviewBounds(): void {
    const grid = this.currentGrid;
    if (!grid) return;
    let x0 = Infinity;
    let y0 = Infinity;
    let z0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    let z1 = -Infinity;
    const mats = grid.materials;
    const w = grid.width;
    const h = grid.height;
    const d = grid.depth;
    for (let y = 0; y < h; y++) {
      for (let z = 0; z < d; z++) {
        for (let x = 0; x < w; x++) {
          const m = mats[grid.index(x, y, z)];
          if (m === VoxelMaterial.Air || m === VoxelMaterial.Bedrock) continue;
          if (x < x0) x0 = x;
          if (x > x1) x1 = x;
          if (y < y0) y0 = y;
          if (y > y1) y1 = y;
          if (z < z0) z0 = z;
          if (z > z1) z1 = z;
        }
      }
    }
    if (!Number.isFinite(x0)) {
      this.previewCenter.set(0, 2, 0);
      this.previewSize.set(6, 4, 6);
      return;
    }
    const a = grid.voxelToWorld(x0, y0, z0);
    const b = grid.voxelToWorld(x1, y1, z1);
    this.previewCenter.set((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2);
    this.previewSize.set(b[0] - a[0] + 0.3, b[1] - a[1] + 0.3, b[2] - a[2] + 0.3);
  }

  private endPreviewCamera(): void {
    if (this.viewOffsetApplied) {
      this.sceneSetup.camera.clearViewOffset();
      this.viewOffsetApplied = false;
    }
    if (this.playerFov !== null) {
      this.sceneSetup.camera.fov = this.playerFov;
      this.sceneSetup.camera.updateProjectionMatrix();
      this.playerFov = null;
    }
    this.drillViewmodel.root.visible = true;
  }

  /** Establishing shot: orbit (or a static 3/4 view) framed inside the overlay's preview window. */
  private updatePreviewCamera(dt: number): void {
    const camera = this.sceneSetup.camera;
    const canvas = this.sceneSetup.renderer.domElement;
    const cw = canvas.clientWidth || window.innerWidth;
    const ch = canvas.clientHeight || window.innerHeight;
    const rect = this.overlay.getPreviewRect();
    const canvasRect = canvas.getBoundingClientRect();
    let px = 0;
    let py = 0;
    let pw = cw;
    let ph = ch;
    if (rect && rect.width > 40 && rect.height > 40) {
      px = rect.left - canvasRect.left;
      py = rect.top - canvasRect.top;
      pw = rect.width;
      ph = rect.height;
    }

    if (this.playerFov === null) {
      // Longer lens for the establishing shot: less wide-angle distortion than the FPS view.
      this.playerFov = camera.fov;
      camera.fov = 50;
      camera.updateProjectionMatrix();
    }
    if (!this.previewStatic) this.previewAngle += dt * 0.11;
    const size = this.previewSize;
    // Bounding sphere (the bbox corners are rarely all in view at once, so trim it a little).
    const radius = 0.46 * Math.sqrt(size.x * size.x + size.y * size.y + size.z * size.z);
    const tanV = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
    const tanFit = Math.max(0.05, Math.min((tanV * ph) / ch, (tanV * pw) / ch));
    const dist = Math.max(4, (radius / Math.sin(Math.atan(tanFit))) * 1.04);
    const elev = THREE.MathUtils.degToRad(16);
    let horiz = dist * Math.cos(elev);
    let up = dist * Math.sin(elev);
    if (horiz > 35) {
      // Stay inside the quarry walls: trade distance for height.
      horiz = 35;
      up = Math.sqrt(Math.max(0, dist * dist - horiz * horiz));
    }
    const c = this.previewCenter;
    const target = new THREE.Vector3(c.x, Math.max(0.8, c.y - size.y * 0.04), c.z);
    camera.position.set(
      c.x + Math.sin(this.previewAngle) * horiz,
      Math.max(1.2, target.y + up),
      c.z + Math.cos(this.previewAngle) * horiz
    );
    camera.lookAt(target);

    const offX = cw / 2 - (px + pw / 2);
    const offY = ch / 2 - (py + ph / 2);
    camera.setViewOffset(cw, ch, offX, offY, cw, ch);
    this.viewOffsetApplied = true;
    this.drillViewmodel.root.visible = false;
  }

  /** Reloads the current seed with the same level options (Retry / [R]). */
  reloadCurrentLevel(enterPlay: boolean): void {
    if (!this.currentLevel) return;
    this.loadSeed(this.currentLevel.config.seedCode, enterPlay, this.lastLevelOptions);
  }

  /** Options the current level was loaded with (undefined = free play). */
  getCurrentLevelOptions(): LevelLoadOptions | undefined {
    return this.lastLevelOptions;
  }

  /** Level options for a campaign mission (pinned blueprint, issued loadout, mission id). */
  static missionLevelOptions(mission: MissionDef): LevelLoadOptions {
    return {
      build: { variant: mission.blueprint.variant, armor: mission.blueprint.armor },
      loadout: { c4Charges: mission.loadout.c4Charges },
      missionId: mission.id,
    };
  }

  /**
   * Starts a campaign mission by id. Lock state is the UI's job (the overlay only offers
   * unlocked missions); this loads whatever it is given. Returns false for an unknown id.
   */
  startMission(missionId: string, enterPlay: boolean, preview = false): boolean {
    const mission = getMission(missionId);
    if (!mission) return false;
    const seedCode = formatSeedCode(mission.blueprint.archetype, mission.blueprint.seedNum);
    this.loadSeed(seedCode, enterPlay, GameEngine.missionLevelOptions(mission), { preview });
    if (!preview) setLastMissionId(mission.id);
    return true;
  }

  /** Mission id of the current level (null = free play). */
  getCurrentMissionId(): string | null {
    return getMission(this.currentLevel?.config.missionId)?.id ?? null;
  }

  /**
   * [N] / touch "next": in a mission, go to the next mission once this one is cleared (and the
   * next one is unlocked); in free play, a random seed of the same archetype.
   */
  private advance(enterPlay: boolean): void {
    const missionId = this.getCurrentMissionId();
    if (!missionId) {
      this.loadSeed(generateRandomSeedCode(this.currentLevel?.config.archetype), enterPlay);
      return;
    }
    const progress = getCampaignProgress();
    const next = getNextMissionInOrder(missionId);
    if (isMissionCleared(progress, missionId) && next && isMissionUnlocked(progress, next.id)) {
      this.startMission(next.id, enterPlay);
    } else {
      this.hud.showToast(
        isMissionCleared(progress, missionId)
          ? 'NEXT MISSION LOCKED — OPEN MISSION SELECT'
          : 'CLEAR THIS MISSION FIRST — [R] RETRY',
        'amber'
      );
    }
  }

  /**
   * Resolved objectives of a mission's level (cached). With `allowGenerate` false only cached /
   * already-loaded goals are returned (no level generation on the UI thread).
   */
  private getMissionGoals(missionId: string, allowGenerate = true): GoalDef[] | null {
    const cached = this.missionGoalCache.get(missionId);
    if (cached) return cached;
    const mission = getMission(missionId);
    if (!mission) return null;
    try {
      let goals: GoalDef[];
      if (this.currentLevel && this.currentLevel.config.missionId === mission.id) {
        goals = this.currentLevel.config.goals;
      } else {
        if (!allowGenerate) return null;
        const level = generateLevel(
          { archetype: mission.blueprint.archetype, seedNum: mission.blueprint.seedNum },
          this.modules,
          { variant: mission.blueprint.variant, armor: mission.blueprint.armor }
        );
        goals = resolveMissionGoals(mission, level.metrics, level.config.regions);
      }
      this.missionGoalCache.set(missionId, goals);
      return goals;
    } catch (err) {
      console.warn('Mission briefing goals unavailable:', err);
      return null;
    }
  }

  private triggerStructuralScan(): void {
    const upgrades = getActiveUpgrades();
    if (!upgrades.structuralScanner || !this.currentGrid) return;
    if (this.scanCooldownRemaining > 0) return;

    // Clear previous scan highlights if any
    if (this.scannedIndices.length > 0) {
      this.currentGrid.highlightStressVoxels(this.scannedIndices, false);
    }

    // Full structure height. Weak substrate gets the amber surface tint; Armored Steel is shown
    // as a cyan x-ray point cloud drawn through walls, so spines hidden inside columns show up.
    const grid = this.currentGrid;
    const found: number[] = [];
    const steelCoords: number[] = [];
    let steelFound = 0;
    for (let y = 1; y < grid.height; y++) {
      for (let z = 0; z < grid.depth; z++) {
        for (let x = 0; x < grid.width; x++) {
          const idx = grid.index(x, y, z);
          const mat = grid.materials[idx] as VoxelMaterial;
          if (mat === VoxelMaterial.Sandstone || mat === VoxelMaterial.Keystone) {
            found.push(idx);
          } else if (mat === VoxelMaterial.ArmoredSteel) {
            const w = grid.voxelToWorld(x, y, z);
            steelCoords.push(w[0], w[1], w[2]);
            steelFound++;
          }
        }
      }
    }

    if (found.length > 0 || steelFound > 0) {
      if (found.length > 0) grid.highlightStressVoxels(found, true);
      if (steelFound > 0) this.steelXRay.show(steelCoords, 3.5);
      this.scannedIndices = found;
      this.scanActiveRemaining = 3.5;
      this.scanCooldownRemaining = 6.5;
      this.audio.playUiClick();
      this.hud.showToast(
        steelFound > 0
          ? 'LOAD SCANNER: WEAK SUBSTRATE & ARMORED STEEL HIGHLIGHTED'
          : 'LOAD SCANNER: WEAK SUBSTRATE HIGHLIGHTED',
        'amber'
      );
    }
  }

  private plantC4(): void {
    const result = this.c4System.plant();
    const state = this.c4System.getState();
    switch (result) {
      case 'planted':
        this.hud.showToast(
          state.mode === 'fixed'
            ? `C4 ARMED (${state.plantedCount}) · ${state.availableCharges} LEFT — [X] DETONATE`
            : `C4 ARMED (${state.plantedCount}) — PRESS [X] TO DETONATE`,
          'amber'
        );
        break;
      case 'disabled':
        this.hud.showToast(
          this.currentLevel?.config.loadout?.c4Charges === 0
            ? 'NO C4 ISSUED FOR THIS MISSION'
            : 'C4 PACK: CLEAR ACT II FINALE (GORGE VIADUCT)',
          'amber'
        );
        break;
      case 'sequence_running':
        this.hud.showToast('DETONATION IN PROGRESS', 'red');
        break;
      case 'empty':
        if (state.plantedCount > 0) {
          this.hud.showToast('NO CHARGES LEFT — PRESS [X] TO DETONATE', 'amber');
        } else if (state.mode === 'fixed') {
          this.hud.showToast('NO CHARGES LEFT — [R] RESTART', 'red');
        } else {
          this.hud.showToast('C4 RECHARGING...', 'amber');
        }
        break;
      case 'no_target':
        this.hud.showToast('AIM CLOSER AT DESTRUCTIBLE STRUCTURE', 'amber');
        break;
    }
  }

  private detonateC4(): void {
    const state = this.c4System.getState();
    if (state.sequenceActive || state.plantedCount === 0) return;
    const armed = this.c4System.detonateAll();
    if (armed > 0) {
      this.hud.showToast(armed > 1 ? `DETONATING ${armed} CHARGES…` : 'DETONATING…', 'red');
    }
  }

  private onC4Detonated(
    pos: [number, number, number],
    breachRadius: number,
    shockRadius: number,
    brokenCount: number,
    sequenceIndex: number,
    sequenceLength: number
  ): void {
    this.session?.onChargeDetonated();
    this.burstFlash = 1.0;
    this.particles.spawnCollapseDust(pos, 20);
    this.sparks.spawnSparks(pos, [0, 1, 0], 26, 0xff8c2b);

    // Shake + loudness scale with distance from the player's eye.
    const eye = this.fpsController.getEyePosition();
    const dx = eye.x - pos[0];
    const dy = eye.y - pos[1];
    const dz = eye.z - pos[2];
    const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
    const proximity = Math.max(0.12, Math.min(1, 1 - (dist - shockRadius) / 22));
    this.cameraShake.addTrauma(0.3 + 0.62 * proximity);
    if (dist <= shockRadius * 1.6) {
      this.cameraShake.triggerHitstop(0.05);
    }
    this.audio.playC4Detonate(0.35 + 0.65 * proximity);

    // Blast push when standing inside the shock shell (no damage model).
    if (dist < shockRadius && getSettings().rubbleKnockback) {
      const p = this.fpsController.getPosition();
      let hx = p.x - pos[0];
      let hz = p.z - pos[2];
      const hLen = Math.sqrt(hx * hx + hz * hz);
      if (hLen > 1e-3) {
        hx /= hLen;
        hz /= hLen;
      } else {
        hx = 0;
        hz = 0;
      }
      const strength = 3 + 5 * (1 - dist / shockRadius);
      this.fpsController.applyKnockback([hx * strength, 2.2 + strength * 0.35, hz * strength]);
    }

    // Applied after this frame's detachment pass so freshly cut debris is pushed too.
    this.pendingBlastImpulse = { pos: [pos[0], pos[1], pos[2]], radius: Math.max(breachRadius, shockRadius) * 1.6 };

    if (sequenceLength > 1) {
      this.hud.showToast(`CHARGE ${sequenceIndex}/${sequenceLength} · ${brokenCount} VOXELS BREACHED`, 'green');
    } else {
      this.hud.showToast(`C4 DETONATED · ${brokenCount} VOXELS BREACHED`, 'green');
    }
  }

  resumePlay(): void {
    this.audio.unlock();
    this.levelTouched = true;
    this.previewActive = false;
    this.endPreviewCamera();
    if (this.session?.cleared) {
      this.session.sandboxContinue = true;
    }
    this.resumingUntil = performance.now() + 900;
    this.overlay.hide();
    this.hud.setVisible(true);
    if (this.touchControls.isEnabled()) {
      this.touchControls.setVisible(true);
      if (pwaController.isFullscreenSupported() && !pwaController.isStandalone()) {
        void pwaController.enterFullscreen(true);
      } else {
        this.touchControls.tryLockLandscape();
      }
    } else {
      this.fpsController.requestPointerLock();
      // If browser cooldown rejected pointer lock, let user click canvas to lock without bouncing back to Pause
      window.setTimeout(() => {
        if (!this.disposed && this.overlay.getMode() === 'hidden' && !this.fpsController.isLocked) {
          this.hud.showToast('CLICK SCREEN TO RESUME AIMING', 'amber');
        }
      }, 220);
    }
  }

  private loop = (timestamp: number): void => {
    if (this.disposed) return;
    this.rafId = requestAnimationFrame(this.loop);

    const rawDt = Math.min(0.05, Math.max(0.001, (timestamp - this.lastTimestamp) / 1000));
    this.lastTimestamp = timestamp;

    const shake = this.cameraShake.update(rawDt);
    const dt = shake.hitstopActive ? rawDt * 0.08 : rawDt;

    const isTouch = this.touchControls.isEnabled();
    const isPlaying =
      this.overlay.getMode() === 'hidden' && !this.touchControls.isPortraitBlocked();
    const controlsActive = isPlaying && (isTouch || this.fpsController.isLocked);

    if (isTouch) {
      const tState = this.touchControls.getState();
      this.fpsController.setVirtualMove(tState.moveX, tState.moveZ, tState.sprint);
    }

    // 1. Update player controller
    this.fpsController.update(dt, this.currentGrid, controlsActive, {
      offsetX: shake.offsetX,
      offsetY: shake.offsetY,
      roll: shake.roll,
    });

    // Optional rubble knockback
    if (controlsActive && getSettings().rubbleKnockback) {
      const p = this.fpsController.getPosition();
      const kb = this.detachment.getKnockbackAt([p.x, p.y, p.z], 0.75);
      if (kb[0] !== 0 || kb[1] !== 0 || kb[2] !== 0) {
        this.fpsController.applyKnockback(kb);
      }
    }

    // 2. Drill actions (only when playing & locked/touch active)
    let isDrilling = false;
    let isHitting = false;
    let hitMaterial = VoxelMaterial.Air;

    if (this.currentGrid) {
      const eye = this.fpsController.getEyePosition();
      const dir = this.fpsController.getLookDirection();
      const eyePos: [number, number, number] = [eye.x, eye.y, eye.z];
      const lookDir: [number, number, number] = [dir.x, dir.y, dir.z];
      const touchState = isTouch ? this.touchControls.getState() : null;
      const touchDrilling = Boolean(touchState?.drilling);
      const touchAutoDrill = Boolean(touchState?.autoDrill);
      const activeUpgrades = getActiveUpgrades();
      const drillState = this.drillActions.update(
        dt,
        this.currentGrid,
        eyePos,
        lookDir,
        {
          primaryHeld: controlsActive && (this.lmbDown || touchDrilling),
          burstPressed: controlsActive && (this.rmbPressed || this.burstKeyPressed),
          autoDrill: controlsActive && touchAutoDrill,
        },
        activeUpgrades
      );
      this.rmbPressed = false;
      this.burstKeyPressed = false;

      // Update Structural Scanner pulse & cooldown
      if (this.scanCooldownRemaining > 0) {
        this.scanCooldownRemaining = Math.max(0, this.scanCooldownRemaining - dt);
      }
      if (this.scanActiveRemaining > 0) {
        this.scanActiveRemaining = Math.max(0, this.scanActiveRemaining - dt);
        if (this.scanActiveRemaining === 0 && this.scannedIndices.length > 0) {
          this.currentGrid.highlightStressVoxels(this.scannedIndices, false);
          this.scannedIndices = [];
        }
      }

      if (isTouch) {
        this.touchControls.setBurstReady(drillState.burstReady);
        this.touchControls.setScannerState(
          activeUpgrades.structuralScanner,
          this.scanCooldownRemaining <= 0
        );
      }

      // Charges fire one per frame at most; voxel:broken (byPlayer) sets voxelsBrokenThisFrame,
      // so each blast gets its own detachment pass + mesh rebuild below.
      this.c4System.update(dt, isPlaying);
      const c4State = this.c4System.getState();
      this.hud.setC4State(c4State);
      if (isTouch) {
        this.touchControls.setC4State(c4State);
      }

      // Overdrive Hammer extra sparks when ramped up
      if (drillState.isHitting && drillState.targetHit && drillState.overdriveRatio > 0.35 && Math.random() < drillState.overdriveRatio * 0.6) {
        this.sparks.spawnSparks(drillState.targetHit.worldPos, [0, 1, 0], 4, 0xffc857);
      }

      isDrilling = drillState.isDrilling;
      isHitting = drillState.isHitting;
      hitMaterial = drillState.hitMaterial;

      this.cameraShake.setContinuousShake(isHitting ? 0.14 : isDrilling ? 0.04 : 0);
      this.audio.setDrillState(isDrilling, isHitting, hitMaterial);

      const targetMat = drillState.targetHit ? drillState.targetHit.material : VoxelMaterial.Air;
      this.hud.setAimedMaterial(targetMat);
      this.hud.updateTarget(
        targetMat,
        isHitting,
        drillState.burstCooldownRatio,
        drillState.burstReady
      );

      // Run connectivity & stress check once per frame when player broke voxels
      if (this.voxelsBrokenThisFrame) {
        this.voxelsBrokenThisFrame = false;
        const n = Math.max(1, this.brokenSum[3]);
        this.detachment.onVoxelsChanged(this.currentGrid, [
          this.brokenSum[0] / n,
          this.brokenSum[1] / n,
          this.brokenSum[2] / n,
        ]);
      }
      this.brokenSum.fill(0);
      if (this.pendingBlastImpulse) {
        this.detachment.applyRadialImpulse(
          this.pendingBlastImpulse.pos,
          this.pendingBlastImpulse.radius,
          3.2
        );
        this.pendingBlastImpulse = null;
      }

      // 3. Step structural detachment & Rapier3D physics
      if (isPlaying) {
        this.playClock += dt;
        const physResult = this.detachment.update(dt, this.currentGrid);
        if (physResult.newlyCollapsedVoxels > 0 || physResult.newlyDroppedCores > 0) {
          this.session?.onCollapseProgress(
            physResult.newlyCollapsedVoxels,
            physResult.newlyDroppedCores
          );
        }
        this.reconcileAccum += rawDt;
        if (this.reconcileAccum >= 0.5 && this.session && !this.session.cleared) {
          this.reconcileAccum = 0;
          const uncounted = this.detachment.getUncountedActiveTotals();
          this.session.reconcileWithGrid(this.currentGrid, uncounted.voxels, uncounted.cores);
        }
        this.session?.tick(dt, true);
      }

      // 4. Rebuild dirty voxel chunks
      if (this.currentGrid.dirtyChunks.size > 0) {
        this.meshManager.rebuildDirtyChunks(this.currentGrid);
      }
    }

    // 5. Update drill viewmodel & FX
    this.burstFlash = Math.max(0, this.burstFlash - dt * 4.5);
    this.drillViewmodel.setState({
      drilling: isDrilling,
      hitting: isHitting,
      hitMaterial,
      burstFlash: this.burstFlash,
      moveSpeed: this.fpsController.moveSpeedRatio,
      lookDeltaX: this.fpsController.lookDeltaX,
      lookDeltaY: this.fpsController.lookDeltaY,
    });
    this.drillViewmodel.update(dt);

    this.particles.update(dt);
    this.sparks.update(dt);
    this.steelXRay.update(dt);

    // 6. Throttled HUD progress refresh (~12 Hz)
    this.hudUpdateAccum += rawDt;
    if (this.hudUpdateAccum >= 0.08 && this.session) {
      this.hudUpdateAccum = 0;
      this.hud.updateProgress(this.session.getHudProgress());
      if (this.regionMarkers.hasMarkers()) {
        const session = this.session;
        this.regionMarkers.update((id) => session.getPreservedPercent(id));
      }
    }

    // 7. Start-screen preview camera (overrides the player view while the campaign screen is up)
    if (this.overlay.getMode() === 'start') {
      // The campaign screen leaves the 3D view uncovered: keep the in-play HUD out of it.
      this.hud.setVisible(false);
    }
    if (this.previewActive && this.overlay.getMode() === 'start') {
      this.updatePreviewCamera(rawDt);
    } else if (this.viewOffsetApplied || this.playerFov !== null || !this.drillViewmodel.root.visible) {
      this.endPreviewCamera();
    }

    // 8. Render
    this.sceneSetup.renderer.render(this.sceneSetup.scene, this.sceneSetup.camera);
  };

  private exposeDebugApi(): void {
    window.__UNDERMINE__ = {
      getState: () => ({
        ready: this.ready,
        seedCode: this.currentLevel?.config.seedCode ?? '',
        archetype: this.currentLevel?.config.archetype ?? 'ARCH',
        overlayMode: this.overlay.getMode(),
        isLocked: this.fpsController.isLocked,
        drillLoaded: this.drillViewmodel.isLoaded,
        solidVoxels: this.currentGrid?.countSolid() ?? 0,
        drilledCount: this.session?.drilledCount ?? 0,
        collapsedRatio: this.session?.collapsedRatio ?? 0,
        missionId: this.getCurrentMissionId(),
        previewing: this.previewActive && this.overlay.getMode() === 'start',
        levelTouched: this.levelTouched,
        activeDebris: this.detachment.getActiveBodies().length,
        activeTelegraphs: this.detachment.getActiveTelegraphs().length,
        stars: this.session?.starsEarned ?? 0,
        cleared: this.session?.cleared ?? false,
        blastedCount: this.session?.blastedCount ?? 0,
        chargesUsed: this.session?.chargesUsed ?? 0,
        burstsUsed: this.session?.burstsUsed ?? 0,
        c4: this.c4System.getState(),
      }),
      startPlay: () => {
        this.overlay.hide();
        this.hud.setVisible(true);
      },
      loadSeed: (seedCode: string, levelOptions?: LevelLoadOptions) => {
        this.loadSeed(seedCode, false, levelOptions);
        this.overlay.hide();
        this.hud.setVisible(true);
      },
      startMission: (missionId: string) => {
        const ok = this.startMission(missionId.toLowerCase(), false);
        if (ok) {
          this.overlay.hide();
          this.hud.setVisible(true);
        }
        return ok;
      },
      setC4Loadout: (charges: number | null) => {
        if (!this.currentLevel) return;
        const loadout: LevelLoadout = { c4Charges: charges };
        this.currentLevel.config.loadout = loadout;
        this.lastLevelOptions = { ...(this.lastLevelOptions ?? {}), loadout: { ...loadout } };
        this.c4System.setLoadout(loadout);
        // Start the new loadout fresh (planted charges removed, pack refilled, spent reset).
        this.c4System.clearCharges();
      },
      triggerTestDrill: (steps = 6) => {
        if (!this.currentGrid || !this.currentLevel) return { broken: 0, detached: 0 };
        const [lx, ly, lz] = this.currentLevel.loadZones[0] ?? [
          Math.floor(this.currentGrid.width / 2),
          3,
          Math.floor(this.currentGrid.depth / 2),
        ];
        const worldPos = this.currentGrid.voxelToWorld(lx, ly, lz);
        let broken = 0;
        for (let i = 0; i < steps; i++) {
          const hits = this.currentGrid.carveSphere(worldPos[0], worldPos[1], worldPos[2], 0.42, 120);
          for (const h of hits) {
            if (h.broken) {
              broken++;
              gameEvents.emit('voxel:broken', {
                x: h.x,
                y: h.y,
                z: h.z,
                material: h.material,
                worldPos: h.worldPos,
                byPlayer: true,
                cause: 'drill',
              });
            }
          }
        }
        const detached = this.detachment.onVoxelsChanged(this.currentGrid).length;
        this.meshManager.rebuildDirtyChunks(this.currentGrid);
        return { broken, detached };
      },
      triggerTestBurst: () => {
        if (!this.currentGrid || !this.currentLevel) return { broken: 0 };
        const [lx, ly, lz] = this.currentLevel.loadZones[0] ?? [
          Math.floor(this.currentGrid.width / 2),
          4,
          Math.floor(this.currentGrid.depth / 2),
        ];
        const worldPos = this.currentGrid.voxelToWorld(lx, ly, lz);
        const hits = this.currentGrid.carveSphere(worldPos[0], worldPos[1], worldPos[2], 0.65, 260);
        let broken = 0;
        for (const h of hits) {
          if (h.broken) {
            broken++;
            gameEvents.emit('voxel:broken', {
              x: h.x,
              y: h.y,
              z: h.z,
              material: h.material,
              worldPos: h.worldPos,
              byPlayer: true,
              cause: 'burst',
            });
          }
        }
        gameEvents.emit('drill:burst', { worldPos, direction: [0, 0, -1], brokenCount: broken });
        this.detachment.onVoxelsChanged(this.currentGrid);
        this.meshManager.rebuildDirtyChunks(this.currentGrid);
        return { broken };
      },
      triggerUndercutCollapse: () => {
        if (!this.currentGrid) return { detachedClusters: 0, activeDebris: 0 };
        // Slice a horizontal undercut band at y = 2..3 across the structure to trigger immediate detachment
        for (let y = 2; y <= 3; y++) {
          for (let z = 0; z < this.currentGrid.depth; z++) {
            for (let x = 0; x < this.currentGrid.width; x++) {
              const mat = this.currentGrid.get(x, y, z);
              if (mat !== VoxelMaterial.Air && mat !== VoxelMaterial.Bedrock) {
                this.currentGrid.set(x, y, z, VoxelMaterial.Air);
              }
            }
          }
        }
        const detached = this.detachment.onVoxelsChanged(this.currentGrid);
        this.meshManager.rebuildDirtyChunks(this.currentGrid);
        return {
          detachedClusters: detached.length,
          activeDebris: this.detachment.getActiveBodies().length,
        };
      },
      getLevelInfo: () => {
        const level = this.currentLevel;
        if (!level) return null;
        const g = level.grid;
        return {
          missionId: this.getCurrentMissionId(),
          seedCode: level.config.seedCode,
          size: [g.width, g.height, g.depth],
          voxelSize: VOXEL_SIZE,
          loadZones: level.loadZones.map((z) => [z[0], z[1], z[2]] as [number, number, number]),
          regions: (level.config.regions ?? []).map((r) => ({
            id: r.id,
            kind: r.kind,
            label: r.label,
            min: [r.min[0], r.min[1], r.min[2]] as [number, number, number],
            max: [r.max[0], r.max[1], r.max[2]] as [number, number, number],
          })),
          goals: level.config.goals.map((goal) => ({ ...goal })),
          structuralVoxels: level.metrics.structuralVoxels,
          coreVoxels: level.metrics.coreVoxels,
          c4Charges: level.config.loadout?.c4Charges ?? null,
        };
      },
      getVoxel: (x, y, z) => this.currentGrid?.get(x, y, z) ?? 0,
      drillShape: (shape, maxVoxels = Infinity) => this.qaDrillShape(shape, maxVoxels),
      plantC4At: (x, y, z) => this.qaPlantC4At(x, y, z),
      detonateC4: () => {
        const state = this.c4System.getState();
        if (state.sequenceActive || state.plantedCount === 0) return 0;
        return this.c4System.detonateAll();
      },
      getGoals: () => {
        const session = this.session;
        if (!session) return null;
        const preserved: Record<string, number> = {};
        for (const goal of session.config.goals) {
          if (goal.type === 'preserve' && goal.regionId) preserved[goal.regionId] = session.getPreservedPercent(goal.regionId);
        }
        return {
          elapsedSeconds: session.elapsedSeconds,
          cleared: session.cleared,
          stars: session.starsEarned,
          collapsedPct: session.collapsedRatio * 100,
          coresDropped: session.coresDropped,
          coreVoxels: session.totalCoreVoxels,
          drilledCount: session.drilledCount,
          blastedCount: session.blastedCount,
          chargesUsed: session.chargesUsed,
          burstsUsed: session.burstsUsed,
          largestDrop: session.largestDrop,
          maxChainCount: session.maxChainCount,
          preserved,
          goals: session.getGoalProgress().map((gp) => ({
            id: gp.goal.id,
            type: gp.goal.type,
            star: gp.goal.star,
            target: gp.goal.target,
            current: gp.current,
            completed: gp.completed,
          })),
        };
      },
      getDetachLog: () => this.qaDetachLog.map((e) => ({ ...e })),
      getPhysicsInfo: () => {
        const bodies = this.detachment.getActiveBodies();
        let nanBodies = 0;
        let moving = 0;
        let movingMaxY = -1;
        for (const b of bodies) {
          if (b.disposed) continue;
          const p = b.getWorldPosition();
          const v = b.getLinearVelocity();
          if (![...p, ...v].every(Number.isFinite)) {
            nanBodies++;
            continue;
          }
          if (v[0] * v[0] + v[1] * v[1] + v[2] * v[2] > 0.0625) {
            moving++;
            movingMaxY = Math.max(movingMaxY, p[1]);
          }
        }
        const top = bodies
          .filter((b) => !b.disposed)
          .slice()
          .sort((a, b) => b.voxelCount - a.voxelCount)
          .slice(0, 4)
          .map((b) => {
            const r = b.body.rotation();
            return {
              voxels: b.voxelCount,
              pos: b.getWorldPosition().map((v) => +v.toFixed(2)) as [number, number, number],
              initialY: +b.initialY.toFixed(2),
              /** Tilt of the body's up axis from vertical (degrees). */
              tiltDeg: +((Math.acos(Math.max(-1, Math.min(1, 1 - 2 * (r.x * r.x + r.z * r.z)))) * 180) / Math.PI).toFixed(1),
            };
          });
        return {
          top,
          playClock: this.playClock,
          bodies: bodies.length,
          telegraphs: this.detachment.getActiveTelegraphs().length,
          uncountedVoxels: this.detachment.getUncountedActiveTotals().voxels,
          nanBodies,
          movingMaxY,
          moving,
        };
      },
    };
  }

  /** QA drill (see `UndermineDebugApi.drillShape`). */
  private qaDrillShape(shape: QaDrillShape, maxVoxels: number): { broken: number; remaining: number } {
    const grid = this.currentGrid;
    if (!grid) return { broken: 0, remaining: 0 };
    const [cx, cy, cz] = shape.center;
    const ext: [number, number, number] = shape.box ?? [shape.radius ?? 0, shape.radius ?? 0, shape.radius ?? 0];
    const r2 = (shape.radius ?? 0) * (shape.radius ?? 0);
    const preserve = shape.spare ? (this.currentLevel?.config.regions ?? []).filter((r) => r.kind === 'preserve') : [];
    const from = shape.from ?? shape.center;
    const cand: Array<{ x: number; y: number; z: number; d: number }> = [];
    const y0 = Math.max(shape.minY ?? 2, Math.floor(cy - ext[1]));
    for (let y = y0; y <= Math.min(grid.height - 1, Math.ceil(cy + ext[1])); y++) {
      for (let z = Math.max(0, Math.floor(cz - ext[2])); z <= Math.min(grid.depth - 1, Math.ceil(cz + ext[2])); z++) {
        for (let x = Math.max(0, Math.floor(cx - ext[0])); x <= Math.min(grid.width - 1, Math.ceil(cx + ext[0])); x++) {
          if (!shape.box) {
            const dx = x - cx;
            const dy = y - cy;
            const dz = z - cz;
            if (dx * dx + dy * dy + dz * dz > r2) continue;
          }
          const m = grid.get(x, y, z);
          if (m === VoxelMaterial.Air || m === VoxelMaterial.Bedrock || m === VoxelMaterial.ArmoredSteel) continue;
          if (
            preserve.some(
              (r) => x >= r.min[0] && x <= r.max[0] && y >= r.min[1] && y <= r.max[1] && z >= r.min[2] && z <= r.max[2]
            )
          ) {
            continue;
          }
          const fx = x - from[0];
          const fy = y - from[1];
          const fz = z - from[2];
          cand.push({ x, y, z, d: fx * fx + fy * fy + fz * fz });
        }
      }
    }
    cand.sort((a, b) => a.d - b.d);
    const n = Math.min(cand.length, maxVoxels);
    let broken = 0;
    for (let i = 0; i < n; i++) {
      const { x, y, z } = cand[i];
      const res = grid.damage(x, y, z, 255);
      if (!res.broken) continue;
      broken++;
      gameEvents.emit('voxel:broken', {
        x,
        y,
        z,
        material: res.material,
        worldPos: grid.voxelToWorld(x, y, z),
        byPlayer: true,
        cause: 'drill',
      });
    }
    return { broken, remaining: cand.length - n };
  }

  /** QA C4 placement (see `UndermineDebugApi.plantC4At`). */
  private qaPlantC4At(tx: number, ty: number, tz: number): QaPlantResult {
    const grid = this.currentGrid;
    if (!grid) return { result: 'no_target' };
    const target = grid.voxelToWorld(tx, ty, tz);
    let best: { origin: [number, number, number]; anchor: [number, number, number]; d: number } | null = null;
    // A player stands in open air beside the target (8 horizontal approaches, plus from above /
    // below for decks) and aims straight at it. Pick the approach whose hit is nearest the target.
    const dirs: Array<[number, number, number]> = [];
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * Math.PI * 2;
      dirs.push([Math.cos(a), 0, Math.sin(a)]);
    }
    dirs.push([0, 1, 0], [0, -1, 0]);
    const reachVox = Math.floor(C4_MAX_PLANT_DISTANCE_M / VOXEL_SIZE) - 2;
    for (const [dx, dy, dz] of dirs) {
      // March outward until 4 consecutive air voxels (standing room), then step back 6 voxels.
      let airRun = 0;
      let out = -1;
      for (let t = 1; t < reachVox; t++) {
        const x = Math.round(tx + dx * t);
        const y = Math.round(ty + dy * t);
        const z = Math.round(tz + dz * t);
        if (y < 0) break;
        const inside = x >= 0 && z >= 0 && x < grid.width && z < grid.depth && y < grid.height;
        const air = !inside || grid.get(x, y, z) === VoxelMaterial.Air;
        airRun = air ? airRun + 1 : 0;
        if (airRun >= 4) {
          out = Math.min(reachVox - 1, t + 6);
          break;
        }
      }
      if (out < 0) continue;
      const origin = grid.voxelToWorld(tx + dx * out, ty + dy * out, tz + dz * out);
      const hit = raycastVoxels(grid, origin, [-dx, -dy, -dz], C4_MAX_PLANT_DISTANCE_M);
      if (!hit || hit.material === VoxelMaterial.Bedrock) continue;
      const d = Math.hypot(hit.x - tx, hit.y - ty, hit.z - tz);
      if (!best || d < best.d) best = { origin, anchor: [hit.x, hit.y, hit.z], d };
    }
    if (!best) return { result: 'no_target' };
    const result = this.c4System.plantFromRay(best.origin, [
      target[0] - best.origin[0],
      target[1] - best.origin[1],
      target[2] - best.origin[2],
    ]);
    return { result, anchor: best.anchor, distance: best.d };
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.rafId);
    for (const unsub of this.unsubscribers) unsub();
    this.unsubscribers.length = 0;

    this.detachment.dispose();
    this.c4System.dispose();
    this.physicsWorld.dispose();
    this.meshManager.dispose();
    this.fpsController.dispose();
    this.drillViewmodel.dispose();
    this.particles.dispose();
    this.sparks.dispose();
    this.steelXRay.dispose();
    this.regionMarkers.dispose();
    this.audio.dispose();
    this.hud.dispose();
    this.overlay.dispose();
    this.touchControls.dispose();
    this.sceneSetup.dispose();
  }
}
