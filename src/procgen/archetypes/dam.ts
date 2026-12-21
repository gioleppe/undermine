import {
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
  clampGridSize,
  createGroundedGrid,
  fillHollowBox,
  frontSpawn,
  makeRegion,
  pickArmor,
  pickVariant,
  type ArchetypeBuildResult,
} from './common';

/**
 * DAM — "a wide wall: find and remove what props it up".
 *
 * Every variant spans most of the grid width along X. The player stands on the dry
 * downstream side (+Z). The main wall never sits on the ground along its whole length:
 * it is carried by a row of discrete props (buttresses, arch bearings, sluice piers),
 * separated by low openings (relief arches, bottom outlets, sluices). Cut enough props
 * and the wall above lets go.
 *
 * - buttress: inclined face slab on 5–7 triangular buttresses, crest walkway, powerhouse
 *             (preserve region) at the downstream toe.
 * - arch:     thin arch, curved in plan (convex upstream), between two stone abutment
 *             blocks, standing on skewback bearings and piers between bottom outlets.
 * - spillway: trapezoidal gravity dam pierced by 3–4 sluices between piers, crest bridge
 *             with a gate house and hoist frames.
 *
 * Armor: `light` adds drill-bypassable steel collars / sluice gates; `heavy` puts a
 * continuous ArmoredSteel spine in every prop (sized from the mass it must carry), so
 * the wall survives drilling the whole reach band but falls once the props are breached.
 */

const VARIANTS = ['buttress', 'arch', 'spillway'] as const;
type DamVariant = (typeof VARIANTS)[number];
type V3 = [number, number, number];

const M = VoxelMaterial;

/** Highest layer the drill reaches in the solvability sim (spines must run past it). */
const REACH_Y = 22;
/** Grid limits / margins. */
const GRID_W = 96;
const X_MIN = 10;
const X_MAX = GRID_W - 11;

interface DamBuild {
  grid: VoxelGrid;
  loadZones: V3[];
  regions: LevelRegion[];
  weatherTop: number;
}

// ---------------------------------------------------------------------------
// Local helpers
// ---------------------------------------------------------------------------

function isMasonry(m: VoxelMaterial): boolean {
  return m === M.Concrete || m === M.Stone;
}

/** Replaces Concrete/Stone with Sandstone inside the box with probability `chance`. */
function softenBox(
  grid: VoxelGrid,
  rng: SeededRng,
  x0: number,
  y0: number,
  z0: number,
  x1: number,
  y1: number,
  z1: number,
  chance: number
): void {
  for (let y = Math.max(2, y0); y <= Math.min(grid.height - 2, y1); y++) {
    for (let z = Math.max(1, z0); z <= Math.min(grid.depth - 2, z1); z++) {
      for (let x = Math.max(1, x0); x <= Math.min(grid.width - 2, x1); x++) {
        if (isMasonry(grid.get(x, y, z)) && rng.chance(chance)) grid.set(x, y, z, M.Sandstone);
      }
    }
  }
}

/** Replaces any solid non-steel voxel in the box with `mat` (keeps air as air). */
function recolorBox(
  grid: VoxelGrid,
  x0: number,
  y0: number,
  z0: number,
  x1: number,
  y1: number,
  z1: number,
  mat: VoxelMaterial
): void {
  for (let y = Math.max(2, y0); y <= Math.min(grid.height - 2, y1); y++) {
    for (let z = Math.max(1, z0); z <= Math.min(grid.depth - 2, z1); z++) {
      for (let x = Math.max(1, x0); x <= Math.min(grid.width - 2, x1); x++) {
        const m = grid.get(x, y, z);
        if (m !== M.Air && m !== M.ArmoredSteel && m !== M.Keystone && m !== M.Bedrock) {
          grid.set(x, y, z, mat);
        }
      }
    }
  }
}

type OpeningStyle = 'round' | 'pointed' | 'flat';

/** Height (above the springline) of an opening's head at column x. */
function openingHead(style: OpeningStyle, x: number, x0: number, x1: number, rise: number): number {
  const half = (x1 - x0) / 2 + 0.5;
  const u = Math.min(1, Math.abs(x - (x0 + x1) / 2) / half);
  if (style === 'flat') return rise;
  if (style === 'pointed') return Math.floor(rise * (1 - u * u * 0.85) * (1 - u * 0.25));
  return Math.floor(rise * Math.sqrt(Math.max(0, 1 - u * u)));
}

/**
 * Carves a through-opening over x0..x1 / z0..z1 from y = 2 to the springline and a head
 * of the given style above it; lines the head with a one-voxel `trim` course (voussoirs /
 * lintel) wherever there is wall above it. Returns the max head height.
 */
function carveOpening(
  grid: VoxelGrid,
  style: OpeningStyle,
  x0: number,
  x1: number,
  z0: number,
  z1: number,
  ySpring: number,
  rise: number,
  trim: VoxelMaterial | null
): number {
  let top = ySpring;
  for (let x = x0; x <= x1; x++) {
    const h = ySpring + openingHead(style, x, x0, x1, rise);
    top = Math.max(top, h);
    grid.fillBox(x, 2, z0, x, h, z1, M.Air);
    if (trim !== null) {
      for (let z = z0; z <= z1; z++) {
        const m = grid.get(x, h + 1, z);
        if (isMasonry(m) || m === M.Sandstone) grid.set(x, h + 1, z, trim);
      }
    }
  }
  return top;
}

/** Density-weighted mass of everything above `yMin` inside the x/z range (heavy spine sizing). */
function massAbove(
  grid: VoxelGrid,
  yMin: number,
  x0: number,
  x1: number,
  z0 = 0,
  z1 = grid.depth - 1
): number {
  const density: Record<number, number> = {
    [M.Sandstone]: 1.6,
    [M.Concrete]: 2.3,
    [M.Stone]: 2.8,
    [M.Rebar]: 3.6,
    [M.Keystone]: 2.4,
    [M.ArmoredSteel]: 4.5,
  };
  let mass = 0;
  for (let y = yMin + 1; y < grid.height; y++) {
    for (let z = Math.max(0, z0); z <= Math.min(grid.depth - 1, z1); z++) {
      for (let x = Math.max(0, x0); x <= Math.min(grid.width - 1, x1); x++) {
        mass += density[grid.get(x, y, z)] ?? 0;
      }
    }
  }
  return mass;
}

/**
 * Picks the spine cross-section (voxels per prop). The spines together are sized to
 * about `target` x (default 1.75) what the wall above the load-zone layer needs: they comfortably hold it
 * once every drillable voxel of the reach band is gone, but once roughly half of them
 * are breached the rest are overloaded and shear. Never weaker than 1.35x the mass
 * above the reach band (drill-proofing).
 */
function spineCells(
  massAboveZones: number,
  massAboveReach: number,
  props: number,
  target = 1.75
): 4 | 6 | 9 {
  const steelStrength = 4.5 * 40; // density * strength factor
  const candidates = [4, 6, 9] as const;
  let best: 4 | 6 | 9 = 4;
  let bestErr = Infinity;
  for (const cells of candidates) {
    const total = props * cells * steelStrength;
    if (total < 0.08 * 1.35 * massAboveReach) continue;
    const err = Math.abs(total / (0.08 * massAboveZones) - target);
    if (err < bestErr) {
      bestErr = err;
      best = cells;
    }
  }
  if (bestErr === Infinity) best = 9;
  return best;
}

/** Fills a vertical ArmoredSteel spine with `cells` voxels centred near (cx, cz). */
function fillSpine(grid: VoxelGrid, cx: number, cz: number, cells: 4 | 6 | 9, y0: number, y1: number): void {
  const [sx, sz] = cells === 4 ? [2, 2] : cells === 6 ? [2, 3] : [3, 3];
  const x0 = cx - Math.floor((sx - 1) / 2);
  const z0 = cz - Math.floor((sz - 1) / 2);
  grid.fillBox(x0, Math.max(2, y0), z0, x0 + sx - 1, y1, z0 + sz - 1, M.ArmoredSteel);
}

/** Average z of the solid voxels in column (x, y) between z0..z1 (load-zone centring). */
function columnMidZ(grid: VoxelGrid, x: number, y: number, z0: number, z1: number): number {
  let sum = 0;
  let n = 0;
  for (let z = z0; z <= z1; z++) {
    if (grid.get(x, y, z) !== M.Air) {
      sum += z;
      n++;
    }
  }
  return n > 0 ? Math.round(sum / n) : Math.round((z0 + z1) / 2);
}

type ParapetStyle = 'solid' | 'crenel' | 'balustrade';

/** A parapet row along X at fixed z on top of a deck whose top layer is `yDeck`. */
function parapetRow(
  grid: VoxelGrid,
  style: ParapetStyle,
  x0: number,
  x1: number,
  z: number,
  yDeck: number,
  mat: VoxelMaterial,
  capMat: VoxelMaterial
): void {
  for (let x = x0; x <= x1; x++) {
    const k = x - x0;
    if (style === 'solid') {
      grid.fillBox(x, yDeck + 1, z, x, yDeck + 2, z, mat);
      if (k % 6 === 0) grid.set(x, yDeck + 3, z, capMat);
    } else if (style === 'crenel') {
      grid.set(x, yDeck + 1, z, mat);
      if (k % 4 < 2) grid.fillBox(x, yDeck + 2, z, x, yDeck + 3, z, capMat);
    } else {
      if (k % 3 === 0 || x === x1) grid.set(x, yDeck + 1, z, mat);
      grid.set(x, yDeck + 2, z, capMat);
    }
  }
}

/** Little lamp standards along the crest (thin, visual). */
function lampPosts(grid: VoxelGrid, xs: number[], z: number, yDeck: number, mat: VoxelMaterial): void {
  for (const x of xs) {
    grid.fillBox(x, yDeck + 1, z, x, yDeck + 4, z, mat);
    grid.set(x, yDeck + 5, z, M.Stone);
  }
}

// ---------------------------------------------------------------------------
// Variant: buttress (slab-and-buttress dam with a powerhouse)
// ---------------------------------------------------------------------------

function buildButtress(rng: SeededRng, armor: ArmorLevel): DamBuild {
  const heavy = armor === 'heavy';
  const light = armor === 'light';
  const n = heavy ? rng.int(5, 6) : rng.int(5, 7);
  const crestY = rng.int(47, 54);
  const incl = rng.range(0.05, 0.12);
  const bt = 4;
  const slabMat = rng.chance(0.65) ? M.Concrete : M.Stone;
  const buttMat = rng.chance(0.55) ? M.Concrete : M.Stone;
  const trimMat = slabMat === M.Concrete ? M.Stone : M.Concrete;
  const depthRatio = rng.range(0.32, 0.37);
  const flare = rng.range(1.5, 1.9);
  const yLz = rng.int(10, 12);
  const openStyle = rng.pick(['round', 'pointed', 'flat'] as const);
  const parapetStyle = rng.pick(['solid', 'crenel', 'balustrade'] as const);
  const valveHouse = rng.chance(0.55);
  const lamps = rng.chance(0.5);
  const phW = rng.int(15, 18);
  const phD = rng.int(10, 12);
  const phH = rng.int(8, 10);
  const phGap = rng.int(7, 9);
  const roofStyle = rng.pick(['gable', 'flat'] as const);

  const zUp = 10;
  const zf = (y: number): number => zUp + Math.round((y - 2) * incl);
  const slabSplit = Math.round(crestY * 0.55);
  const ts = (y: number): number => (y < slabSplit ? 3 : 2);
  const D0 = Math.round((crestY - 2) * depthRatio);
  const zToe = zf(2) + 3 + D0;
  const zTopBack = zf(crestY) + ts(crestY) + 2;
  // Concave (flared) downstream edge: a wide toe on the ground, slim at mid height.
  const zt = (y: number): number => {
    const u = (y - 2) / (crestY - 2);
    const back = zf(y) + ts(y);
    return Math.max(zTopBack, back + Math.max(2, Math.round(D0 * Math.pow(1 - u, flare))));
  };

  const phZ0 = zToe + phGap;
  const [width, height, depth] = clampGridSize(GRID_W, crestY + 14, phZ0 + phD + 10);
  const grid = createGroundedGrid(width, height, depth);

  const bx: number[] = [];
  for (let i = 0; i < n; i++) bx.push(X_MIN + Math.round((i * (X_MAX - X_MIN - bt + 1)) / (n - 1)));

  // Face slab (inclined upstream face) across the full span.
  for (let y = 2; y <= crestY; y++) {
    grid.fillBox(X_MIN, y, zf(y), X_MAX, y, zf(y) + ts(y) - 1, slabMat);
  }
  // Triangular buttresses on the downstream side.
  for (const x0 of bx) {
    for (let y = 2; y <= crestY; y++) {
      grid.fillBox(x0, y, zf(y) + ts(y), x0 + bt - 1, y, zt(y), buttMat);
    }
    // Stone nosing along the sloping downstream edge.
    for (let y = 2; y <= crestY; y++) {
      if ((y - 2) % 4 === 0) grid.fillBox(x0, y, zt(y), x0 + bt - 1, y, zt(y), trimMat);
    }
  }

  // Relief arches through the foot of every bay: the slab only reaches the ground through
  // the buttresses, so each bay hangs on its two neighbouring props.
  const ySpring = yLz + 2;
  let archTop = ySpring;
  for (let i = 0; i < n - 1; i++) {
    const x0 = bx[i] + bt;
    const x1 = bx[i + 1] - 1;
    const rise = Math.min(7, Math.max(3, Math.floor((x1 - x0) / 2)));
    archTop = Math.max(
      archTop,
      carveOpening(grid, openStyle, x0, x1, zf(2) - 1, zf(ySpring + rise + 2) + 3, ySpring, rise, trimMat)
    );
  }
  // Impost course above the arches and a coping course under the crest.
  const bandY = archTop + 3;
  recolorBox(grid, X_MIN, bandY, 0, X_MAX, bandY, depth - 1, trimMat);
  recolorBox(grid, X_MIN, crestY - 3, 0, X_MAX, crestY - 3, depth - 1, trimMat);

  // Soft foundation course in the buttress feet around the load-zone height.
  for (const x0 of bx) {
    softenBox(grid, rng, x0, yLz - 2, 0, x0 + bt - 1, yLz + 2, depth - 1, heavy ? 0.65 : 0.3);
  }

  // Crest walkway deck (cantilevered both sides) with parapets.
  const deckY = crestY + 1;
  const dz0 = zf(crestY) - 1;
  const dz1 = zTopBack + 2;
  grid.fillBox(X_MIN - 1, crestY, dz0, X_MAX + 1, deckY, dz1, M.Concrete);
  parapetRow(grid, 'solid', X_MIN - 1, X_MAX + 1, dz0, deckY, slabMat, trimMat);
  parapetRow(grid, parapetStyle, X_MIN - 1, X_MAX + 1, dz1, deckY, M.Concrete, trimMat);
  if (lamps) {
    lampPosts(
      grid,
      bx.map((x) => x + 1),
      dz1 - 1,
      deckY,
      M.Concrete
    );
  }

  // Keystone crest blocks: amber pylons over the three central buttresses.
  const mid = (X_MIN + X_MAX) / 2;
  const central = [...bx].sort((a, b) => Math.abs(a + bt / 2 - mid) - Math.abs(b + bt / 2 - mid)).slice(0, 3);
  const pz = zf(crestY) + 1;
  for (const x0 of central) {
    grid.fillBox(x0, deckY + 1, pz, x0 + bt - 1, deckY + 4, pz + 2, M.Keystone);
    grid.fillBox(x0, deckY + 5, pz, x0 + bt - 1, deckY + 5, pz + 2, trimMat);
  }

  // Optional valve house on the crest over a bay next to the centre.
  if (valveHouse) {
    const sortedCentral = [...central].sort((a, b) => a - b);
    const bayX0 = sortedCentral[0] + bt + 1;
    const bayX1 = sortedCentral[1] - 2;
    if (bayX1 - bayX0 >= 4) {
      const hz0 = pz + 3;
      const hz1 = Math.min(dz1 - 1, hz0 + 4);
      fillHollowBox(grid, bayX0, deckY + 1, hz0, bayX1, deckY + 5, hz1, 1, M.Concrete);
      grid.fillBox(bayX0 - 1, deckY + 6, hz0 - 1, bayX1 + 1, deckY + 6, hz1 + 1, trimMat);
      const doorX = Math.round((bayX0 + bayX1) / 2);
      grid.fillBox(doorX, deckY + 1, hz1, doorX, deckY + 3, hz1, M.Air);
    }
  }

  // Powerhouse at the downstream toe near the -X end (preserve region).
  const phX0 = X_MIN;
  const phX1 = X_MIN + phW - 1;
  const phZ1 = phZ0 + phD - 1;
  const phTop = 2 + phH - 1;
  fillHollowBox(grid, phX0, 2, phZ0, phX1, phTop, phZ1, 1, M.Concrete);
  grid.fillBox(phX0, 2, phZ0, phX1, 2, phZ1, M.Concrete); // floor slab
  grid.fillBox(phX0 - 1, phTop + 1, phZ0 - 1, phX1 + 1, phTop + 1, phZ1 + 1, trimMat); // eaves
  let roofTop = phTop + 1;
  if (roofStyle === 'gable') {
    for (let k = 1; k <= Math.floor(phD / 2); k++) {
      grid.fillBox(phX0, phTop + 1 + k, phZ0 + k - 1, phX1, phTop + 1 + k, phZ1 - k + 1, M.Stone);
      grid.fillBox(phX0 + 1, phTop + 1 + k, phZ0 + k, phX1 - 1, phTop + 1 + k, phZ1 - k, M.Air);
      roofTop = phTop + 1 + k;
    }
  } else {
    grid.fillBox(phX0, phTop + 2, phZ0, phX1, phTop + 2, phZ1, M.Concrete);
    roofTop = phTop + 2;
  }
  // Pilasters, door, windows.
  for (let x = phX0; x <= phX1; x += 4) grid.fillBox(x, 3, phZ1, x, phTop, phZ1 + 1, trimMat);
  const doorX = phX0 + Math.floor(phW / 2);
  grid.fillBox(doorX - 1, 3, phZ1 - 1, doorX + 1, 7, phZ1 + 1, M.Air);
  for (let x = phX0 + 2; x <= phX1 - 2; x += 4) {
    grid.fillBox(x, phTop - 3, phZ0, x + 1, phTop - 2, phZ0, M.Air);
    if (Math.abs(x - doorX) > 2) grid.fillBox(x, phTop - 3, phZ1, x + 1, phTop - 2, phZ1, M.Air);
  }
  for (let z = phZ0 + 2; z <= phZ1 - 2; z += 3) {
    grid.fillBox(phX0, phTop - 3, z, phX0, phTop - 2, z, M.Air);
    grid.fillBox(phX1, phTop - 3, z, phX1, phTop - 2, z, M.Air);
  }

  // Armor.
  const loadZones: V3[] = [];
  const zones: Array<{ x: number; z: number }> = bx.map((x0) => {
    const zc = Math.round((zf(yLz) + zt(yLz)) / 2);
    return { x: x0 + 2, z: zc };
  });
  if (light) {
    bx.forEach((x0, i) => {
      if (i % 2 === 1) return;
      const yc = rng.int(5, 7);
      for (let y = yc; y <= yc + 1; y++) {
        grid.fillBox(x0, y, zt(y) - 2, x0 + bt - 1, y, zt(y), M.ArmoredSteel);
      }
    });
  }
  if (heavy) {
    const spineTop = Math.min(crestY - 8, REACH_Y + 10);
    const zMax = Math.max(zToe, dz1) + 1;
    const cells = spineCells(
      massAbove(grid, yLz, X_MIN - 1, X_MAX + 1, 0, zMax),
      massAbove(grid, REACH_Y, X_MIN - 1, X_MAX + 1, 0, zMax),
      n,
      1.5 // deep buttress feet keep some concrete after a breach: lighter spines
    );
    for (const zn of zones) {
      // Keep the spine inside the buttress all the way to spineTop.
      const zLo = zf(spineTop) + ts(spineTop) + 1;
      const zHi = zt(spineTop) - 1;
      const cz = Math.max(zLo, Math.min(zHi, zn.z));
      fillSpine(grid, zn.x, cz, cells, 2, spineTop);
    }
  }
  // Load zones: middle buttresses first (they are the ones the C4 plan breaches).
  const order = zones
    .map((zn, i) => ({ zn, i }))
    .sort((a, b) => Math.abs(a.zn.x - mid) - Math.abs(b.zn.x - mid));
  for (const { zn } of order.slice(0, 6)) loadZones.push([zn.x, yLz, zn.z]);

  const regions = [
    makeRegion('dam', 'target', 'Buttress dam', [X_MIN - 1, 2, zf(2) - 1], [X_MAX + 1, deckY + 5, Math.max(zToe, dz1)]),
    makeRegion('powerhouse', 'preserve', 'Powerhouse', [phX0 - 1, 2, phZ0 - 1], [phX1 + 1, roofTop, phZ1 + 1]),
  ];
  return { grid, loadZones, regions, weatherTop: crestY };
}

// ---------------------------------------------------------------------------
// Variant: arch (thin arch dam between stone abutments)
// ---------------------------------------------------------------------------

function buildArch(rng: SeededRng, armor: ArmorLevel): DamBuild {
  const heavy = armor === 'heavy';
  const light = armor === 'light';
  const crestY = rng.int(47, 54);
  const aw = rng.int(9, 11);
  const sag = rng.int(8, 12);
  const tBase = rng.int(6, 7);
  const tCrest = 3;
  const nb = rng.int(5, 6);
  const bw = 6;
  const yLz = rng.int(10, 12);
  const archMat = rng.chance(0.6) ? M.Concrete : M.Stone;
  const trimMat = archMat === M.Concrete ? M.Stone : M.Concrete;
  const outletStyle = rng.pick(['round', 'pointed', 'flat'] as const);
  const parapetStyle = rng.pick(['solid', 'crenel', 'balustrade'] as const);
  const tierH = rng.int(11, 15);
  const capStyle = rng.pick(['crenel', 'hut', 'plain'] as const);
  const lamps = rng.chance(0.6);

  const xa = X_MIN + aw + 1; // first arch column (joint at xa - 1)
  const xb = X_MAX - aw - 1;
  const cx = (xa + xb) / 2;
  const c = (xb - xa) / 2 + 0.5;
  const R = (c * c + sag * sag) / (2 * sag);
  const zCrown = 10;
  const zc = zCrown + R;
  const t = (y: number): number => tCrest + ((tBase - tCrest) * (crestY - y)) / (crestY - 2);
  const dist = (x: number, z: number): number => Math.hypot(x - cx, z - zc);
  const zUpAt = (x: number): number => Math.round(zc - Math.sqrt(Math.max(0, R * R - (x - cx) * (x - cx))));
  const zEnd = zUpAt(xa);
  const zSpanMax = zEnd + tBase + 6;

  const abZ0 = zEnd - 3;
  const abZ1 = zEnd + tBase + 6;
  const [width, height, depth] = clampGridSize(GRID_W, crestY + 14, abZ1 + 12);
  const grid = createGroundedGrid(width, height, depth);

  // The arch ring (radial thickness tapers from tBase at the foot to tCrest at the crest).
  for (let y = 2; y <= crestY - 2; y++) {
    const ty = t(y);
    for (let x = xa; x <= xb; x++) {
      for (let z = zCrown; z <= zSpanMax; z++) {
        if (z >= zc) break;
        const d = dist(x, z);
        if (d <= R + 0.5 && d > R + 0.5 - ty) grid.set(x, y, z, archMat);
      }
    }
  }
  // Crest road on top of the ring, overhanging both faces, with parapets.
  const roadIn = R + 1.5;
  const roadOut = R + 0.5 - tCrest - 3;
  for (let x = xa; x <= xb; x++) {
    for (let z = zCrown - 2; z <= zSpanMax; z++) {
      if (z >= zc) break;
      const d = dist(x, z);
      if (d > roadIn || d <= roadOut) continue;
      grid.fillBox(x, crestY - 1, z, x, crestY, z, M.Concrete);
      const upEdge = d > roadIn - 1;
      const downEdge = d <= roadOut + 1;
      if (upEdge) {
        grid.set(x, crestY + 1, z, trimMat);
        if (parapetStyle !== 'crenel' || (x - xa) % 4 < 2) grid.set(x, crestY + 2, z, trimMat);
      } else if (downEdge) {
        // Continuous base course (a curved edge is only diagonally connected otherwise).
        grid.set(x, crestY + 1, z, M.Concrete);
        if (parapetStyle === 'balustrade') {
          if ((x - xa) % 3 === 0) grid.set(x, crestY + 2, z, trimMat);
        } else if (parapetStyle === 'solid' || (x - xa) % 4 < 2) {
          grid.set(x, crestY + 2, z, trimMat);
        }
      }
    }
  }
  if (lamps) {
    for (let x = xa + 6; x <= xb - 6; x += 10) {
      const z = Math.ceil(zc - Math.sqrt(Math.max(0, (roadOut + 1.4) ** 2 - (x - cx) ** 2)));
      if (grid.get(x, crestY + 1, z) !== M.Air || grid.get(x, crestY, z) === M.Air) continue;
      grid.fillBox(x, crestY + 1, z, x, crestY + 4, z, M.Concrete);
      grid.set(x, crestY + 5, z, M.Stone);
    }
  }
  // Horizontal lift joints in contrasting stone every few layers (pour lines).
  for (let y = 2 + tierH; y < crestY - 4; y += tierH) {
    for (let x = xa; x <= xb; x++) {
      for (let z = zCrown; z <= zSpanMax; z++) {
        if (grid.get(x, y, z) === archMat && (x + z) % 2 === 0) grid.set(x, y, z, trimMat);
      }
    }
  }

  // Bearings: two skewback seats at the abutments + intermediate piers; bottom outlets
  // between them. The ring above only reaches the ground through these bearings.
  const centers: number[] = [];
  for (let i = 0; i < nb; i++) {
    centers.push(Math.round(xa + bw / 2 - 0.5 + (i * (xb - xa - bw + 1)) / (nb - 1)));
  }
  const ySpring = yLz + 2;
  for (let i = 0; i < nb - 1; i++) {
    const x0 = centers[i] + Math.ceil(bw / 2);
    const x1 = centers[i + 1] - Math.floor(bw / 2) - 1;
    if (x1 - x0 < 2) continue;
    const rise = Math.min(5, Math.max(2, Math.floor((x1 - x0) / 2)));
    carveOpening(grid, outletStyle, x0, x1, zCrown - 1, zSpanMax, ySpring, rise, trimMat);
  }
  // Soft seating course in each bearing.
  for (const xcb of centers) {
    softenBox(grid, rng, xcb - 3, yLz - 2, zCrown, xcb + 3, yLz + 2, zSpanMax, 0.3);
  }

  // Keystone cores in the crest crown.
  for (let y = crestY - 5; y <= crestY - 2; y++) {
    for (let x = Math.round(cx) - 5; x <= Math.round(cx) + 5; x++) {
      for (let z = zCrown; z <= zCrown + tBase + 2; z++) {
        if (grid.get(x, y, z) !== M.Air) grid.set(x, y, z, M.Keystone);
      }
    }
  }

  // Abutments: massive (battered, stone-faced) blocks on both flanks, separated from the
  // arch by a contraction joint so the arch only bears on its own skewback seats.
  const abTop = crestY + 1;
  const buildAbutment = (inner: number, outer: number): void => {
    const dir = outer < inner ? -1 : 1;
    for (let y = 2; y <= abTop; y++) {
      const inset = Math.floor((y - 2) / tierH);
      const xo = outer - dir * inset;
      const x0 = Math.min(inner, xo);
      const x1 = Math.max(inner, xo);
      const z0 = abZ0 + inset;
      const z1 = abZ1 - inset;
      if (y >= abTop - 2) grid.fillBox(x0, y, z0, x1, y, z1, M.Stone);
      else fillHollowBox(grid, x0, y, z0, x1, y, z1, 1, M.Stone);
      if ((y - 2) % tierH === tierH - 1 && y < abTop - 2) {
        // Set-back ledge course: a projecting lip of contrasting stone.
        // (Never on the inner face: that would bridge the joint into the arch.)
        const lx0 = dir < 0 ? x0 - 1 : x0;
        const lx1 = dir < 0 ? x1 : x1 + 1;
        fillHollowBox(grid, lx0, y, z0 - 1, lx1, y, z1 + 1, 1, trimMat);
        grid.fillBox(inner, y, z0 - 1, inner, y, z1 + 1, M.Stone);
      }
    }
    const inset = Math.floor((abTop - 2) / tierH);
    const xo = outer - dir * inset;
    const x0 = Math.min(inner, xo);
    const x1 = Math.max(inner, xo);
    const z0 = abZ0 + inset;
    const z1 = abZ1 - inset;
    if (capStyle === 'crenel') {
      for (let x = x0; x <= x1; x++) {
        for (let z = z0; z <= z1; z++) {
          const edge = x === x0 || x === x1 || z === z0 || z === z1;
          if (edge && (x + z) % 3 !== 0) grid.set(x, abTop + 1, z, M.Stone);
        }
      }
    } else if (capStyle === 'hut') {
      const hx0 = x0 + 1;
      const hx1 = x1 - 1;
      const hz0 = z0 + 3;
      const hz1 = Math.min(z1 - 2, hz0 + 5);
      fillHollowBox(grid, hx0, abTop + 1, hz0, hx1, abTop + 4, hz1, 1, M.Concrete);
      grid.fillBox(hx0 - 1, abTop + 5, hz0 - 1, hx1 + 1, abTop + 5, hz1 + 1, trimMat);
      grid.fillBox(Math.round((hx0 + hx1) / 2), abTop + 1, hz1, Math.round((hx0 + hx1) / 2), abTop + 2, hz1, M.Air);
    } else {
      grid.fillBox(x0, abTop + 1, z0, x1, abTop + 1, z0, trimMat);
      grid.fillBox(x0, abTop + 1, z1, x1, abTop + 1, z1, trimMat);
    }
  };
  buildAbutment(xa - 2, X_MIN);
  buildAbutment(xb + 2, X_MAX);

  // Armor.
  const zones = centers.map((xcb) => ({ x: xcb, z: columnMidZ(grid, xcb, yLz, zCrown, zSpanMax) }));
  if (light) {
    for (let i = 0; i < centers.length; i += 2) {
      const xcb = centers[i];
      for (let x = xcb - 3; x <= xcb + 3; x++) {
        for (let z = zCrown; z <= zSpanMax; z++) {
          for (let y = 5; y <= 6; y++) {
            if (grid.get(x, y, z) === M.Air) continue;
            const exposed =
              grid.get(x, y, z - 1) === M.Air || grid.get(x, y, z + 1) === M.Air ||
              grid.get(x - 1, y, z) === M.Air || grid.get(x + 1, y, z) === M.Air;
            if (exposed) grid.set(x, y, z, M.ArmoredSteel);
          }
        }
      }
    }
  }
  if (heavy) {
    const spineTop = Math.min(crestY - 8, REACH_Y + 10);
    const cells = spineCells(massAbove(grid, yLz, xa, xb), massAbove(grid, REACH_Y, xa, xb), nb);
    for (const zn of zones) {
      // Seat the spine in the upstream half of the ring so it stays inside as it thins.
      const zIn = zUpAt(zn.x) + 1;
      fillSpine(grid, zn.x, Math.min(zn.z, zIn + 1), cells, 2, spineTop);
    }
    // Abutment bearings: one spine at each inner corner of both abutment blocks.
    for (const xi of [xa - 3, xb + 3]) {
      fillSpine(grid, xi, abZ0 + 5, 4, 2, abTop);
      fillSpine(grid, xi, abZ1 - 5, 4, 2, abTop);
    }
  }
  const mid = cx;
  const loadZones: V3[] = zones
    .slice()
    .sort((a, b) => Math.abs(a.x - mid) - Math.abs(b.x - mid))
    .slice(0, 6)
    .map((zn) => [zn.x, yLz, zn.z] as V3);

  const regions = [
    makeRegion('dam', 'target', 'Arch dam', [xa, 2, zCrown - 2], [xb, crestY + 2, zSpanMax]),
  ];
  return { grid, loadZones, regions, weatherTop: abTop };
}

// ---------------------------------------------------------------------------
// Variant: spillway (gravity dam with sluices, gate house and hoists)
// ---------------------------------------------------------------------------

function buildSpillway(rng: SeededRng, armor: ArmorLevel): DamBuild {
  const heavy = armor === 'heavy';
  const light = armor === 'light';
  const crestY = rng.int(40, 46);
  const baseD = rng.int(13, 15);
  const topD = rng.int(4, 5);
  const nS = rng.int(3, 4);
  const pw = rng.int(6, 7);
  const yLz = rng.int(9, 11);
  const sluiceTop = yLz + rng.int(4, 6);
  const mainMat = rng.chance(0.6) ? M.Concrete : M.Stone;
  const trimMat = mainMat === M.Concrete ? M.Stone : M.Concrete;
  const seamStep = rng.int(5, 7);
  const parapetStyle = rng.pick(['solid', 'crenel', 'balustrade'] as const);
  const hoistH = rng.int(7, 9);
  const ghRoof = rng.pick(['gable', 'flat'] as const);
  const basinLen = rng.int(7, 9);
  const wallH = rng.int(4, 6);
  const sillH = rng.int(1, 2);
  const nP = nS + 1;

  const zU = 10;
  const zD = (y: number): number =>
    zU + topD - 1 + Math.round(((baseD - topD) * (crestY - y)) / (crestY - 2));
  const deckY = crestY + 1;
  const dz0 = zU - 1;
  const dz1 = zD(crestY) + 3;
  const [width, height, depth] = clampGridSize(GRID_W, deckY + hoistH + 12, zD(2) + 2 + 9 + 10);
  const grid = createGroundedGrid(width, height, depth);

  // Gravity section: vertical upstream face, sloping downstream face.
  for (let y = 2; y <= crestY; y++) grid.fillBox(X_MIN, y, zU, X_MAX, y, zD(y), mainMat);
  // Downstream face steps: stone course every 4 layers on the sloping face.
  for (let y = 4; y < crestY; y += 4) grid.fillBox(X_MIN, y, zD(y), X_MAX, y, zD(y), trimMat);

  // Piers and sluices.
  const px: number[] = [];
  for (let i = 0; i < nP; i++) px.push(X_MIN + Math.round((i * (X_MAX - X_MIN - pw + 1)) / nS));
  const sluices: Array<[number, number]> = [];
  for (let i = 0; i < nS; i++) {
    const x0 = px[i] + pw;
    const x1 = px[i + 1] - 1;
    sluices.push([x0, x1]);
    grid.fillBox(x0, 2, zU - 1, x1, sluiceTop, zD(2) + 1, M.Air);
    // Chamfered head corners + lintel course.
    grid.fillBox(x0, sluiceTop, zU, x0, sluiceTop, zD(sluiceTop), trimMat);
    grid.fillBox(x1, sluiceTop, zU, x1, sluiceTop, zD(sluiceTop), trimMat);
    grid.fillBox(x0, sluiceTop + 1, zU, x1, sluiceTop + 1, zD(sluiceTop + 1), trimMat);
    // Gate slots: recessed grooves in the pier faces near the upstream face.
    grid.fillBox(x0 - 1, 2, zU + 2, x0 - 1, sluiceTop - 1, zU + 2, M.Air);
    grid.fillBox(x1 + 1, 2, zU + 2, x1 + 1, sluiceTop - 1, zU + 2, M.Air);
  }
  // Stilling basin below the sluices: an apron with training walls on the pier lines and
  // an end sill. It stands on its own behind a joint (it must never prop the dam), and the
  // piers themselves stay compact enough for one breach to cut each.
  const apZ0 = zD(2) + 2;
  const apZ1 = apZ0 + basinLen - 1;
  grid.fillBox(X_MIN, 2, apZ0, X_MAX, 2, apZ1, trimMat);
  grid.fillBox(X_MIN, 3, apZ1 - 1, X_MAX, 3 + sillH - 1, apZ1, mainMat);
  for (const x0 of px) {
    for (let z = apZ0; z <= apZ1; z++) {
      const h = Math.max(1, wallH - Math.floor(((z - apZ0) * (wallH - 1)) / basinLen));
      grid.fillBox(x0 + 1, 3, z, x0 + pw - 2, 2 + h, z, mainMat);
    }
  }

  // Soft sandstone seams inside the body, and a weak course in every pier at load height.
  for (let y = sluiceTop + 3; y < crestY - 2; y += seamStep) {
    softenBox(grid, rng, X_MIN + 2, y, zU + 2, X_MAX - 2, y, zD(y) - 2, 0.85);
  }
  for (const x0 of px) softenBox(grid, rng, x0 + 1, yLz - 2, zU + 1, x0 + pw - 2, yLz + 2, zD(yLz) - 1, 0.3);

  // Inspection gallery along the dam axis.
  const galY = sluiceTop + 5;
  const galZ = Math.round((zU + zD(galY + 2)) / 2);
  grid.fillBox(X_MIN + 3, galY, galZ - 1, X_MAX - 3, galY + 2, galZ, M.Air);
  // Gallery portals on the flanks are drill targets visually: small windows.
  for (const x0 of px) {
    const xc = x0 + Math.floor(pw / 2);
    grid.fillBox(xc, galY, galZ + 1, xc, galY + 1, zD(galY) + 1, M.Air);
  }

  // Crest bridge deck with parapets.
  grid.fillBox(X_MIN - 1, deckY, dz0, X_MAX + 1, deckY, dz1, M.Concrete);
  parapetRow(grid, 'solid', X_MIN - 1, X_MAX + 1, dz0, deckY, mainMat, trimMat);
  parapetRow(grid, parapetStyle, X_MIN - 1, X_MAX + 1, dz1, deckY, M.Concrete, trimMat);
  // Corbels under the downstream overhang at every pier.
  for (const x0 of px) grid.fillBox(x0 + 1, crestY - 1, zD(crestY) + 1, x0 + pw - 2, crestY, zD(crestY) + 2, trimMat);

  // Gate house at the middle of the crest.
  const mid = Math.round((X_MIN + X_MAX) / 2);
  const ghX0 = mid - 6;
  const ghX1 = mid + 6;
  const ghZ0 = zU;
  const ghZ1 = Math.min(dz1 - 2, zU + 6);
  const ghTop = deckY + 6;
  fillHollowBox(grid, ghX0, deckY + 1, ghZ0, ghX1, ghTop, ghZ1, 1, mainMat);
  grid.fillBox(ghX0 - 1, ghTop + 1, ghZ0 - 1, ghX1 + 1, ghTop + 1, ghZ1 + 1, trimMat);
  if (ghRoof === 'gable') {
    for (let k = 1; k <= 3; k++) {
      grid.fillBox(ghX0 - 1 + k, ghTop + 1 + k, ghZ0, ghX1 + 1 - k, ghTop + 1 + k, ghZ1, M.Stone);
    }
  }
  for (let x = ghX0 + 2; x <= ghX1 - 2; x += 3) grid.fillBox(x, deckY + 3, ghZ1, x, deckY + 4, ghZ1, M.Air);
  grid.fillBox(ghX0, deckY + 1, ghZ0 + 2, ghX0, deckY + 3, ghZ0 + 3, M.Air);
  grid.fillBox(ghX1, deckY + 1, ghZ0 + 2, ghX1, deckY + 3, ghZ0 + 3, M.Air);
  // Winch machinery core inside the gate house.
  grid.fillBox(mid - 3, deckY + 1, ghZ0 + 2, mid + 3, deckY + 3, ghZ0 + 4, M.Keystone);

  // Thin hoist frames over the sluices not covered by the gate house.
  for (const [x0, x1] of sluices) {
    if (x1 >= ghX0 - 1 && x0 <= ghX1 + 1) continue;
    const hz = zU + 1;
    const top = deckY + hoistH;
    grid.fillBox(x0 - 1, deckY + 1, hz, x0 - 1, top, hz, M.Concrete);
    grid.fillBox(x1 + 1, deckY + 1, hz, x1 + 1, top, hz, M.Concrete);
    grid.fillBox(x0 - 1, top, hz, x1 + 1, top, hz + 1, trimMat);
    const xc = Math.round((x0 + x1) / 2);
    grid.fillBox(xc - 1, top + 1, hz, xc + 1, top + 2, hz + 1, M.Keystone);
  }

  // Armor.
  const zones = px.map((x0) => ({ x: x0 + Math.floor(pw / 2), z: Math.round((zU + zD(yLz)) / 2) }));
  if (light) {
    // Raised steel sluice gates hanging in their slots + steel cutwater plates.
    for (const [x0, x1] of sluices) {
      grid.fillBox(x0 - 1, sluiceTop - 3, zU + 2, x1 + 1, sluiceTop - 1, zU + 2, M.ArmoredSteel);
    }
    for (let i = 0; i < px.length; i += 2) {
      grid.fillBox(px[i], 4, zD(4), px[i] + pw - 1, 5, zD(4), M.ArmoredSteel);
    }
  }
  if (heavy) {
    const spineTop = Math.min(crestY - 6, REACH_Y + 10);
    const cells = spineCells(
      massAbove(grid, yLz, X_MIN - 1, X_MAX + 1),
      massAbove(grid, REACH_Y, X_MIN - 1, X_MAX + 1),
      nP
    );
    for (const zn of zones) fillSpine(grid, zn.x, zn.z, cells, 2, spineTop);
  }
  const loadZones: V3[] = zones
    .slice()
    .sort((a, b) => Math.abs(a.x - mid) - Math.abs(b.x - mid))
    .slice(0, 6)
    .map((zn) => [zn.x, yLz, zn.z] as V3);

  const regions = [
    makeRegion('dam', 'target', 'Spillway dam', [X_MIN - 1, 2, zU - 1], [X_MAX + 1, deckY + hoistH + 2, dz1]),
  ];
  return { grid, loadZones, regions, weatherTop: crestY };
}

// ---------------------------------------------------------------------------

export function buildDamArchetype(
  rng: SeededRng,
  _modules: Record<string, VoxBinModuleData>,
  options?: ArchetypeBuildOptions
): ArchetypeBuildResult {
  const variant: DamVariant = pickVariant(rng, VARIANTS, options);
  const armor = pickArmor(rng, options, 0.4);

  const built =
    variant === 'buttress'
      ? buildButtress(rng, armor)
      : variant === 'arch'
        ? buildArch(rng, armor)
        : buildSpillway(rng, armor);

  applyExteriorWeathering(built.grid, rng, 3, built.weatherTop, rng.range(0.04, 0.09));
  built.grid.markAllDirty();

  return {
    grid: built.grid,
    loadZones: built.loadZones,
    playerSpawn: frontSpawn(built.grid.depth),
    variant,
    armor,
    regions: built.regions,
  };
}
