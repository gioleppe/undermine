import * as THREE from 'three';
import { VOXEL_SIZE, type GoalDef, type LevelRegion } from '../core';
import type { VoxelGrid } from '../voxel';

/** Marker state: comfortably above target / close to it / below it (goal failing). */
export type RegionMarkerState = 'ok' | 'warn' | 'fail';

const STATE_COLORS: Record<RegionMarkerState, number> = {
  ok: 0x4ade80,
  warn: 0xfbbf24,
  fail: 0xf87171,
};

const STATE_CSS: Record<RegionMarkerState, string> = {
  ok: '#4ade80',
  warn: '#fbbf24',
  fail: '#f87171',
};

/** Percentage points above the target under which the marker turns amber. */
const WARN_MARGIN = 6;

interface MarkerEntry {
  regionId: string;
  label: string;
  target: number;
  root: THREE.Group;
  lineMat: THREE.LineBasicMaterial;
  stripMat: THREE.MeshBasicMaterial;
  sprite: THREE.Sprite;
  spriteMat: THREE.SpriteMaterial;
  canvas: HTMLCanvasElement;
  texture: THREE.CanvasTexture;
  lastText: string;
  state: RegionMarkerState;
}

/**
 * In-world markers for `preserve` regions (a sub-structure a bonus objective asks the player to
 * keep standing): a thin wire box + ground outline + floating label with the live standing %.
 * Green while safe, amber near the threshold, red when the objective is failing.
 */
export class RegionMarkers {
  readonly group: THREE.Group;
  private entries: MarkerEntry[] = [];

  constructor() {
    this.group = new THREE.Group();
    this.group.name = 'RegionMarkers';
  }

  /** Builds markers for every preserve goal of the level (none = no markers). */
  setLevel(grid: VoxelGrid, regions: readonly LevelRegion[] | undefined, goals: readonly GoalDef[]): void {
    this.clear();
    for (const goal of goals) {
      if (goal.type !== 'preserve' || !goal.regionId) continue;
      const region = regions?.find((r) => r.id === goal.regionId);
      if (!region || this.entries.some((e) => e.regionId === region.id)) continue;
      this.entries.push(this.buildEntry(grid, region, goal.target));
    }
    this.update(() => 100);
  }

  hasMarkers(): boolean {
    return this.entries.length > 0;
  }

  /** Re-colours the markers from the live standing % of each region. */
  update(getStandingPct: (regionId: string) => number): void {
    for (const e of this.entries) {
      const pct = Math.max(0, Math.min(100, getStandingPct(e.regionId)));
      const state: RegionMarkerState =
        pct < e.target ? 'fail' : pct < Math.min(100, e.target + WARN_MARGIN) ? 'warn' : 'ok';
      if (state !== e.state) {
        e.state = state;
        const c = STATE_COLORS[state];
        e.lineMat.color.setHex(c);
        e.stripMat.color.setHex(c);
      }
      const text = `${Math.floor(pct)}%`;
      if (text !== e.lastText) {
        e.lastText = text;
        this.drawLabel(e, Math.floor(pct));
      }
    }
  }

  private buildEntry(grid: VoxelGrid, region: LevelRegion, target: number): MarkerEntry {
    const pad = 0.06;
    const x0 = grid.originX + region.min[0] * VOXEL_SIZE - pad;
    const x1 = grid.originX + (region.max[0] + 1) * VOXEL_SIZE + pad;
    const y0 = Math.max(0.01, grid.originY + region.min[1] * VOXEL_SIZE);
    const y1 = grid.originY + (region.max[1] + 1) * VOXEL_SIZE + pad;
    const z0 = grid.originZ + region.min[2] * VOXEL_SIZE - pad;
    const z1 = grid.originZ + (region.max[2] + 1) * VOXEL_SIZE + pad;
    const w = x1 - x0;
    const h = Math.max(0.2, y1 - y0);
    const d = z1 - z0;
    const cx = (x0 + x1) / 2;
    const cz = (z0 + z1) / 2;

    const root = new THREE.Group();
    root.name = `preserve_${region.id}`;

    // Wire box (edges only, translucent).
    const lineMat = new THREE.LineBasicMaterial({
      color: STATE_COLORS.ok,
      transparent: true,
      opacity: 0.55,
      depthWrite: false,
    });
    const box = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(w, h, d)), lineMat);
    box.position.set(cx, y0 + h / 2, cz);
    box.renderOrder = 5;
    root.add(box);

    // Ground outline: four flat strips just above the pad, a little outside the footprint.
    const stripMat = new THREE.MeshBasicMaterial({
      color: STATE_COLORS.ok,
      transparent: true,
      opacity: 0.6,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const g = 0.09;
    const off = 0.14;
    const ox0 = x0 - off;
    const ox1 = x1 + off;
    const oz0 = z0 - off;
    const oz1 = z1 + off;
    const strip = (sx: number, sz: number, px: number, pz: number): void => {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(sx, sz), stripMat);
      m.rotation.x = -Math.PI / 2;
      m.position.set(px, y0 + 0.03, pz);
      m.renderOrder = 5;
      root.add(m);
    };
    strip(ox1 - ox0 + g, g, (ox0 + ox1) / 2, oz0);
    strip(ox1 - ox0 + g, g, (ox0 + ox1) / 2, oz1);
    strip(g, oz1 - oz0, ox0, (oz0 + oz1) / 2);
    strip(g, oz1 - oz0, ox1, (oz0 + oz1) / 2);

    // Floating label (always readable: drawn over geometry).
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 112;
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.minFilter = THREE.LinearFilter;
    const spriteMat = new THREE.SpriteMaterial({
      map: texture,
      transparent: true,
      depthTest: false,
      depthWrite: false,
    });
    const sprite = new THREE.Sprite(spriteMat);
    const labelW = 3.0;
    sprite.scale.set(labelW, labelW * (canvas.height / canvas.width), 1);
    sprite.position.set(cx, y1 + 0.55, cz);
    sprite.renderOrder = 12;
    root.add(sprite);

    this.group.add(root);
    return {
      regionId: region.id,
      label: region.label,
      target,
      root,
      lineMat,
      stripMat,
      sprite,
      spriteMat,
      canvas,
      texture,
      lastText: '',
      state: 'ok',
    };
  }

  private drawLabel(e: MarkerEntry, pct: number): void {
    const ctx = e.canvas.getContext('2d');
    if (!ctx) return;
    const W = e.canvas.width;
    const H = e.canvas.height;
    const color = STATE_CSS[e.state];
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = 'rgba(14, 17, 21, 0.82)';
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 10, H);
    ctx.strokeStyle = color;
    ctx.globalAlpha = 0.6;
    ctx.lineWidth = 3;
    ctx.strokeRect(1.5, 1.5, W - 3, H - 3);
    ctx.globalAlpha = 1;
    const mono = "ui-monospace, 'Cascadia Mono', Consolas, Menlo, monospace";
    ctx.textBaseline = 'middle';
    ctx.font = `700 24px ${mono}`;
    ctx.fillStyle = color;
    const head = e.state === 'fail' ? 'PRESERVE · FAILING' : 'PRESERVE';
    ctx.fillText(head, 28, 30);
    ctx.font = `800 34px ${mono}`;
    ctx.fillStyle = '#f3f4f6';
    let name = e.label.toUpperCase();
    while (name.length > 4 && ctx.measureText(name).width > W - 210) name = name.slice(0, -1);
    if (name !== e.label.toUpperCase()) name = name.trimEnd() + '…';
    ctx.fillText(name, 28, 76);
    ctx.textAlign = 'right';
    ctx.font = `800 40px ${mono}`;
    ctx.fillStyle = color;
    ctx.fillText(`${pct}%`, W - 24, 58);
    ctx.font = `700 20px ${mono}`;
    ctx.fillStyle = '#9ca3af';
    ctx.fillText(`KEEP ≥${e.target}%`, W - 24, 92);
    ctx.textAlign = 'left';
    e.texture.needsUpdate = true;
  }

  clear(): void {
    for (const e of this.entries) {
      this.group.remove(e.root);
      e.root.traverse((obj) => {
        if (obj instanceof THREE.Mesh || obj instanceof THREE.LineSegments) obj.geometry.dispose();
      });
      e.lineMat.dispose();
      e.stripMat.dispose();
      e.spriteMat.dispose();
      e.texture.dispose();
    }
    this.entries = [];
  }

  dispose(): void {
    this.clear();
  }
}
