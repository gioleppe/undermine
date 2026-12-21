import {
  MATERIALS,
  SUPPORT_RATIO_MIN,
  VoxelMaterial,
  type ArchetypeBuildOptions,
  type ArmorLevel,
  type LevelRegion,
  type SeededRng,
  type VoxBinModuleData,
} from '../../core';
import { VoxelGrid } from '../../voxel/voxelGrid';
import {
  applyExteriorWeathering,
  createGroundedGrid,
  fillCylinderRing,
  frontSpawn,
  makeRegion,
  pickArmor,
  pickVariant,
  type ArchetypeBuildResult,
} from './common';

/**
 * CHIMNEY — industrial smokestacks. Demolition lesson: notch-and-fell a tall stack;
 * where you cut decides which way it goes.
 *
 * - `stack`: one tall tapered hollow round shaft on a stepped plinth, stone bands, a
 *   corbelled cap and an arched flue inlet at the foot (a ready-made weak notch that faces
 *   the workshop annex on −X — the obvious cut drops the stack onto the building you are
 *   asked to keep).
 * - `twin`: two shorter stacks along X joined by a raised flue duct. The duct is carried by
 *   the east stack and slides into a sleeve on the west stack through a 1-voxel slip joint,
 *   so dropping the east stack never drags the west one down.
 * - `kiln`: a lean-to kiln house with arched firing openings, abutting the square base of a
 *   stack at its +X end through a settlement joint (the house is not allowed to prop the
 *   stack up — the stack must fall on its own supports).
 *
 * Armor: `light` = steel foot collar, mid-height band and flue lintels (all bypassable);
 * `heavy` = Armored Steel spines in the shaft wall from bedrock up into the shaft
 * (sized from the actual carried mass so the stack survives a full drill-out of the
 * reach band but shears once roughly half of the spines are blasted) plus a steel collar.
 */

type ChimneyVariant = 'stack' | 'twin' | 'kiln';
const VARIANTS: readonly ChimneyVariant[] = ['stack', 'twin', 'kiln'];

type Mat = VoxelMaterial;
/** Unit horizontal direction (dx, dz) along a grid axis. */
type Dir = readonly [number, number];

const DIR_PX: Dir = [1, 0];
const DIR_NX: Dir = [-1, 0];
const DIR_PZ: Dir = [0, 1];
const DIR_NZ: Dir = [0, -1];

/** Highest layer the drill-everything solvability sim (and a player) can clear. */
const REACH_Y = 22;
/** Heavy spines continue this far into the shaft above the reach band. */
const SPINE_TOP_Y = REACH_Y + 8;
/** Armored Steel strength per voxel in the stress model (density × strength factor 40). */
const STEEL_STRENGTH = MATERIALS[VoxelMaterial.ArmoredSteel].density * 40;
/** Spines are sized for this multiple of the load they carry after a full drill-out. */
const SPINE_MARGIN = 1.8;
/** Kiln heavy load zones sit on the diagonal spines, this fraction of the base half-size out. */
const KILN_LZ_DIAG = 0.55;

interface Palette {
  style: 'brick' | 'masonry' | 'concrete';
  shaft: Mat;
  band: Mat;
  plinth: Mat;
  cap: Mat;
  rods: boolean;
}

function pickPalette(rng: SeededRng): Palette {
  const style = rng.pick(['brick', 'masonry', 'concrete'] as const);
  switch (style) {
    case 'brick':
      // Warm, soft "brick" (sandstone) shaft with stone dressings: drills fast.
      return {
        style,
        shaft: VoxelMaterial.Sandstone,
        band: VoxelMaterial.Stone,
        plinth: VoxelMaterial.Stone,
        cap: VoxelMaterial.Stone,
        rods: false,
      };
    case 'masonry':
      return {
        style,
        shaft: VoxelMaterial.Stone,
        band: rng.chance(0.5) ? VoxelMaterial.Concrete : VoxelMaterial.Sandstone,
        plinth: VoxelMaterial.Concrete,
        cap: VoxelMaterial.Concrete,
        rods: false,
      };
    case 'concrete':
      // Slip-formed concrete with vertical rebar in the lower lift.
      return {
        style,
        shaft: VoxelMaterial.Concrete,
        band: VoxelMaterial.Stone,
        plinth: VoxelMaterial.Stone,
        cap: VoxelMaterial.Stone,
        rods: true,
      };
  }
}

// ---------------------------------------------------------------------------------------
// Stack shaft
// ---------------------------------------------------------------------------------------

interface StackSpec {
  cx: number;
  cz: number;
  /** First shaft layer (just above the plinth / podium). */
  y0: number;
  /** Top layer (cap rim). */
  yTop: number;
  /** Outer radius at y0 / yTop. */
  r0: number;
  r1: number;
  /** Wall thickness at y0 / yTop. */
  w0: number;
  w1: number;
  bandGap: number;
  bandH: number;
  /** Keystone band layers near the top (0 = no cores on this stack). */
  coreLayers: number;
  /** Direction of the arched flue inlet at the foot (null = none). */
  flue: Dir | null;
  flueHalfW: number;
  flueRectH: number;
  ladder: Dir | null;
  lightningRod: boolean;
  capTeeth: 12 | 16;
}

function outerAt(s: StackSpec, y: number): number {
  const t = Math.min(1, Math.max(0, (y - s.y0) / Math.max(1, s.yTop - s.y0)));
  return s.r0 + (s.r1 - s.r0) * t;
}

function innerAt(s: StackSpec, y: number): number {
  const t = Math.min(1, Math.max(0, (y - s.y0) / Math.max(1, s.yTop - s.y0)));
  return outerAt(s, y) - (s.w0 + (s.w1 - s.w0) * t);
}

function isSolid(m: number): boolean {
  return m !== VoxelMaterial.Air && m !== VoxelMaterial.Bedrock;
}

/** Arched opening carved through a wall along `dir` (axis-aligned). */
interface ArchOpening {
  /** Reference point on the opening's axis. */
  cx: number;
  cz: number;
  dir: Dir;
  halfW: number;
  yBottom: number;
  /** Last layer of the rectangular part; a semicircle sits on top. */
  rectTop: number;
  alongMin: number;
  alongMax: number;
}

function archInside(o: ArchOpening, lat: number, y: number, grow: number): boolean {
  if (y < o.yBottom) return false;
  const hw = o.halfW + grow;
  if (y <= o.rectTop) return Math.abs(lat) <= hw;
  const dy = y - o.rectTop;
  const r = hw + 0.5;
  return dy * dy + lat * lat <= r * r;
}

/**
 * Carves an arched opening. With `surround`, solid voxels in a 1-voxel ring around the
 * arch become voussoirs of that material. Carved voxel indices go into `mask`.
 */
function carveArch(
  grid: VoxelGrid,
  o: ArchOpening,
  mask: Set<number>,
  surround: Mat | null,
  lintel: Mat | null
): void {
  const [dx, dz] = o.dir;
  const yMax = o.rectTop + o.halfW + 3;
  for (let a = o.alongMin; a <= o.alongMax; a++) {
    for (let lat = -o.halfW - 2; lat <= o.halfW + 2; lat++) {
      const x = o.cx + dx * a - dz * lat;
      const z = o.cz + dz * a + dx * lat;
      for (let y = o.yBottom; y <= yMax; y++) {
        const m = grid.get(x, y, z);
        if (!isSolid(m)) continue;
        if (archInside(o, lat, y, 0)) {
          grid.set(x, y, z, VoxelMaterial.Air);
          mask.add(grid.index(x, y, z));
        } else if (lintel !== null && y === o.rectTop + o.halfW + 2 && Math.abs(lat) <= o.halfW + 1) {
          grid.set(x, y, z, lintel);
        } else if (surround !== null && archInside(o, lat, y, 1)) {
          grid.set(x, y, z, surround);
        }
      }
    }
  }
}

/** Ring of `mat` at layer y, only where the wall is solid (keeps openings open). */
function replaceRingSolid(
  grid: VoxelGrid,
  cx: number,
  cz: number,
  y: number,
  outerR: number,
  innerR: number,
  mat: Mat
): number {
  let n = 0;
  const o2 = outerR * outerR;
  const i2 = innerR * innerR;
  const R = Math.ceil(outerR);
  for (let z = cz - R; z <= cz + R; z++) {
    for (let x = cx - R; x <= cx + R; x++) {
      const d2 = (x - cx) * (x - cx) + (z - cz) * (z - cz);
      if (d2 > o2 || d2 < i2) continue;
      if (!isSolid(grid.get(x, y, z))) continue;
      grid.set(x, y, z, mat);
      n++;
    }
  }
  return n;
}

/**
 * Protruding band ring at layer y: replaces the outer wall skin and adds one voxel of
 * relief, but only in front of solid wall (so it never bridges an opening).
 */
function protrudingBand(grid: VoxelGrid, s: StackSpec, y: number, mat: Mat, out: number): void {
  const ro = outerAt(s, y);
  replaceRingSolid(grid, s.cx, s.cz, y, ro, ro - 1.2, mat);
  const R = Math.ceil(ro + out + 1);
  const o2 = (ro + out) * (ro + out);
  const pending: Array<[number, number]> = [];
  for (let z = s.cz - R; z <= s.cz + R; z++) {
    for (let x = s.cx - R; x <= s.cx + R; x++) {
      const d2 = (x - s.cx) * (x - s.cx) + (z - s.cz) * (z - s.cz);
      if (d2 > o2 || grid.get(x, y, z) !== VoxelMaterial.Air) continue;
      if (d2 < ro * ro) continue; // inside the flue
      if (
        grid.get(x - 1, y, z) === mat ||
        grid.get(x + 1, y, z) === mat ||
        grid.get(x, y, z - 1) === mat ||
        grid.get(x, y, z + 1) === mat
      ) {
        pending.push([x, z]);
      }
    }
  }
  for (const [x, z] of pending) grid.set(x, y, z, mat);
}

/** Builds one stack shaft above its plinth; carved arch cells are recorded in `mask`. */
function buildShaft(
  grid: VoxelGrid,
  rng: SeededRng,
  s: StackSpec,
  pal: Palette,
  armor: ArmorLevel,
  mask: Set<number>
): void {
  const { cx, cz } = s;

  // 1. Tapered hollow shaft. Brick stacks stand on a dressed-stone base drum.
  const drumTop = pal.style === 'brick' ? s.y0 + s.flueRectH + s.flueHalfW + rng.int(4, 7) : s.y0 - 1;
  for (let y = s.y0; y <= s.yTop; y++) {
    const mat = y <= drumTop ? pal.band : pal.shaft;
    fillCylinderRing(grid, cx, cz, y, y, outerAt(s, y), innerAt(s, y), mat);
  }

  // 2. Vertical rebar in the lower lift of slip-formed concrete stacks.
  if (pal.rods) {
    const rods = 8;
    const rodTop = Math.min(s.yTop - 10, s.y0 + rng.int(18, 26));
    for (let i = 0; i < rods; i++) {
      const th = ((i + 0.5) / rods) * Math.PI * 2;
      for (let y = s.y0; y <= rodTop; y++) {
        const rm = (outerAt(s, y) + innerAt(s, y)) / 2;
        const x = Math.round(cx + Math.cos(th) * rm);
        const z = Math.round(cz + Math.sin(th) * rm);
        if (grid.get(x, y, z) === pal.shaft) grid.set(x, y, z, VoxelMaterial.Rebar);
      }
    }
  }

  // 3. Decorative stone bands.
  for (let by = s.y0 + s.bandGap; by <= s.yTop - 10; by += s.bandGap) {
    for (let y = by; y < by + s.bandH; y++) protrudingBand(grid, s, y, pal.band, 1);
  }
  // Base course where the shaft springs from the plinth.
  protrudingBand(grid, s, s.y0, pal.band, 1);

  // 4. Keystone band ("amber" cores) below the cap.
  if (s.coreLayers > 0) {
    const yc = s.yTop - 5 - s.coreLayers;
    for (let y = yc; y < yc + s.coreLayers; y++) {
      replaceRingSolid(grid, cx, cz, y, outerAt(s, y) + 0.01, innerAt(s, y), VoxelMaterial.Keystone);
    }
  }

  // 5. Corbelled, flared cap with a toothed rim.
  const rt = outerAt(s, s.yTop);
  const it = innerAt(s, s.yTop);
  fillCylinderRing(grid, cx, cz, s.yTop - 4, s.yTop - 4, rt + 1, it, pal.cap);
  fillCylinderRing(grid, cx, cz, s.yTop - 3, s.yTop - 1, rt + 2, it, pal.cap);
  {
    const y = s.yTop;
    const o2 = (rt + 2) * (rt + 2);
    const i2 = (rt + 0.6) * (rt + 0.6);
    const R = Math.ceil(rt + 2);
    for (let z = cz - R; z <= cz + R; z++) {
      for (let x = cx - R; x <= cx + R; x++) {
        const d2 = (x - cx) * (x - cx) + (z - cz) * (z - cz);
        if (d2 > o2 || d2 < i2) continue;
        const ang = Math.atan2(z - cz, x - cx) + Math.PI;
        const bucket = Math.floor((ang / (Math.PI * 2)) * s.capTeeth) % s.capTeeth;
        if (bucket % 2 === 0) grid.set(x, y, z, pal.cap);
      }
    }
  }
  if (s.lightningRod && s.yTop + 3 <= grid.height - 2) {
    const x = cx + Math.round(rt + 1);
    if (isSolid(grid.get(x, s.yTop, cz))) {
      for (let y = s.yTop + 1; y <= s.yTop + 3; y++) grid.set(x, y, cz, VoxelMaterial.Rebar);
    }
  }

  // 6. Light armor: steel foot collar (full wall, 2 layers) + mid-height band.
  if (armor === 'light') {
    for (let y = s.y0 + 1; y <= s.y0 + 2; y++) {
      replaceRingSolid(grid, cx, cz, y, outerAt(s, y) + 0.01, innerAt(s, y), VoxelMaterial.ArmoredSteel);
    }
    const my = Math.round(s.y0 + (s.yTop - s.y0) * 0.45);
    protrudingBand(grid, s, my, VoxelMaterial.ArmoredSteel, 1);
  }

  // 7. Arched flue inlet at the foot (natural weak notch).
  if (s.flue) {
    const opening: ArchOpening = {
      cx,
      cz,
      dir: s.flue,
      halfW: s.flueHalfW,
      yBottom: s.y0 + 1,
      rectTop: s.y0 + s.flueRectH,
      alongMin: 1,
      alongMax: Math.ceil(s.r0) + 2,
    };
    carveArch(
      grid,
      opening,
      mask,
      pal.band,
      armor === 'light' ? VoxelMaterial.ArmoredSteel : null
    );
  }

  // 8. Iron ladder (rebar rails + rungs) up one face.
  if (s.ladder) {
    const [dx, dz] = s.ladder;
    for (let y = s.y0 + 3; y <= s.yTop - 5; y++) {
      for (let lat = -1; lat <= 1; lat++) {
        if (lat === 0 && y % 3 !== 0) continue;
        let seenSolid = false;
        for (let a = 0; a <= Math.ceil(s.r0) + 3; a++) {
          const x = cx + dx * a - dz * lat;
          const z = cz + dz * a + dx * lat;
          const m = grid.get(x, y, z);
          if (isSolid(m)) {
            seenSolid = true;
          } else if (seenSolid) {
            grid.set(x, y, z, VoxelMaterial.Rebar);
            break;
          }
        }
      }
    }
  }

}

/** Stepped plinth (square or octagonal) under a stack, hollow where the flue runs. */
function buildPlinth(
  grid: VoxelGrid,
  s: StackSpec,
  half: number,
  octagonal: boolean,
  pal: Palette
): void {
  const pTop = s.y0 - 1;
  const inside = (dx: number, dz: number, h: number): boolean =>
    Math.abs(dx) <= h &&
    Math.abs(dz) <= h &&
    (!octagonal || Math.abs(dx) + Math.abs(dz) <= h + Math.floor(h * 0.45));
  for (let y = 2; y <= pTop; y++) {
    const h = y <= 3 && pTop >= 5 ? half + 1 : half;
    const mat = y === pTop ? pal.band : pal.plinth;
    for (let z = s.cz - h; z <= s.cz + h; z++) {
      for (let x = s.cx - h; x <= s.cx + h; x++) {
        if (inside(x - s.cx, z - s.cz, h)) grid.set(x, y, z, mat);
      }
    }
  }
  // Flue pit through the plinth.
  fillCylinderRing(grid, s.cx, s.cz, 2, pTop, innerAt(s, s.y0), 0, VoxelMaterial.Air);
}

// ---------------------------------------------------------------------------------------
// Heavy armor: spines sized from the mass they really carry
// ---------------------------------------------------------------------------------------

/** Density-weighted mass of the solid component reachable from `seeds` within y >= yMin. */
function carriedMass(grid: VoxelGrid, seeds: number[], yMin: number): number {
  const visited = new Uint8Array(grid.materials.length);
  const queue: number[] = [];
  for (const s of seeds) {
    if (isSolid(grid.materials[s]) && !visited[s]) {
      visited[s] = 1;
      queue.push(s);
    }
  }
  let mass = 0;
  const strideY = grid.width * grid.depth;
  for (let qi = 0; qi < queue.length; qi++) {
    const idx = queue[qi];
    mass += MATERIALS[grid.materials[idx] as VoxelMaterial].density;
    const [x, y, z] = grid.coordsFromIndex(idx);
    const nb: Array<[number, number, number, number]> = [
      [x - 1, y, z, idx - 1],
      [x + 1, y, z, idx + 1],
      [x, y, z - 1, idx - grid.width],
      [x, y, z + 1, idx + grid.width],
      [x, y - 1, z, idx - strideY],
      [x, y + 1, z, idx + strideY],
    ];
    for (const [nx, ny, nz, ni] of nb) {
      if (ny < yMin || !grid.inBounds(nx, ny, nz)) continue;
      if (visited[ni] || !isSolid(grid.materials[ni])) continue;
      visited[ni] = 1;
      queue.push(ni);
    }
  }
  return mass;
}

interface SpineResult {
  /** Spine centres (voxel coords, x/z) in angular order. */
  centers: Array<[number, number]>;
  cellsPerSpine: number;
}

/**
 * Places `count` Armored Steel spines evenly around the shaft wall (skipping any that would
 * cut through an arch opening), from bedrock up to SPINE_TOP_Y, plus a steel foot collar.
 * Cross-section per spine is chosen so that the spines alone carry SPINE_MARGIN × the mass
 * above the reach band.
 */
function placeHeavySpines(
  grid: VoxelGrid,
  s: StackSpec,
  count: number,
  angleOffset: number,
  mask: Set<number>,
  collarY: number
): SpineResult {
  const rm = (outerAt(s, SPINE_TOP_Y) + innerAt(s, SPINE_TOP_Y)) / 2;
  const maskCols = new Set<number>();
  for (const idx of mask) {
    const [x, y, z] = grid.coordsFromIndex(idx);
    if (y <= SPINE_TOP_Y) maskCols.add(z * grid.width + x);
  }

  const spines: Array<{ center: [number, number]; cells: Array<[number, number]> }> = [];
  for (let i = 0; i < count; i++) {
    const th = angleOffset + (i / count) * Math.PI * 2;
    const fx = s.cx + Math.cos(th) * rm;
    const fz = s.cz + Math.sin(th) * rm;
    const cand: Array<[number, number, number]> = [];
    for (let z = Math.floor(fz) - 2; z <= Math.ceil(fz) + 2; z++) {
      for (let x = Math.floor(fx) - 2; x <= Math.ceil(fx) + 2; x++) {
        cand.push([x, z, (x - fx) * (x - fx) + (z - fz) * (z - fz)]);
      }
    }
    cand.sort((a, b) => a[2] - b[2] || a[1] - b[1] || a[0] - b[0]);
    const cells = cand.slice(0, 9).map(([x, z]) => [x, z] as [number, number]);
    if (cells.slice(0, 4).some(([x, z]) => maskCols.has(z * grid.width + x))) continue;
    spines.push({ center: [Math.round(fx), Math.round(fz)], cells });
  }

  // Steel foot collar hugging the shaft just above the plinth.
  for (let y = collarY; y <= collarY + 1; y++) {
    const ro = outerAt(s, Math.max(s.y0, y));
    replaceRingSolid(grid, s.cx, s.cz, y, ro + 0.01, ro - 1.3, VoxelMaterial.ArmoredSteel);
  }

  // Size the spines from the mass they must carry once the reach band is drilled out.
  const seeds: number[] = [];
  for (const sp of spines) {
    for (const [x, z] of sp.cells.slice(0, 4)) seeds.push(grid.index(x, REACH_Y + 1, z));
  }
  const mass = carriedMass(grid, seeds, REACH_Y + 1);
  const k = SPINE_MARGIN * SUPPORT_RATIO_MIN;
  const selfLoad = k * MATERIALS[VoxelMaterial.ArmoredSteel].density * (REACH_Y - 1);
  const steelNeeded = Math.ceil((k * mass) / Math.max(1, STEEL_STRENGTH - selfLoad));
  // Distribute the exact steel budget over the spines (some get one cell more), so the
  // threshold sits close to "half of the spines cut".
  const n = Math.max(1, spines.length);
  const base = Math.floor(steelNeeded / n);
  const extra = steelNeeded - base * n;
  let maxCells = 0;
  spines.forEach((sp, i) => {
    const bump = Math.floor(((i + 1) * extra) / n) > Math.floor((i * extra) / n) ? 1 : 0;
    const cellsHere = Math.min(9, Math.max(1, base + bump));
    maxCells = Math.max(maxCells, cellsHere);
    for (const [x, z] of sp.cells.slice(0, cellsHere)) {
      for (let y = 2; y <= SPINE_TOP_Y; y++) grid.set(x, y, z, VoxelMaterial.ArmoredSteel);
    }
  });
  return { centers: spines.map((sp) => sp.center), cellsPerSpine: maxCells };
}

/** Picks up to `max` spines spread around the ring (every other one) as load zones. */
function spineLoadZones(
  spines: SpineResult,
  y: number,
  max: number
): Array<[number, number, number]> {
  const out: Array<[number, number, number]> = [];
  const c = spines.centers;
  const n = Math.min(max, c.length);
  for (let i = 0; i < n; i++) {
    const p = c[Math.floor((i * c.length) / n)];
    out.push([p[0], y, p[1]]);
  }
  return out;
}

/** Four load zones on the outer face of the shaft foot (one per side). */
function ringLoadZones(s: StackSpec, y: number, first: Dir | null): Array<[number, number, number]> {
  const dirs: Dir[] = [DIR_PZ, DIR_PX, DIR_NZ, DIR_NX];
  if (first) {
    const i = dirs.findIndex((d) => d[0] === first[0] && d[1] === first[1]);
    if (i > 0) dirs.unshift(...dirs.splice(i, 1));
  }
  const r = Math.max(1, Math.floor(outerAt(s, y)) - 1);
  return dirs.map(([dx, dz]) => [s.cx + dx * r, y, s.cz + dz * r] as [number, number, number]);
}

function stackRegion(
  id: string,
  kind: LevelRegion['kind'],
  label: string,
  s: StackSpec,
  half: number,
  extraMaxX = 0
): LevelRegion {
  const r = Math.max(half + 1, Math.ceil(s.r0) + 3);
  return makeRegion(
    id,
    kind,
    label,
    [s.cx - r, 2, s.cz - r],
    [Math.max(s.cx + r, extraMaxX), s.yTop + 4, s.cz + r]
  );
}

function randomStack(
  rng: SeededRng,
  pal: Palette,
  cx: number,
  cz: number,
  y0: number,
  yTop: number,
  r0: number,
  taper: number
): StackSpec {
  return {
    cx,
    cz,
    y0,
    yTop,
    r0,
    r1: r0 * taper,
    // Thick-walled base for masonry; slip-formed concrete is thinner.
    w0: pal.style === 'brick' ? 5 : pal.style === 'masonry' ? 4 : 3,
    w1: 2,
    bandGap: rng.int(9, 13),
    bandH: rng.int(1, 2),
    coreLayers: 2,
    flue: null,
    flueHalfW: 2,
    flueRectH: rng.int(4, 6),
    ladder: null,
    lightningRod: rng.chance(0.6),
    capTeeth: rng.chance(0.5) ? 12 : 16,
  };
}

// ---------------------------------------------------------------------------------------
// Variant: stack (+ workshop annex)
// ---------------------------------------------------------------------------------------

function buildWorkshop(
  grid: VoxelGrid,
  rng: SeededRng,
  x0: number,
  z0: number,
  x1: number,
  z1: number,
  wallTop: number
): void {
  const wall = rng.chance(0.5) ? VoxelMaterial.Concrete : VoxelMaterial.Stone;
  const roof = rng.chance(0.5) ? VoxelMaterial.Stone : VoxelMaterial.Sandstone;
  // Walls (2 thick), open interior.
  grid.fillBox(x0, 2, z0, x1, wallTop, z1, wall);
  grid.fillBox(x0 + 2, 2, z0 + 2, x1 - 2, wallTop, z1 - 2, VoxelMaterial.Air);
  // Plinth course.
  for (let x = x0 - 1; x <= x1 + 1; x++) {
    for (let z = z0 - 1; z <= z1 + 1; z++) {
      if (x === x0 - 1 || x === x1 + 1 || z === z0 - 1 || z === z1 + 1) {
        grid.set(x, 2, z, VoxelMaterial.Stone);
      }
    }
  }
  // Gable roof, ridge along X, 2-voxel shell with 1-voxel eaves.
  let k = 0;
  for (let y = wallTop + 1; y < grid.height - 2; y++, k++) {
    const za = z0 - 1 + k;
    const zb = z1 + 1 - k;
    if (za > zb) break;
    for (let x = x0 - 1; x <= x1 + 1; x++) {
      for (let z = za; z <= Math.min(zb, za + 1); z++) grid.set(x, y, z, roof);
      for (let z = Math.max(za, zb - 1); z <= zb; z++) grid.set(x, y, z, roof);
    }
    // Gable end walls.
    for (let z = za + 2; z <= zb - 2; z++) {
      grid.set(x0, y, z, wall);
      grid.set(x0 + 1, y, z, wall);
      grid.set(x1, y, z, wall);
      grid.set(x1 - 1, y, z, wall);
    }
    if (za + 1 >= zb) break;
  }
  // Door on the front (+Z), windows on the front and ends.
  const mx = Math.round((x0 + x1) / 2);
  grid.fillBox(mx - 1, 3, z1 - 1, mx + 1, 7, z1, VoxelMaterial.Air);
  grid.fillBox(mx - 2, 8, z1, mx + 2, 8, z1, VoxelMaterial.Stone); // lintel
  for (const wx of [x0 + 3, x1 - 4]) {
    if (Math.abs(wx - mx) > 3) grid.fillBox(wx, 5, z1 - 1, wx + 1, 6, z1, VoxelMaterial.Air);
  }
  const mz = Math.round((z0 + z1) / 2);
  grid.fillBox(x0, 5, mz - 1, x0 + 1, 6, mz, VoxelMaterial.Air);
  grid.fillBox(x1 - 1, 5, mz - 1, x1, 6, mz, VoxelMaterial.Air);
  grid.fillBox(mx - 1, 5, z0, mx, 6, z0 + 1, VoxelMaterial.Air);
  // Small forge flue on the roof.
  const fx = x0 + 3;
  const fz = z0 + 3;
  for (let y = wallTop + 1; y <= Math.min(grid.height - 3, wallTop + Math.ceil((z1 - z0) / 2) + 3); y++) {
    grid.fillBox(fx, y, fz, fx + 1, y, fz + 1, VoxelMaterial.Stone);
  }
}

function buildStackVariant(rng: SeededRng, armor: ArmorLevel): ArchetypeBuildResult {
  const pal = pickPalette(rng);
  const width = 96;
  const depth = 88;
  const height = 72;
  const grid = createGroundedGrid(width, height, depth);

  const cz = Math.floor(depth / 2) + rng.int(-2, 2);
  const cx = 56 + rng.int(-2, 2);
  const r0 = rng.range(8.2, 9.8);
  const pTop = rng.int(5, 7);
  const yTop = rng.int(62, 66);
  const s = randomStack(rng, pal, cx, cz, pTop + 1, yTop, r0, rng.range(0.55, 0.66));
  s.flue = DIR_NX; // the inlet faces the workshop: the "easy" notch fells it onto the annex
  s.flueHalfW = armor === 'heavy' ? 2 : rng.int(2, 3);
  s.ladder = rng.pick([DIR_PZ, DIR_NZ, DIR_PX] as const);
  s.coreLayers = 2;
  const half = Math.ceil(r0) + rng.int(2, 3);
  const octagonal = rng.chance(0.5);

  const mask = new Set<number>();
  buildPlinth(grid, s, half, octagonal, pal);
  buildShaft(grid, rng, s, pal, armor, mask);

  // Workshop annex on −X, at least 8 voxels clear of the plinth.
  const plinthMinX = cx - half - 1;
  const wx1 = plinthMinX - 1 - rng.int(9, 11);
  const wx0 = Math.max(9, wx1 - rng.int(13, 17));
  const wd = rng.int(11, 14);
  const wz0 = cz - Math.floor(wd / 2) + rng.int(-6, 6);
  const wz1 = wz0 + wd - 1;
  const wallTop = rng.int(9, 11);
  buildWorkshop(grid, rng, wx0, wz0, wx1, wz1, wallTop);

  applyExteriorWeathering(grid, rng, 3, yTop, rng.range(0.03, 0.06));

  let loadZones: Array<[number, number, number]>;
  if (armor === 'heavy') {
    const spines = placeHeavySpines(grid, s, 8, 0, mask, s.y0 + 1);
    loadZones = spineLoadZones(spines, s.y0 + 4, 4);
  } else {
    loadZones = ringLoadZones(s, s.y0 + 4, DIR_NX);
  }

  grid.markAllDirty();
  const roofTop = wallTop + Math.ceil((wz1 - wz0 + 2) / 2) + 4;
  const regions: LevelRegion[] = [
    stackRegion('stack', 'target', 'Smokestack', s, half),
    makeRegion('annex', 'preserve', 'Workshop', [wx0 - 1, 2, wz0 - 1], [wx1 + 1, roofTop, wz1 + 1]),
  ];
  return { grid, loadZones, playerSpawn: frontSpawn(depth), variant: 'stack', armor, regions };
}

// ---------------------------------------------------------------------------------------
// Variant: twin (west stack preserved, east stack targeted, slip-jointed duct)
// ---------------------------------------------------------------------------------------

function buildTwinVariant(rng: SeededRng, armor: ArmorLevel): ArchetypeBuildResult {
  const pal = pickPalette(rng);
  const width = 96;
  const depth = 76;
  const height = 72;
  const grid = createGroundedGrid(width, height, depth);
  const cz = Math.floor(depth / 2);
  const spacing = rng.int(17, 20);
  const wCx = 48 - spacing;
  const eCx = 48 + spacing;

  const pTop = rng.int(4, 6);
  const wTop = rng.int(50, 58);
  const eTop = Math.min(64, Math.max(48, wTop + rng.int(-4, 6)));
  const wr0 = rng.range(6.8, 7.8);
  const er0 = rng.range(6.8, 7.8);
  const west = randomStack(rng, pal, wCx, cz, pTop + 1, wTop, wr0, rng.range(0.6, 0.7));
  const east = randomStack(rng, pal, eCx, cz, pTop + 1, eTop, er0, rng.range(0.6, 0.7));
  east.bandGap = west.bandGap;
  east.bandH = west.bandH;
  west.coreLayers = 0; // cores only on the east (target) stack
  east.coreLayers = 2;
  west.flue = DIR_PZ;
  east.flue = DIR_PZ;
  west.flueHalfW = 2;
  east.flueHalfW = 2;
  west.ladder = DIR_NZ;
  east.ladder = rng.chance(0.5) ? DIR_NZ : DIR_PX;
  const octagonal = rng.chance(0.5);
  const wHalf = Math.ceil(wr0) + 2;
  const eHalf = Math.ceil(er0) + 2;

  const wMask = new Set<number>();
  const eMask = new Set<number>();
  buildPlinth(grid, west, wHalf, octagonal, pal);
  buildPlinth(grid, east, eHalf, octagonal, pal);
  buildShaft(grid, rng, west, pal, armor, wMask);
  buildShaft(grid, rng, east, pal, armor, eMask);

  // West stack: a decorative (non-core) band where the east one carries its amber cores.
  {
    const yc = west.yTop - 7;
    for (let y = yc; y < yc + 2; y++) {
      replaceRingSolid(grid, west.cx, west.cz, y, outerAt(west, y) + 0.01, innerAt(west, y), pal.cap);
    }
  }

  // Raised flue duct at ~55–65 % height. Outer 5×5 tube, 3×3 bore.
  const yd = Math.round(2 + Math.min(wTop, eTop) * rng.range(0.55, 0.62));
  const ductMat = rng.chance(0.5) ? VoxelMaterial.Concrete : VoxelMaterial.Stone;
  // West sleeve (thimble): outer 9×9, bore 7×7, projecting from the west shaft.
  const wro = Math.ceil(outerAt(west, yd + 6));
  const sleeveEnd = wCx + wro + 5;
  grid.fillBox(wCx + Math.floor(innerAt(west, yd)), yd - 2, cz - 4, sleeveEnd, yd + 6, cz + 4, pal.band);
  grid.fillBox(wCx, yd - 1, cz - 3, sleeveEnd, yd + 5, cz + 3, VoxelMaterial.Air);
  for (let y = yd - 2; y <= yd + 6; y++) {
    fillCylinderRing(grid, wCx, cz, y, y, innerAt(west, y), 0, VoxelMaterial.Air);
  }
  // Duct: carried by the east stack, slides 2 voxels into the sleeve with 1 voxel of
  // clearance all round (slip joint) — it never touches the west stack.
  const ductEnd = sleeveEnd - 2;
  const eIn = eCx - Math.floor(innerAt(east, yd));
  grid.fillBox(ductEnd, yd, cz - 2, eIn, yd + 4, cz + 2, ductMat);
  grid.fillBox(ductEnd, yd + 1, cz - 1, eCx, yd + 3, cz + 1, VoxelMaterial.Air);
  // Stiffening ribs around the duct every few voxels (outside the sleeve).
  for (let x = ductEnd + 4; x < eCx - Math.ceil(outerAt(east, yd)) - 1; x += 4) {
    grid.fillBox(x, yd - 1, cz - 3, x, yd + 5, cz + 3, pal.band);
    grid.fillBox(x, yd, cz - 2, x, yd + 4, cz + 2, ductMat);
    grid.fillBox(x, yd + 1, cz - 1, x, yd + 3, cz + 1, VoxelMaterial.Air);
  }
  // Light armor: a steel strap around the duct at the east stack.
  if (armor === 'light') {
    const x = eCx - Math.ceil(outerAt(east, yd)) - 1;
    grid.fillBox(x, yd, cz - 2, x, yd + 4, cz + 2, VoxelMaterial.ArmoredSteel);
    grid.fillBox(x, yd + 1, cz - 1, x, yd + 3, cz + 1, VoxelMaterial.Air);
  }

  applyExteriorWeathering(grid, rng, 3, Math.max(wTop, eTop), rng.range(0.03, 0.06));

  let loadZones: Array<[number, number, number]>;
  if (armor === 'heavy') {
    const off = 0; // the spine that would sit in the flue arch is dropped
    placeHeavySpines(grid, west, 8, off, wMask, west.y0 + 1);
    const spines = placeHeavySpines(grid, east, 8, off, eMask, east.y0 + 1);
    loadZones = spineLoadZones(spines, east.y0 + 4, 4);
  } else {
    loadZones = ringLoadZones(east, east.y0 + 4, DIR_PX);
  }

  grid.markAllDirty();
  const regions: LevelRegion[] = [
    stackRegion('west_stack', 'preserve', 'West Stack', west, wHalf, sleeveEnd),
    stackRegion('east_stack', 'target', 'East Stack', east, eHalf),
  ];
  return { grid, loadZones, playerSpawn: frontSpawn(depth), variant: 'twin', armor, regions };
}

// ---------------------------------------------------------------------------------------
// Variant: kiln (lean-to kiln house + stack on a square base)
// ---------------------------------------------------------------------------------------

function buildKilnVariant(rng: SeededRng, armor: ArmorLevel): ArchetypeBuildResult {
  const pal = pickPalette(rng);
  const width = 92;
  const depth = 72;
  const height = 72;
  const grid = createGroundedGrid(width, height, depth);
  const cz = Math.floor(depth / 2);

  const ph = rng.int(8, 10); // podium half-size
  const pTop = rng.int(17, 21);
  const houseLen = rng.int(22, 28);
  const total = houseLen + 1 + 2 * ph + 1;
  const kx0 = Math.floor((width - total) / 2) - 2;
  const kx1 = kx0 + houseLen - 1;
  const pCx = kx1 + 2 + ph;
  const z0 = cz - ph;
  const z1 = cz + ph;

  const houseWall = pal.style === 'concrete' ? VoxelMaterial.Concrete : rng.chance(0.5) ? VoxelMaterial.Sandstone : VoxelMaterial.Stone;
  const roofMat = rng.chance(0.5) ? VoxelMaterial.Stone : VoxelMaterial.Concrete;
  const podMat = pal.plinth;
  const mask = new Set<number>();

  // --- Square stack base (podium): hollow, 3-thick walls, solid capping slab.
  grid.fillBox(pCx - ph, 2, cz - ph, pCx + ph, pTop, cz + ph, podMat);
  grid.fillBox(pCx - ph + 4, 2, cz - ph + 4, pCx + ph - 4, pTop - 2, cz + ph - 4, VoxelMaterial.Air);
  // Corner quoins in band material.
  for (const [qx, qz] of [
    [pCx - ph, cz - ph],
    [pCx + ph, cz - ph],
    [pCx - ph, cz + ph],
    [pCx + ph, cz + ph],
  ] as const) {
    for (let y = 2; y <= pTop; y += 2) grid.set(qx, y, qz, pal.band);
  }
  // Cornice on the three free faces (never across the settlement joint on −X).
  for (let x = pCx - ph; x <= pCx + ph + 1; x++) {
    grid.set(x, pTop, cz - ph - 1, pal.band);
    grid.set(x, pTop, cz + ph + 1, pal.band);
  }
  for (let z = cz - ph - 1; z <= cz + ph + 1; z++) grid.set(pCx + ph + 1, pTop, z, pal.band);

  // --- Stack shaft on the podium.
  const yTop = rng.int(62, 66);
  const r0 = ph - 0.3;
  const s = randomStack(rng, pal, pCx, cz, pTop + 1, yTop, r0, rng.range(0.56, 0.64));
  s.coreLayers = 2;
  s.ladder = rng.chance(0.5) ? DIR_PX : DIR_NZ;
  fillCylinderRing(grid, pCx, cz, pTop - 1, pTop, innerAt(s, s.y0), 0, VoxelMaterial.Air);
  buildShaft(grid, rng, s, pal, armor, mask);

  // Podium openings: arched clean-out door on the front, flue entrance from the kiln.
  carveArch(
    grid,
    { cx: pCx, cz, dir: DIR_PZ, halfW: 2, yBottom: 2, rectTop: 6, alongMin: ph - 4, alongMax: ph },
    mask,
    pal.band,
    armor === 'light' ? VoxelMaterial.ArmoredSteel : null
  );
  carveArch(
    grid,
    { cx: pCx, cz, dir: DIR_NX, halfW: 2, yBottom: 3, rectTop: 7, alongMin: ph - 4, alongMax: ph },
    mask,
    pal.band,
    null
  );

  // --- Kiln house: lean-to roof rising toward the stack, 3 walls + settlement joint.
  const yHi = pTop - 2;
  const yLo = yHi - rng.int(6, 8);
  const wallTopAt = (x: number): number =>
    Math.round(yLo + ((yHi - yLo) * (x - kx0)) / Math.max(1, kx1 - kx0));
  for (let x = kx0; x <= kx1; x++) {
    const top = wallTopAt(x);
    grid.fillBox(x, 2, z0, x, top, z0 + 1, houseWall);
    grid.fillBox(x, 2, z1 - 1, x, top, z1, houseWall);
    if (x <= kx0 + 1) grid.fillBox(x, 2, z0, x, top, z1, houseWall);
    // Roof slab (1 thick, with a riser where the pitch steps up) and 1-voxel eaves.
    const riser = x < kx1 ? Math.max(top + 1, wallTopAt(x + 1)) : top + 1;
    grid.fillBox(x, top + 1, z0 - 1, x, riser, z1 + 1, roofMat);
  }
  grid.fillBox(kx0 - 1, wallTopAt(kx0) + 1, z0 - 1, kx0 - 1, wallTopAt(kx0) + 1, z1 + 1, roofMat);

  // Firing arches on the front (+Z) with pilasters between them.
  const nArch = houseLen >= 23 ? 3 : 2;
  const archHW = rng.int(1, 2);
  const archRect = Math.min(yLo - 3, rng.int(5, 7));
  const pitch = (houseLen - 2) / nArch;
  for (let i = 0; i < nArch; i++) {
    const ax = Math.round(kx0 + 2 + pitch * (i + 0.5));
    carveArch(
      grid,
      { cx: ax, cz: z1, dir: DIR_PZ, halfW: archHW, yBottom: 2, rectTop: 2 + archRect, alongMin: -1, alongMax: 0 },
      mask,
      pal.band,
      armor === 'light' ? VoxelMaterial.ArmoredSteel : null
    );
    if (i > 0) {
      const px = Math.round(kx0 + 2 + pitch * i);
      grid.fillBox(px, 2, z1 + 1, px, wallTopAt(px) - 1, z1 + 1, pal.band);
    }
  }
  // Back windows and an end door.
  for (let i = 0; i < nArch; i++) {
    const ax = Math.round(kx0 + 2 + pitch * (i + 0.5));
    grid.fillBox(ax - 1, yLo - 4, z0, ax, yLo - 2, z0 + 1, VoxelMaterial.Air);
  }
  grid.fillBox(kx0, 2, cz - 1, kx0 + 1, 7, cz + 1, VoxelMaterial.Air);

  // Ridge cores: amber ridge vents along the high edge of the lean-to, by the stack.
  for (let z = z0; z <= z1; z += 2) {
    grid.set(kx1, yHi + 2, z, VoxelMaterial.Keystone);
  }

  applyExteriorWeathering(grid, rng, 3, yTop, rng.range(0.03, 0.06));

  let loadZones: Array<[number, number, number]>;
  if (armor === 'heavy') {
    // Diagonal spines stand free inside the hollow base; a charge on each of them also
    // takes out the base corner around it.
    placeHeavySpines(grid, s, 8, 0, mask, s.y0 + 1);
    const d = Math.round(ph * KILN_LZ_DIAG);
    loadZones = [
      [pCx + d, 8, cz + d],
      [pCx - d, 8, cz + d],
      [pCx - d, 8, cz - d],
      [pCx + d, 8, cz - d],
    ];
  } else {
    loadZones = [
      [pCx + ph - 1, 8, cz],
      [pCx + 4, 8, cz + ph - 1],
      [pCx, 8, cz - ph + 1],
      [pCx - ph + 1, 8, cz - 4],
    ];
  }

  grid.markAllDirty();
  const regions: LevelRegion[] = [
    makeRegion('stack', 'target', 'Smokestack', [pCx - ph - 1, 2, cz - ph - 1], [pCx + ph + 1, yTop + 4, cz + ph + 1]),
  ];
  return { grid, loadZones, playerSpawn: frontSpawn(depth), variant: 'kiln', armor, regions };
}

// ---------------------------------------------------------------------------------------

export function buildChimneyArchetype(
  rng: SeededRng,
  _modules: Record<string, VoxBinModuleData>,
  options?: ArchetypeBuildOptions
): ArchetypeBuildResult {
  const variant = pickVariant(rng, VARIANTS, options);
  const armor = pickArmor(rng, options, 0.35);
  switch (variant) {
    case 'stack':
      return buildStackVariant(rng, armor);
    case 'twin':
      return buildTwinVariant(rng, armor);
    case 'kiln':
      return buildKilnVariant(rng, armor);
  }
}
