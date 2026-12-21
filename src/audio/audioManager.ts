import {
  gameEvents,
  getSettings,
  MATERIALS,
  updateSettings,
  VoxelMaterial,
  type AudioSpriteManifest,
} from '../core';

export interface SpritePlayOptions {
  volume?: number;
  pitch?: number;
  pitchJitter?: number;
}

type LoopKey = 'quarry_wind' | 'music_groove' | 'drill_idle' | 'drill_load';

function pickAudioExtension(): '.ogg' | '.mp3' {
  try {
    if (typeof document !== 'undefined') {
      const a = document.createElement('audio');
      const canOgg = a.canPlayType('audio/ogg; codecs="vorbis"');
      if (canOgg === 'probably' || canOgg === 'maybe') {
        return '.ogg';
      }
      return '.mp3';
    }
  } catch {
    // Fallback below
  }
  return '.ogg';
}

const AUDIO_EXT = pickAudioExtension();

const LOOP_FILES: Record<LoopKey, string> = {
  quarry_wind: `./audio/quarry_wind${AUDIO_EXT}`,
  music_groove: `./audio/music_groove${AUDIO_EXT}`,
  drill_idle: `./audio/drill_idle${AUDIO_EXT}`,
  drill_load: `./audio/drill_load${AUDIO_EXT}`,
};

const LOOP_BASE_GAIN: Record<LoopKey, number> = {
  quarry_wind: 0.65,
  music_groove: 0.72,
  drill_idle: 0.22,
  drill_load: 0.0,
};

const SFX_MANIFEST_URL = './audio/sfx_bank.json';
const SFX_BANK_URL = `./audio/sfx_bank${AUDIO_EXT}`;
const CHIP_THROTTLE_MS = 55;

export class AudioManager {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private loopGains: Partial<Record<LoopKey, GainNode>> = {};
  private loopBuffers: Partial<Record<LoopKey, AudioBuffer>> = {};
  private loopSources: Partial<Record<LoopKey, AudioBufferSourceNode>> = {};
  private drillLoadFilter: BiquadFilterNode | null = null;

  private sfxManifest: AudioSpriteManifest | null = null;
  private sfxBuffer: AudioBuffer | null = null;
  private rawBuffers = new Map<string, ArrayBuffer>();
  private prefetchPromise: Promise<void> | null = null;

  private loadPromise: Promise<void> | null = null;
  private muted: boolean;
  private disposed = false;

  private lastChipTimeMs = 0;
  private lastDrilling = false;
  private lastHitting = false;
  private lastMaterial: VoxelMaterial = VoxelMaterial.Concrete;
  private noiseBuffer: AudioBuffer | null = null;
  private readonly unsubscribers: Array<() => void> = [];

  constructor(initialMuted?: boolean) {
    this.muted = initialMuted ?? getSettings().muted;
    // Start fetching audio bytes immediately so first user gesture decodes with minimal latency
    this.prefetchPromise = this.prefetchAll();

    this.unsubscribers.push(
      gameEvents.on('c4:planted', () => {
        this.playC4Plant();
      })
      // c4:detonated is voiced by GameEngine via playC4Detonate(intensity) (distance-scaled).
    );
  }

  private async prefetchAll(): Promise<void> {
    const urls = [
      SFX_BANK_URL,
      LOOP_FILES.quarry_wind,
      LOOP_FILES.music_groove,
      LOOP_FILES.drill_idle,
      LOOP_FILES.drill_load,
    ];
    const tasks: Promise<void>[] = [
      fetch(SFX_MANIFEST_URL)
        .then((r) => (r.ok ? r.json() : null))
        .then((json) => {
          if (json && !this.disposed) {
            this.sfxManifest = json as AudioSpriteManifest;
          }
        })
        .catch(() => {}),
      ...urls.map((url) =>
        fetch(url)
          .then((r) => (r.ok ? r.arrayBuffer() : null))
          .then((buf) => {
            if (buf && !this.disposed) {
              this.rawBuffers.set(url, buf);
            }
          })
          .catch(() => {})
      ),
    ];
    await Promise.allSettled(tasks);
  }

  /**
   * Lazily creates and resumes the Web Audio context and begins decoding
   * all audio assets. Safe to call multiple times from user gestures.
   */
  unlock(): void {
    if (this.disposed) return;

    if (!this.ctx) {
      const AudioCtx =
        globalThis.AudioContext ??
        (globalThis as unknown as { webkitAudioContext?: typeof AudioContext })
          .webkitAudioContext;
      if (!AudioCtx) {
        return;
      }
      try {
        this.ctx = new AudioCtx();
        this.buildGraph(this.ctx);
      } catch (err) {
        console.warn('[AudioManager] Failed to create AudioContext:', err);
        return;
      }
    }

    // Call resume() synchronously inside the user gesture handler
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {
        // Will retry on next user gesture
      });
    }

    if (!this.loadPromise) {
      this.loadPromise = this.loadAssets().then(() => {
        this.applyDrillState();
      });
    } else {
      // Ensure loops are started if buffers already decoded
      this.startLoop('quarry_wind');
      this.startLoop('music_groove');
      this.startLoop('drill_idle');
      this.startLoop('drill_load');
      this.applyDrillState();
    }
  }

  private buildGraph(ctx: AudioContext): void {
    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -8;
    compressor.knee.value = 12;
    compressor.ratio.value = 6;
    compressor.attack.value = 0.003;
    compressor.release.value = 0.15;
    compressor.connect(ctx.destination);
    this.compressor = compressor;

    const masterGain = ctx.createGain();
    masterGain.gain.value = this.muted ? 0 : 1;
    masterGain.connect(compressor);
    this.masterGain = masterGain;

    const windGain = ctx.createGain();
    windGain.gain.value = LOOP_BASE_GAIN.quarry_wind;
    windGain.connect(masterGain);
    this.loopGains.quarry_wind = windGain;

    const musicGain = ctx.createGain();
    musicGain.gain.value = LOOP_BASE_GAIN.music_groove;
    musicGain.connect(masterGain);
    this.loopGains.music_groove = musicGain;

    const idleGain = ctx.createGain();
    idleGain.gain.value = LOOP_BASE_GAIN.drill_idle;
    idleGain.connect(masterGain);
    this.loopGains.drill_idle = idleGain;

    const loadFilter = ctx.createBiquadFilter();
    loadFilter.type = 'lowpass';
    loadFilter.frequency.value = 1800;
    loadFilter.Q.value = 2.0;
    this.drillLoadFilter = loadFilter;

    const loadGain = ctx.createGain();
    loadGain.gain.value = 0;
    loadFilter.connect(loadGain);
    loadGain.connect(masterGain);
    this.loopGains.drill_load = loadGain;
  }

  private async loadAssets(): Promise<void> {
    if (!this.ctx || this.disposed) return;
    if (this.prefetchPromise) {
      await this.prefetchPromise;
    }
    if (!this.ctx || this.disposed) return;

    const tasks: Promise<void>[] = [
      this.loadSpriteManifestAndBank(),
      this.loadLoop('quarry_wind'),
      this.loadLoop('music_groove'),
      this.loadLoop('drill_idle'),
      this.loadLoop('drill_load'),
    ];

    await Promise.allSettled(tasks);
  }

  private async loadSpriteManifestAndBank(): Promise<void> {
    if (!this.sfxManifest) {
      try {
        const res = await fetch(SFX_MANIFEST_URL);
        if (!res.ok) {
          console.warn(`[AudioManager] Missing sprite manifest (${res.status}): ${SFX_MANIFEST_URL}`);
          return;
        }
        this.sfxManifest = (await res.json()) as AudioSpriteManifest;
      } catch (err) {
        console.warn('[AudioManager] Failed to load sprite manifest:', err);
        return;
      }
    }

    const buffer = await this.fetchAndDecode(SFX_BANK_URL);
    if (buffer && !this.disposed) {
      this.sfxBuffer = buffer;
    }
  }

  private async loadLoop(key: LoopKey): Promise<void> {
    const buffer = await this.fetchAndDecode(LOOP_FILES[key]);
    if (!buffer || this.disposed || !this.ctx) return;
    this.loopBuffers[key] = buffer;
    this.startLoop(key);
  }

  private async fetchAndDecode(url: string): Promise<AudioBuffer | null> {
    if (!this.ctx || this.disposed) return null;
    try {
      let arrayBuffer = this.rawBuffers.get(url);
      if (arrayBuffer) {
        this.rawBuffers.delete(url);
      } else {
        const res = await fetch(url);
        if (!res.ok) {
          console.warn(`[AudioManager] Failed to fetch audio (${res.status}): ${url}`);
          return null;
        }
        arrayBuffer = await res.arrayBuffer();
      }
      if (this.disposed || !this.ctx) return null;
      // Slice so decodeAudioData never detaches a shared buffer
      return await this.ctx.decodeAudioData(arrayBuffer.slice(0));
    } catch (err) {
      console.warn(`[AudioManager] Failed to decode audio: ${url}`, err);
      return null;
    }
  }

  private startLoop(key: LoopKey): void {
    if (this.disposed || !this.ctx) return;
    if (this.loopSources[key]) return;
    const buffer = this.loopBuffers[key];
    const gainNode = this.loopGains[key];
    if (!buffer || !gainNode) return;

    try {
      const source = this.ctx.createBufferSource();
      source.buffer = buffer;
      source.loop = true;

      if (key === 'drill_load' && this.drillLoadFilter) {
        source.connect(this.drillLoadFilter);
      } else {
        source.connect(gainNode);
      }

      source.start(0);
      this.loopSources[key] = source;
    } catch (err) {
      console.warn(`[AudioManager] Failed to start loop "${key}":`, err);
    }
  }

  setDrillState(drilling: boolean, hitting: boolean, material: VoxelMaterial): void {
    this.lastDrilling = drilling;
    this.lastHitting = hitting;
    this.lastMaterial = material;
    this.applyDrillState();
  }

  private applyDrillState(): void {
    if (this.disposed || !this.ctx) return;

    const now = this.ctx.currentTime;
    const idleGain = this.loopGains.drill_idle;
    const loadGain = this.loopGains.drill_load;
    const loadFilter = this.drillLoadFilter;
    const loadSource = this.loopSources.drill_load;
    const idleSource = this.loopSources.drill_idle;

    const spec = MATERIALS[this.lastMaterial] ?? MATERIALS[VoxelMaterial.Concrete];
    const pitch = spec.audioPitch || 1.0;
    const hardness = Math.max(0, Math.min(1, spec.hardness || 0.5));

    let targetIdle = 0.22;
    let targetLoad = 0.0;
    let targetRate = 1.0;
    let targetIdleRate = 1.0;
    let targetCutoff = 1800;
    let targetQ = 1.6;
    let filterType: BiquadFilterType = 'lowpass';

    if (this.lastDrilling && this.lastHitting) {
      targetIdle = 0.12;
      targetLoad = 0.78 + hardness * 0.16;
      targetRate = 0.78 + pitch * 0.42;
      targetIdleRate = 1.18;

      if (this.lastMaterial === VoxelMaterial.Rebar) {
        filterType = 'bandpass';
        targetCutoff = 3200;
        targetQ = 2.8;
        targetRate = Math.min(1.85, pitch * 1.08);
      } else if (this.lastMaterial === VoxelMaterial.Sandstone) {
        filterType = 'lowpass';
        targetCutoff = 1050;
        targetQ = 1.1;
        targetRate = Math.max(0.72, pitch * 0.98);
      } else if (this.lastMaterial === VoxelMaterial.Stone) {
        filterType = 'lowpass';
        targetCutoff = 1750 + hardness * 650;
        targetQ = 2.4;
        targetRate = Math.max(0.74, pitch * 1.12);
      } else if (this.lastMaterial === VoxelMaterial.Bedrock) {
        filterType = 'bandpass';
        targetCutoff = 920;
        targetQ = 3.2;
        targetRate = 0.7;
      } else {
        // Concrete, Keystone, fallback
        filterType = 'lowpass';
        targetCutoff = 1500 + hardness * 1600;
        targetQ = 1.8;
      }
    } else if (this.lastDrilling) {
      targetIdle = 0.42;
      targetLoad = 0.28;
      targetRate = 1.08;
      targetIdleRate = 1.28;
      targetCutoff = 2200;
      targetQ = 1.2;
    }

    const ramp = 0.06;
    idleGain?.gain.setTargetAtTime(targetIdle, now, ramp);
    loadGain?.gain.setTargetAtTime(targetLoad, now, ramp);

    if (loadFilter) {
      if (loadFilter.type !== filterType) {
        loadFilter.type = filterType;
      }
      loadFilter.frequency.setTargetAtTime(targetCutoff, now, ramp);
      loadFilter.Q.setTargetAtTime(targetQ, now, ramp);
    }

    if (loadSource) {
      loadSource.playbackRate.setTargetAtTime(targetRate, now, ramp);
    }
    if (idleSource) {
      idleSource.playbackRate.setTargetAtTime(targetIdleRate, now, ramp);
    }
  }

  playSprite(name: string, options: SpritePlayOptions = {}): void {
    if (this.disposed || this.muted || !this.ctx || !this.masterGain) return;
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    if (!this.sfxBuffer || !this.sfxManifest) return;

    const entry = this.sfxManifest.sprites[name];
    if (!entry) return;

    const volume = Math.max(0, options.volume ?? 0.95);
    const basePitch = options.pitch ?? 1.0;
    const jitter = options.pitchJitter ?? 0;
    const pitch = Math.max(0.25, basePitch + (Math.random() * 2 - 1) * jitter);

    try {
      const source = this.ctx.createBufferSource();
      source.buffer = this.sfxBuffer;
      source.playbackRate.value = pitch;

      const gain = this.ctx.createGain();
      gain.gain.value = volume;

      source.connect(gain);
      gain.connect(this.masterGain);

      source.start(0, entry.start, entry.duration);
    } catch {
      // Ignore transient playback scheduling issues
    }
  }

  playMaterialChip(material: VoxelMaterial): void {
    const now = performance.now();
    if (now - this.lastChipTimeMs < CHIP_THROTTLE_MS) return;
    this.lastChipTimeMs = now;

    if (material === VoxelMaterial.Air) return;

    const spec = MATERIALS[material];
    let spriteName = spec?.chipSprite ?? 'chip_concrete';
    let pitch = 1.0;
    let volume = 0.55;

    switch (material) {
      case VoxelMaterial.Sandstone:
        spriteName = 'chip_sandstone';
        pitch = 0.96;
        volume = 0.5;
        break;
      case VoxelMaterial.Concrete:
        spriteName = 'chip_concrete';
        pitch = 1.0;
        volume = 0.55;
        break;
      case VoxelMaterial.Stone:
        spriteName = 'chip_stone';
        pitch = 0.94;
        volume = 0.62;
        break;
      case VoxelMaterial.Rebar:
        spriteName = 'rebar_ping';
        pitch = 1.08;
        volume = 0.52;
        break;
      case VoxelMaterial.Bedrock:
        spriteName = 'rebar_ping';
        pitch = 0.68;
        volume = 0.48;
        break;
      case VoxelMaterial.Keystone:
        spriteName = 'chip_concrete';
        pitch = 1.22;
        volume = 0.58;
        break;
    }

    this.playSprite(spriteName, { volume, pitch, pitchJitter: 0.08 });
  }

  playStressCreak(): void {
    this.playSprite('stress_creak', { volume: 0.72, pitch: 0.98, pitchJitter: 0.06 });
  }

  playCollapseThud(massRatio = 0.5): void {
    const clamped = Math.max(0.15, Math.min(1, massRatio));
    const volume = 0.5 + clamped * 0.45;
    const pitch = 1.12 - clamped * 0.28;
    this.playSprite('collapse_thud', { volume, pitch, pitchJitter: 0.04 });
  }

  playRubbleImpact(intensity = 0.5): void {
    const clamped = Math.max(0.1, Math.min(1, intensity));
    this.playSprite('rubble_impact', {
      volume: 0.25 + clamped * 0.5,
      pitch: 0.85 + Math.random() * 0.35,
      pitchJitter: 0.05,
    });
  }

  private lastDebrisImpactMs = 0;
  private lastCrumbleTickMs = 0;

  playDebrisImpact(material: VoxelMaterial, intensity = 0.5, massKg = 10): void {
    const now = performance.now();
    if (now - this.lastDebrisImpactMs < 65) return;
    this.lastDebrisImpactMs = now;

    const clamped = Math.max(0.12, Math.min(1, intensity));
    const massFactor = Math.max(0, Math.min(1, Math.log10(Math.max(1, massKg)) / 2.2));
    // Larger chunks sound deeper; small rubble clatters higher
    const basePitch = 1.28 - massFactor * 0.48;

    this.playSprite('rubble_impact', {
      volume: 0.2 + clamped * 0.48,
      pitch: basePitch,
      pitchJitter: 0.09,
    });

    // Layer material-matched masonry clatter on medium/strong hits
    if (clamped >= 0.25) {
      const chipSprite =
        material === VoxelMaterial.Sandstone
          ? 'chip_sandstone'
          : material === VoxelMaterial.Rebar
            ? 'rebar_ping'
            : 'chip_concrete';
      this.playSprite(chipSprite, {
        volume: 0.16 + clamped * 0.28,
        pitch: basePitch * 1.05,
        pitchJitter: 0.12,
      });
    }

    // Deep sub-thud for heavy slabs hitting hard
    if (massKg >= 24 && clamped >= 0.55) {
      this.playSprite('collapse_thud', {
        volume: 0.24 + clamped * 0.32,
        pitch: 0.82 + (1 - massFactor) * 0.2,
        pitchJitter: 0.05,
      });
    }
  }

  playCrumbleTick(material: VoxelMaterial): void {
    const now = performance.now();
    if (now - this.lastCrumbleTickMs < 110) return;
    this.lastCrumbleTickMs = now;

    const chipSprite =
      material === VoxelMaterial.Sandstone
        ? 'chip_sandstone'
        : material === VoxelMaterial.Rebar
          ? 'rebar_ping'
          : 'chip_concrete';
    this.playSprite(chipSprite, {
      volume: 0.14 + Math.random() * 0.1,
      pitch: 1.15 + Math.random() * 0.3,
      pitchJitter: 0.08,
    });
  }

  playCascadeCombo(comboCount: number): void {
    const step = Math.min(4, Math.max(0, comboCount - 2));
    this.playSprite('ui_click', {
      volume: 0.65,
      pitch: 1.05 + step * 0.14,
      pitchJitter: 0.02,
    });
  }

  playBurstBlast(): void {
    this.playSprite('burst_blast', { volume: 0.85, pitch: 1.0, pitchJitter: 0.04 });
  }

  private getNoiseBuffer(ctx: AudioContext): AudioBuffer {
    if (this.noiseBuffer && this.noiseBuffer.sampleRate === ctx.sampleRate) {
      return this.noiseBuffer;
    }
    const durationSec = 1.4;
    const length = Math.floor(ctx.sampleRate * durationSec);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    this.noiseBuffer = buffer;
    return buffer;
  }

  /** Procedural C4 placement: crisp thud + twin high-pitched arming beeps. */
  playC4Plant(): void {
    if (this.disposed || this.muted || !this.ctx || !this.masterGain) return;
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }

    const ctx = this.ctx;
    const now = ctx.currentTime;

    try {
      // Short magnetic thud
      const thudOsc = ctx.createOscillator();
      const thudGain = ctx.createGain();
      thudOsc.type = 'triangle';
      thudOsc.frequency.setValueAtTime(165, now);
      thudOsc.frequency.exponentialRampToValueAtTime(52, now + 0.085);
      thudGain.gain.setValueAtTime(0.45, now);
      thudGain.gain.exponentialRampToValueAtTime(0.001, now + 0.095);
      thudOsc.connect(thudGain);
      thudGain.connect(this.masterGain);
      thudOsc.start(now);
      thudOsc.stop(now + 0.1);

      // Twin arming beeps
      const beepTimes = [now + 0.09, now + 0.21];
      const beepFreqs = [1760, 2349];
      for (let i = 0; i < beepTimes.length; i++) {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        const t = beepTimes[i];
        osc.type = 'sine';
        osc.frequency.setValueAtTime(beepFreqs[i], t);
        gain.gain.setValueAtTime(0.001, t);
        gain.gain.linearRampToValueAtTime(0.24, t + 0.006);
        gain.gain.exponentialRampToValueAtTime(0.001, t + 0.075);
        osc.connect(gain);
        gain.connect(this.masterGain);
        osc.start(t);
        osc.stop(t + 0.08);
      }
    } catch {
      // Ignore transient playback scheduling issues
    }
  }

  /**
   * C4 detonation: pitched-down burst blast + collapse thud sprites layered over a procedural
   * sub-bass boom, noise blast and metallic crackle. `intensity` (0..1) scales with listener distance.
   */
  playC4Detonate(intensity = 1): void {
    if (this.disposed || this.muted || !this.ctx || !this.masterGain) return;
    const k = Math.max(0.2, Math.min(1, intensity));
    this.playSprite('burst_blast', { volume: 0.55 + k * 0.45, pitch: 0.62, pitchJitter: 0.05 });
    this.playSprite('collapse_thud', { volume: 0.45 + k * 0.5, pitch: 0.74, pitchJitter: 0.04 });
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }

    const ctx = this.ctx;
    const now = ctx.currentTime;

    try {
      const noiseBuf = this.getNoiseBuffer(ctx);

      // Sub-bass shockwave boom
      const subOsc = ctx.createOscillator();
      const subGain = ctx.createGain();
      subOsc.type = 'sine';
      subOsc.frequency.setValueAtTime(118, now);
      subOsc.frequency.exponentialRampToValueAtTime(28, now + 0.55);
      subGain.gain.setValueAtTime(0.95 * k, now);
      subGain.gain.exponentialRampToValueAtTime(0.001, now + 0.72);
      subOsc.connect(subGain);
      subGain.connect(this.masterGain);
      subOsc.start(now);
      subOsc.stop(now + 0.75);

      // Filtered noise blast body
      const blastSrc = ctx.createBufferSource();
      blastSrc.buffer = noiseBuf;
      const blastFilter = ctx.createBiquadFilter();
      blastFilter.type = 'lowpass';
      blastFilter.frequency.setValueAtTime(3200, now);
      blastFilter.frequency.exponentialRampToValueAtTime(180, now + 0.9);
      blastFilter.Q.value = 0.85;
      const blastGain = ctx.createGain();
      blastGain.gain.setValueAtTime(0.85 * k, now);
      blastGain.gain.exponentialRampToValueAtTime(0.001, now + 1.05);
      blastSrc.connect(blastFilter);
      blastFilter.connect(blastGain);
      blastGain.connect(this.masterGain);
      blastSrc.start(now);
      blastSrc.stop(now + 1.1);

      // Metallic crackle transient
      const crackleSrc = ctx.createBufferSource();
      crackleSrc.buffer = noiseBuf;
      const crackleFilter = ctx.createBiquadFilter();
      crackleFilter.type = 'bandpass';
      crackleFilter.frequency.setValueAtTime(2800, now);
      crackleFilter.frequency.exponentialRampToValueAtTime(950, now + 0.35);
      crackleFilter.Q.value = 2.6;
      const crackleGain = ctx.createGain();
      crackleGain.gain.setValueAtTime(0.45 * k, now);
      crackleGain.gain.exponentialRampToValueAtTime(0.001, now + 0.38);
      crackleSrc.connect(crackleFilter);
      crackleFilter.connect(crackleGain);
      crackleGain.connect(this.masterGain);
      crackleSrc.start(now);
      crackleSrc.stop(now + 0.4);
    } catch {
      // Ignore transient playback scheduling issues
    }
  }

  playLevelClear(): void {
    this.playSprite('level_clear', { volume: 0.8, pitch: 1.0 });
  }

  playUiClick(): void {
    this.playSprite('ui_click', { volume: 0.55, pitch: 1.0, pitchJitter: 0.05 });
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.ctx && this.masterGain) {
      this.masterGain.gain.setTargetAtTime(muted ? 0 : 1, this.ctx.currentTime, 0.02);
    }
    updateSettings({ muted });
    gameEvents.emit('audio:mute', { muted });
  }

  isMuted(): boolean {
    return this.muted;
  }

  toggleMute(): boolean {
    const next = !this.muted;
    this.setMuted(next);
    return next;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    for (const unsub of this.unsubscribers) {
      unsub();
    }
    this.unsubscribers.length = 0;
    this.noiseBuffer = null;

    for (const key of Object.keys(this.loopSources) as LoopKey[]) {
      const source = this.loopSources[key];
      if (source) {
        try {
          source.stop();
          source.disconnect();
        } catch {
          // Ignore already stopped sources
        }
      }
    }
    this.loopSources = {};
    this.loopBuffers = {};

    for (const key of Object.keys(this.loopGains) as LoopKey[]) {
      try {
        this.loopGains[key]?.disconnect();
      } catch {
        // Ignore disconnect errors
      }
    }
    this.loopGains = {};

    try {
      this.drillLoadFilter?.disconnect();
    } catch {
      // Ignore disconnect errors
    }
    this.drillLoadFilter = null;

    try {
      this.masterGain?.disconnect();
    } catch {
      // Ignore disconnect errors
    }
    this.masterGain = null;

    if (this.ctx) {
      const ctx = this.ctx;
      this.ctx = null;
      ctx.close().catch(() => {
        // Ignore close errors
      });
    }
  }
}
