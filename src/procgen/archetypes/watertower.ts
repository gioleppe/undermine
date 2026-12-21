import {
  MATERIALS,
  VoxelMaterial,
  type ArchetypeBuildOptions,
  type ArmorLevel,
  type LevelRegion,
  type SeededRng,
  type VoxBinModuleData,
} from '../../core';
import type { VoxelGrid } from '../../voxel/voxelGrid';
import {
  applyExteriorWeathering,
  clampGridSize,
  createGroundedGrid,
  fillCylinderRing,
  fillHollowBox,
  frontSpawn,
  makeRegion,
  pickArmor,
  pickVariant,
  type ArchetypeBuildResult,
} from './common';

/**
 * WATERTOWER — "top-heavy mass on slender legs".
 *
 * - fourleg:   classic municipal tower. Four (optionally splayed) legs with two tiers of ring
 *              braces and thin rebar X-bracing carry a hollow cylindrical tank with a cone/dome
 *              roof, a railed catwalk and a thin riser. A pump house annex (preserve region)
 *              stands on the −X side, structurally independent.
 * - stem:      "golf ball on a tee": one fat, hollow, flared pedestal carries a spheroid tank
 *              through a conical cup. Notch one side of the pedestal to fell it.
 * - standpipe: a ring of 6–8 slim legs plus a fat central riser under a broad, low tank with a
 *              ring beam. Many supports, chain-reaction friendly.
 *
 * Heavy armor: Armored Steel spines run from y = 2 into the tank inside every primary support.
 * Their cross-section is sized from the mass above the drill reach band, so the tower survives
 * "drill everything" but falls once roughly half of the spines are blasted.
 */

const VARIANTS = ['fourleg', 'stem', 'standpipe'] as const;
type WatertowerVariant = (typeof VARIANTS)[number];

/** Highest layer a player drills from the yard (mirrors solvability.SIM_DRILL_REACH_Y). */
const DRILL_REACH_Y = 22;
/** Stress contribution of one Armored Steel voxel (density 4.5 × strength factor 40). */
const STEEL_VOXEL_STRENGTH = 180;
/** Target steel-only support ratio (rule threshold is 0.08; halving the spines drops below it). */
const STEEL_TARGET_RATIO = 0.118;

type Zone = [number, number, number];

interface Ctx {
  grid: VoxelGrid;
  rng: SeededRng;
  armor: ArmorLevel;
}

// ---------------------------------------------------------------------------------------------
// Local geometry helpers
// ---------------------------------------------------------------------------------------------

function isStructural(m: number): boolean {
  return m !== VoxelMaterial.Air && m !== VoxelMaterial.Bedrock;
}

/** Sets a voxel only if it is currently air (keeps legs / steel intact under braces). */
function setIfAir(grid: VoxelGrid, x: number, y: number, z: number, mat: VoxelMaterial): void {
  if (y < 2) return;
  if (grid.get(x, y, z) === VoxelMaterial.Air) grid.set(x, y, z, mat);
}

/** Face-connected (6-neighbour) voxel line from a to b. */
function line6(
  grid: VoxelGrid,
  a: Zone,
  b: Zone,
  mat: VoxelMaterial,
  airOnly = true
): void {
  const put = (x: number, y: number, z: number): void => {
    if (y < 2) return;
    if (airOnly) setIfAir(grid, x, y, z, mat);
    else grid.set(x, y, z, mat);
  };
  let x = Math.round(a[0]);
  let y = Math.round(a[1]);
  let z = Math.round(a[2]);
  put(x, y, z);
  const steps =
    2 * Math.max(Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1]), Math.abs(b[2] - a[2]), 1);
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const tx = Math.round(a[0] + (b[0] - a[0]) * t);
    const ty = Math.round(a[1] + (b[1] - a[1]) * t);
    const tz = Math.round(a[2] + (b[2] - a[2]) * t);
    while (x !== tx) {
      x += Math.sign(tx - x);
      put(x, y, z);
    }
    while (z !== tz) {
      z += Math.sign(tz - z);
      put(x, y, z);
    }
    while (y !== ty) {
      y += Math.sign(ty - y);
      put(x, y, z);
    }
  }
}

/** Box of `w` voxels centred on `c` (even widths lean to the low side). */
function span(c: number, w: number): [number, number] {
  const lo = Math.round(c) - Math.floor((w - 1) / 2);
  return [lo, lo + w - 1];
}

/**
 * Spheroid shell (x/z radius `rx`, y radius `ry`) of thickness `t`, restricted to
 * yMin..yMax. Interior is NOT carved (call `carveSpheroid`).
 */
function fillSpheroidShell(
  grid: VoxelGrid,
  cx: number,
  cy: number,
  cz: number,
  rx: number,
  ry: number,
  t: number,
  mat: VoxelMaterial,
  yMin: number,
  yMax: number
): void {
  const irx = rx - t;
  const iry = ry - t;
  for (let y = Math.max(2, Math.floor(cy - ry), yMin); y <= Math.min(grid.height - 2, Math.ceil(cy + ry), yMax); y++) {
    const dy = y - cy;
    for (let z = Math.floor(cz - rx); z <= Math.ceil(cz + rx); z++) {
      const dz = z - cz;
      for (let x = Math.floor(cx - rx); x <= Math.ceil(cx + rx); x++) {
        const dx = x - cx;
        const o = (dx * dx + dz * dz) / (rx * rx) + (dy * dy) / (ry * ry);
        if (o > 1) continue;
        const i = (dx * dx + dz * dz) / (irx * irx) + (dy * dy) / (iry * iry);
        if (i > 1) grid.set(x, y, z, mat);
      }
    }
  }
}

/** Carves the spheroid interior (inner radii) to air, sparing Armored Steel. */
function carveSpheroid(
  grid: VoxelGrid,
  cx: number,
  cy: number,
  cz: number,
  irx: number,
  iry: number
): void {
  for (let y = Math.max(2, Math.floor(cy - iry)); y <= Math.ceil(cy + iry); y++) {
    const dy = y - cy;
    for (let z = Math.floor(cz - irx); z <= Math.ceil(cz + irx); z++) {
      const dz = z - cz;
      for (let x = Math.floor(cx - irx); x <= Math.ceil(cx + irx); x++) {
        const dx = x - cx;
        const i = (dx * dx + dz * dz) / (irx * irx) + (dy * dy) / (iry * iry);
        if (i <= 1 && grid.get(x, y, z) !== VoxelMaterial.ArmoredSteel) {
          grid.set(x, y, z, VoxelMaterial.Air);
        }
      }
    }
  }
}

/** Replaces structural voxels inside an annulus layer with `mat`; returns how many changed. */
function paintRing(
  grid: VoxelGrid,
  cx: number,
  cz: number,
  y: number,
  rOut: number,
  rIn: number,
  mat: VoxelMaterial,
  budget = Infinity
): number {
  let n = 0;
  const o2 = rOut * rOut;
  const i2 = rIn * rIn;
  for (let z = Math.floor(cz - rOut); z <= Math.ceil(cz + rOut); z++) {
    for (let x = Math.floor(cx - rOut); x <= Math.ceil(cx + rOut); x++) {
      if (n >= budget) return n;
      const d2 = (x - cx) * (x - cx) + (z - cz) * (z - cz);
      if (d2 > o2 || d2 < i2) continue;
      const m = grid.get(x, y, z);
      if (!isStructural(m) || m === VoxelMaterial.ArmoredSteel || m === mat) continue;
      grid.set(x, y, z, mat);
      n++;
    }
  }
  return n;
}

/** Railing: posts every few voxels around a circle plus a continuous top rail. */
function ringRailing(
  grid: VoxelGrid,
  cx: number,
  cz: number,
  deckY: number,
  r: number,
  mat: VoxelMaterial
): void {
  const posts = Math.max(8, Math.round((2 * Math.PI * r) / 4));
  for (let i = 0; i < posts; i++) {
    const a = (i / posts) * Math.PI * 2;
    const x = Math.round(cx + Math.cos(a) * (r - 1));
    const z = Math.round(cz + Math.sin(a) * (r - 1));
    for (let y = deckY + 1; y <= deckY + 2; y++) grid.set(x, y, z, mat);
  }
  fillCylinderRing(grid, cx, cz, deckY + 3, deckY + 3, r, r - 2, mat);
}

/** Density-weighted mass of every structural voxel with y >= yMin. */
function massFrom(grid: VoxelGrid, yMin: number): number {
  let m = 0;
  for (let y = yMin; y < grid.height; y++) {
    for (let z = 0; z < grid.depth; z++) {
      for (let x = 0; x < grid.width; x++) {
        const mat = grid.get(x, y, z);
        if (isStructural(mat)) m += MATERIALS[mat].density;
      }
    }
  }
  return m;
}

/** Spine cross-sections (w × d), ordered by area. */
const SPINE_SHAPES: ReadonlyArray<[number, number]> = [
  [2, 2],
  [2, 3],
  [3, 3],
  [3, 4],
  [4, 4],
];

/** Smallest spine shape of at least `area` voxels whose sides fit within `maxSide`. */
function pickSpineByArea(area: number, maxSide: number): [number, number] {
  let best: [number, number] = SPINE_SHAPES[0];
  for (const s of SPINE_SHAPES) {
    if (s[0] > maxSide || s[1] > maxSide) break;
    best = s;
    // Accept a shape slightly under the target (ratio >= ~0.104) to avoid overshooting by 1.5x.
    if (s[0] * s[1] >= area * 0.88) break;
  }
  return best;
}

/** Spine shape so that `count` spines alone reach the steel target ratio under `massAbove`. */
function pickSpineShape(massAbove: number, count: number, maxSide: number): [number, number] {
  return pickSpineByArea((STEEL_TARGET_RATIO * massAbove) / (count * STEEL_VOXEL_STRENGTH), maxSide);
}

function armorSteelSlab(
  grid: VoxelGrid,
  x0: number,
  y0: number,
  z0: number,
  x1: number,
  y1: number,
  z1: number
): void {
  for (let y = y0; y <= y1; y++) {
    for (let z = z0; z <= z1; z++) {
      for (let x = x0; x <= x1; x++) setIfAir(grid, x, y, z, VoxelMaterial.ArmoredSteel);
    }
  }
}

function pickMain(rng: SeededRng, stoneChance: number): VoxelMaterial {
  return rng.chance(stoneChance) ? VoxelMaterial.Stone : VoxelMaterial.Concrete;
}

/** Conical (ring per layer) or domed roof above `baseY`. Returns the top layer used. */
function buildRoof(
  ctx: Ctx,
  cx: number,
  cz: number,
  baseY: number,
  r: number,
  style: 'cone' | 'dome' | 'flat',
  mat: VoxelMaterial,
  trim: VoxelMaterial
): number {
  const { grid } = ctx;
  let top = baseY;
  if (style === 'cone') {
    const slope = r > 15 ? 1.8 : 1.4;
    for (let k = 0; ; k++) {
      const rr = r - k * slope;
      const y = baseY + k;
      if (rr < 1.6 || y > grid.height - 6) break;
      fillCylinderRing(grid, cx, cz, y, y, rr, Math.max(0, rr - 2.6), k === 0 ? trim : mat);
      top = y;
    }
  } else if (style === 'dome') {
    const ry = Math.max(4, Math.round(r * 0.45));
    fillSpheroidShell(grid, cx, baseY - 1, cz, r, ry + 1, 2, mat, baseY, baseY + ry + 1);
    fillCylinderRing(grid, cx, cz, baseY, baseY, r, r - 2, trim);
    top = baseY + ry;
  } else {
    // Flat slab roof with a crenellated parapet.
    fillCylinderRing(grid, cx, cz, baseY, baseY + 1, r, 0, mat);
    fillCylinderRing(grid, cx, cz, baseY + 2, baseY + 2, r, r - 1.6, trim);
    const teeth = Math.round((2 * Math.PI * r) / 5);
    for (let i = 0; i < teeth; i++) {
      const a = (i / teeth) * Math.PI * 2;
      const x = Math.round(cx + Math.cos(a) * (r - 0.8));
      const z = Math.round(cz + Math.sin(a) * (r - 0.8));
      grid.set(x, baseY + 3, z, trim);
    }
    top = baseY + 3;
  }
  // Roof hatch / vent and a small rebar mast.
  const hatch = top + 1;
  if (hatch + 4 < grid.height - 1) {
    if (style === 'flat') {
      fillHollowBox(grid, cx - 2, baseY + 2, cz - 2, cx + 2, baseY + 4, cz + 2, 1, trim);
      grid.fillBox(cx - 2, baseY + 5, cz - 2, cx + 2, baseY + 5, cz + 2, mat);
      top = Math.max(top, baseY + 5);
    } else {
      fillCylinderRing(grid, cx, cz, hatch, hatch + 1, 1.6, 0, trim);
      top = hatch + 1;
    }
    if (ctx.rng.chance(0.6)) {
      grid.fillBox(cx, top + 1, cz, cx, Math.min(grid.height - 2, top + 3), cz, VoxelMaterial.Rebar);
      top = Math.min(grid.height - 2, top + 3);
    }
  }
  return top;
}

// ---------------------------------------------------------------------------------------------
// fourleg
// ---------------------------------------------------------------------------------------------

function buildFourleg(ctx: Ctx): Omit<ArchetypeBuildResult, 'variant' | 'armor'> {
  const { rng, armor } = ctx;
  const R = rng.int(12, 15);
  const tankH = rng.int(10, 13);
  const wallT = 2;
  const floorY = rng.int(33, 38);
  const legOff = Math.round((R - 2) / Math.SQRT2);
  const splay = rng.int(1, 3);
  const legMat = pickMain(rng, 0.35);
  const trimMat = legMat === VoxelMaterial.Stone ? VoxelMaterial.Concrete : VoxelMaterial.Stone;
  const tankMat = pickMain(rng, 0.2);
  const roofStyle = rng.pick(['cone', 'cone', 'dome'] as const);
  const deck = rng.chance(0.8);

  // Pump house dimensions (−X side).
  const houseW = rng.int(11, 14);
  const houseD = rng.int(11, 14);
  const houseH = rng.int(8, 10);
  const stubLen = rng.int(2, 4);

  const MAX_LEG_W = 9;
  const legBaseReach = legOff + splay + Math.ceil(MAX_LEG_W / 2) + 3; // incl. footing
  const stubEnd = legBaseReach + 7; // ≥ 6 voxels clear of the legs / footings
  const houseNear = stubEnd + stubLen;
  // Keep the grid within 96 wide (half-width 47 incl. an 8-voxel debris margin).
  const houseFar = Math.min(houseNear + houseW - 1, 38);
  const tankReach = R + 4;
  const halfW = Math.max(houseFar + 9, tankReach + 9);
  const roofAllowance = roofStyle === 'dome' ? Math.round(R * 0.45) + 6 : Math.ceil(R / 1.4) + 6;
  const [width, height, depth] = clampGridSize(
    halfW * 2 + 1,
    floorY + 2 + tankH + roofAllowance + 3,
    tankReach * 2 + 19
  );
  const grid = createGroundedGrid(width, height, depth);
  ctx.grid = grid;
  const cx = Math.floor(width / 2);
  const cz = Math.floor(depth / 2);

  // Tank: floor slab, catwalk, walls, cornice, roof.
  fillCylinderRing(grid, cx, cz, floorY, floorY + 1, R, 0, tankMat);
  if (deck) {
    fillCylinderRing(grid, cx, cz, floorY, floorY, R + 3, R - 1, trimMat);
    ringRailing(grid, cx, cz, floorY, R + 3, VoxelMaterial.Rebar);
  }
  const wallTop = floorY + 1 + tankH;
  fillCylinderRing(grid, cx, cz, floorY + 2, wallTop, R, R - wallT, tankMat);
  // Hoop bands (stone) for texture.
  for (let y = floorY + 4; y < wallTop - 1; y += rng.int(3, 4)) {
    paintRing(grid, cx, cz, y, R + 0.5, R - 1, trimMat);
  }
  fillCylinderRing(grid, cx, cz, wallTop, wallTop, R + 1, R - 2, trimMat);
  const top = buildRoof(ctx, cx, cz, wallTop + 1, R + 1, roofStyle, tankMat, trimMat);

  // Size the legs from the carried mass: steady-state support ratio ~0.135 at the leg roots
  // (rule threshold 0.08) so one cut leg holds and two cut legs topple the tank.
  const carried = massFrom(grid, floorY) * 1.1;
  const legS = MATERIALS[legMat].density * (legMat === VoxelMaterial.Stone ? 9.6 : 8);
  const legD = MATERIALS[legMat].density;
  const rho = 0.135;
  const riserS = 8 * MATERIALS[trimMat].density * 8;
  const legArea = (rho * carried - riserS) / (4 * Math.max(1, legS - rho * (floorY - 5) * legD));
  // Legs are w × w or w × (w + 1) — whichever is the smallest section covering the need.
  let legW = 4;
  let legDz = 4;
  for (let a = 4; a <= MAX_LEG_W; a++) {
    legW = a;
    legDz = a;
    if (a * a >= legArea) break;
    if (a < MAX_LEG_W && a * (a + 1) >= legArea) {
      legDz = a + 1;
      break;
    }
  }

  const legSpan = floorY - 2;
  const offAt = (y: number): number =>
    legOff + Math.round((splay * (floorY - 1 - Math.min(y, floorY - 1))) / legSpan);
  const corners: Array<[number, number]> = [
    [1, 1],
    [-1, 1],
    [-1, -1],
    [1, -1],
  ];
  const legCenter = (i: number, y: number): [number, number] => {
    const o = offAt(y);
    return [cx + corners[i][0] * o, cz + corners[i][1] * o];
  };

  // Footings + legs.
  for (let i = 0; i < 4; i++) {
    const [fx, fz] = legCenter(i, 2);
    const [x0, x1] = span(fx, legW + 4);
    const [z0, z1] = span(fz, legDz + 4);
    grid.fillBox(x0, 2, z0, x1, 3, z1, trimMat);
    grid.fillBox(x0 + 1, 4, z0 + 1, x1 - 1, 4, z1 - 1, trimMat);
    for (let y = 2; y <= floorY - 1; y++) {
      const [lx, lz] = legCenter(i, y);
      const [a0, a1] = span(lx, legW);
      const [b0, b1] = span(lz, legDz);
      grid.fillBox(a0, y, b0, a1, y, b1, legMat);
    }
  }

  // Ring braces (two tiers + the top girder under the floor) and rebar X-bracing per panel.
  const tierA = 2 + Math.round(legSpan * rng.range(0.32, 0.4));
  const tierB = 2 + Math.round(legSpan * rng.range(0.64, 0.72));
  const girderY = floorY - 2;
  const tiers = [tierA, tierB, girderY];
  for (const ty of tiers) {
    const th = ty === girderY ? 1 : rng.int(1, 2);
    for (let i = 0; i < 4; i++) {
      const [ax, az] = legCenter(i, ty);
      const [bx, bz] = legCenter((i + 1) % 4, ty);
      for (let dy = 0; dy <= th; dy++) {
        line6(grid, [ax, ty + dy, az], [bx, ty + dy, bz], trimMat, false);
        // second course on the outer side for a 2-thick beam
        const nx = ax === bx ? Math.sign(ax - cx) : 0;
        const nz = az === bz ? Math.sign(az - cz) : 0;
        line6(grid, [ax + nx, ty + dy, az + nz], [bx + nx, ty + dy, bz + nz], trimMat);
      }
    }
  }
  // The bottom bay stays open (walk-in, and only the legs + riser cross the reach band).
  const panelYs = [tierA, tierB, girderY];
  for (let p = 0; p < panelYs.length - 1; p++) {
    const y0 = panelYs[p] + 2;
    const y1 = panelYs[p + 1] - 1;
    if (y1 - y0 < 4) continue;
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4;
      const [ax0, az0] = legCenter(i, y0);
      const [bx0, bz0] = legCenter(j, y0);
      const [ax1, az1] = legCenter(i, y1);
      const [bx1, bz1] = legCenter(j, y1);
      line6(grid, [ax0, y0, az0], [bx1, y1, bz1], VoxelMaterial.Rebar);
      line6(grid, [bx0, y0, bz0], [ax1, y1, az1], VoxelMaterial.Rebar);
    }
  }

  // Riser pipe + valve housing (Keystone) under the tank floor.
  fillCylinderRing(grid, cx, cz, 2, floorY - 1, 1.8, 1, trimMat);
  fillCylinderRing(grid, cx, cz, 2, 3, 3.2, 0, trimMat);

  // Pump house annex (independent, preserve region).
  const hx1 = cx - houseNear;
  const hx0 = cx - houseFar;
  const hz0 = cz - Math.floor(houseD / 2);
  const hz1 = hz0 + houseD - 1;
  const houseMat = pickMain(rng, 0.5);
  const houseTop = 2 + houseH;
  fillHollowBox(grid, hx0, 2, hz0, hx1, houseTop, hz1, 2, houseMat);
  grid.fillBox(hx0 - 1, houseTop + 1, hz0 - 1, hx1 + 1, houseTop + 1, hz1 + 1, trimMat);
  // Gable roof along X.
  let roofTop = houseTop + 1;
  for (let k = 1; k <= Math.floor(houseD / 2) - 1; k++) {
    if (k > 4) break;
    grid.fillBox(hx0, houseTop + 1 + k, hz0 + k, hx1, houseTop + 1 + k, hz1 - k, houseMat);
    roofTop = houseTop + 1 + k;
  }
  // Door on the +Z (front) face, windows on −X.
  const doorX = Math.round((hx0 + hx1) / 2);
  grid.fillBox(doorX - 1, 2, hz1 - 1, doorX + 1, 6, hz1, VoxelMaterial.Air);
  grid.fillBox(doorX - 2, 7, hz1, doorX + 2, 7, hz1, trimMat);
  grid.fillBox(hx0, 5, hz0 + 3, hx0 + 1, 6, hz1 - 3, VoxelMaterial.Air);
  // Pipe stub through the +X wall towards the tower, with a flange.
  const pipeY = 4;
  for (let x = hx1 + 1; x <= hx1 + stubLen; x++) {
    for (let dy = -1; dy <= 1; dy++) {
      for (let dz = -1; dz <= 1; dz++) {
        if (Math.abs(dy) + Math.abs(dz) === 2) continue;
        grid.set(x, pipeY + dy, cz + dz, VoxelMaterial.Rebar);
      }
    }
  }
  grid.fillBox(hx1 + stubLen, pipeY - 2, cz - 2, hx1 + stubLen, pipeY + 2, cz + 2, trimMat);
  grid.fillBox(hx1 + 1, 2, cz - 1, hx1 + stubLen, 2, cz + 1, trimMat); // pipe saddle

  applyExteriorWeathering(grid, rng, 3, floorY, rng.range(0.04, 0.09));

  // Keystone cores: valve block on top of the riser + an amber band around the tank.
  grid.fillBox(cx - 1, floorY - 3, cz - 1, cx + 1, floorY - 1, cz + 1, VoxelMaterial.Keystone);
  const bandY = floorY + 2 + Math.round(tankH * rng.range(0.35, 0.6));
  paintRing(grid, cx, cz, bandY, R + 0.5, R - 1, VoxelMaterial.Keystone, 150);

  // Armor.
  const zoneY = rng.int(8, 12);
  if (armor === 'heavy') {
    const mass = massFrom(grid, DRILL_REACH_Y + 1);
    const [sw, sd] = pickSpineShape(mass, 4, legW - 2);
    for (let i = 0; i < 4; i++) {
      for (let y = 2; y <= floorY + 1; y++) {
        const [lx, lz] = legCenter(i, Math.min(y, floorY - 1));
        const [a0, a1] = span(lx, sw);
        const [b0, b1] = span(lz, sd);
        grid.fillBox(a0, y, b0, a1, y, b1, VoxelMaterial.ArmoredSteel);
      }
    }
  } else if (armor === 'light') {
    // Bolted steel shoe plates on the outer faces of each leg + a steel cornice band.
    for (let i = 0; i < 4; i++) {
      const [lx, lz] = legCenter(i, 6);
      const [a0, a1] = span(lx, legW);
      const [b0, b1] = span(lz, legDz);
      const sx = corners[i][0] > 0 ? a1 + 1 : a0 - 1;
      const sz = corners[i][1] > 0 ? b1 + 1 : b0 - 1;
      armorSteelSlab(grid, sx, 5, b0, sx, 7, b1);
      armorSteelSlab(grid, a0, 5, sz, a1, 7, sz);
    }
    paintRing(grid, cx, cz, wallTop, R + 1, R - 0.5, VoxelMaterial.ArmoredSteel);
  }

  const loadZones: Zone[] = [];
  for (let i = 0; i < 4; i++) {
    const [lx, lz] = legCenter(i, zoneY);
    loadZones.push([lx, zoneY, lz]);
  }

  const regions: LevelRegion[] = [
    makeRegion('tank', 'target', 'Water Tank', [cx - R - 4, floorY - 3, cz - R - 4], [cx + R + 4, top, cz + R + 4]),
    makeRegion('pumphouse', 'preserve', 'Pump House', [hx0 - 1, 2, hz0 - 1], [hx1 + stubLen, roofTop, hz1 + 1]),
  ];

  grid.markAllDirty();
  return { grid, loadZones, playerSpawn: frontSpawn(depth), regions };
}

// ---------------------------------------------------------------------------------------------
// stem
// ---------------------------------------------------------------------------------------------

function buildStem(ctx: Ctx): Omit<ArchetypeBuildResult, 'variant' | 'armor'> {
  const { rng, armor } = ctx;
  const flareGrow = rng.int(3, 4);
  const flareTop = rng.int(6, 8);
  const cupY = rng.int(28, 33);
  const rx = rng.int(14, 17);
  const ry = rng.int(10, 12);
  const shellT = rng.int(2, 3);
  const coneTopR = Math.max(11, Math.round(rx * rng.range(0.6, 0.7)));
  const joinDepth = Math.floor(ry * Math.sqrt(1 - (coneTopR / rx) ** 2));
  const coneH = rng.int(5, 7);
  const cy = cupY + coneH + joinDepth - 1;
  const stemMat = pickMain(rng, 0.6);
  const trimMat = stemMat === VoxelMaterial.Stone ? VoxelMaterial.Concrete : VoxelMaterial.Stone;
  const tankMat = pickMain(rng, 0.15);
  const fluted = rng.chance(0.55);
  const balcony = rng.chance(0.5);

  // Size the pedestal (outer radius, wall) from the bulb it carries: aim for a support ratio of
  // ~0.155 so a notch through about half of the shaft fells it.
  const dTank = MATERIALS[tankMat].density;
  const dStem = MATERIALS[stemMat].density;
  const sStem = dStem * (stemMat === VoxelMaterial.Stone ? 9.6 : 8);
  const shellVox = (4 / 3) * Math.PI * (rx * rx * ry - (rx - shellT) ** 2 * (ry - shellT));
  let pedestal: [number, number] = [6, 3];
  let bestErr = Infinity;
  for (let R0 = 6; R0 <= 9; R0++) {
    for (let w = 3; w <= 5; w++) {
      const coneTop = coneTopR;
      const coneVox = coneH * Math.PI * (((R0 + coneTop) / 2 + 0.5) ** 2 - ((R0 + coneTop) / 2 - 2.5) ** 2);
      const area = Math.PI * (R0 * R0 - (R0 - w) ** 2);
      const carried = (shellVox + coneVox + Math.PI * rx * 8) * dTank + Math.PI * R0 * R0 * 2 * dStem;
      const ratio = (area * sStem) / (carried + area * (cupY - 8) * dStem);
      const err = Math.abs(ratio - 0.155);
      if (err < bestErr) {
        bestErr = err;
        pedestal = [R0, w];
      }
    }
  }
  const stemR = pedestal[0];
  const innerR = stemR - pedestal[1];
  const flareR = stemR + flareGrow;

  const reach = rx + (balcony ? 3 : 1);
  const [width, height, depth] = clampGridSize(reach * 2 + 19, cy + ry + 9, reach * 2 + 19);
  const grid = createGroundedGrid(width, height, depth);
  ctx.grid = grid;
  const cx = Math.floor(width / 2);
  const cz = Math.floor(depth / 2);

  // Flared base skirt, then the straight hollow shaft.
  for (let y = 2; y <= flareTop; y++) {
    const t = (y - 2) / Math.max(1, flareTop - 2);
    const r = flareR + (stemR - flareR) * t;
    fillCylinderRing(grid, cx, cz, y, y, r, innerR, y <= 3 ? trimMat : stemMat);
  }
  fillCylinderRing(grid, cx, cz, flareTop + 1, cupY, stemR, innerR, stemMat);
  // Decorative string course.
  const courseY = rng.int(flareTop + 3, flareTop + 6);
  paintRing(grid, cx, cz, courseY, stemR + 0.5, stemR - 1, trimMat);
  // Fluting ribs.
  if (fluted) {
    const ribs = rng.pick([6, 8] as const);
    for (let i = 0; i < ribs; i++) {
      const a = (i / ribs) * Math.PI * 2 + Math.PI / ribs;
      const x = Math.round(cx + Math.sin(a) * (stemR + 0.4));
      const z = Math.round(cz + Math.cos(a) * (stemR + 0.4));
      grid.fillBox(x, flareTop, z, x, cupY - 1, z, trimMat);
    }
  }
  // Landing slab capping the shaft.
  fillCylinderRing(grid, cx, cz, cupY, cupY + 1, stemR, 0, trimMat);

  // Conical cup (hollow shell, 3 thick) widening up into the spheroid.
  for (let k = 1; k <= coneH; k++) {
    const r = stemR + ((coneTopR - stemR) * k) / coneH;
    fillCylinderRing(grid, cx, cz, cupY + k, cupY + k, r + 0.5, r - 2.5, tankMat);
  }
  // Spheroid tank.
  fillSpheroidShell(grid, cx, cy, cz, rx, ry, shellT, tankMat, 2, grid.height - 2);
  carveSpheroid(grid, cx, cy, cz, rx - shellT, ry - shellT);
  // Equator girder / balcony.
  if (balcony) {
    fillCylinderRing(grid, cx, cz, cy - 1, cy - 1, rx + 3, rx - 2, trimMat);
    ringRailing(grid, cx, cz, cy - 1, rx + 3, VoxelMaterial.Rebar);
  } else {
    fillCylinderRing(grid, cx, cz, cy - 1, cy, rx + 1, rx - 2, trimMat);
  }
  // Top hatch + mast.
  const capY = cy + ry;
  fillCylinderRing(grid, cx, cz, capY - 1, capY + 1, 2.6, 0, trimMat);
  let top = capY + 1;
  if (rng.chance(0.7)) {
    grid.fillBox(cx, top + 1, cz, cx, Math.min(grid.height - 2, top + 4), cz, VoxelMaterial.Rebar);
    top = Math.min(grid.height - 2, top + 4);
  }

  // Access door through the pedestal on the +Z side, with a stone lintel.
  const doorH = rng.int(4, 5);
  grid.fillBox(cx - 1, 2, cz + innerR - 1, cx + 1, 1 + doorH, cz + flareR + 1, VoxelMaterial.Air);
  for (let z = cz + innerR; z <= cz + flareR + 1; z++) {
    for (let x = cx - 2; x <= cx + 2; x++) {
      if (isStructural(grid.get(x, 2 + doorH, z))) grid.set(x, 2 + doorH, z, trimMat);
    }
  }

  applyExteriorWeathering(grid, rng, 3, cupY, rng.range(0.04, 0.08));

  // Keystone: amber band(s) round the bulb + a valve block on the landing.
  grid.fillBox(cx - 1, cupY + 2, cz - 1, cx + 1, cupY + 3, cz + 1, VoxelMaterial.Keystone);
  let cores = 18;
  const bandY = cy + (balcony ? rng.int(3, 5) : rng.int(2, 4));
  for (let row = 0; row < 3 && cores < 110; row++) {
    const y = bandY + row;
    const dy = y - cy;
    const rr = rx * Math.sqrt(Math.max(0, 1 - (dy * dy) / (ry * ry)));
    cores += paintRing(grid, cx, cz, y, rr + 0.5, rr - 1.2, VoxelMaterial.Keystone, 190 - cores);
  }

  // Armor.
  const zoneY = rng.int(10, 14);
  const zr = stemR - 2;
  if (armor === 'heavy') {
    const mass = massFrom(grid, DRILL_REACH_Y + 1);
    const need = (STEEL_TARGET_RATIO * mass) / (4 * STEEL_VOXEL_STRENGTH);
    const count = Math.min(6, Math.max(4, Math.ceil(need)));
    const spineR = stemR - 1.5;
    for (let i = 0; i < count; i++) {
      // Offset by half a step so no spine runs up through the +Z door.
      const a = ((i + 0.5) / count) * Math.PI * 2;
      const sx = cx + Math.sin(a) * spineR;
      const sz = cz + Math.cos(a) * spineR;
      const [a0, a1] = span(sx, 2);
      const [b0, b1] = span(sz, 2);
      // Up to the inner surface of the bulb at this radius (so it embeds in the shell).
      const r = Math.hypot(sx - cx, sz - cz) + 1;
      const yStop = Math.floor(cy - (ry - shellT) * Math.sqrt(Math.max(0, 1 - (r / (rx - shellT)) ** 2))) + 1;
      grid.fillBox(a0, 2, b0, a1, yStop, b1, VoxelMaterial.ArmoredSteel);
    }
  } else if (armor === 'light') {
    // Steel collar plates on the flare (gaps between them) + a steel hoop under the bulb.
    const plates = 4;
    for (let i = 0; i < plates; i++) {
      const a = ((i + 0.5) / plates) * Math.PI * 2;
      const px = Math.round(cx + Math.sin(a) * (stemR + 0.6));
      const pz = Math.round(cz + Math.cos(a) * (stemR + 0.6));
      armorSteelSlab(grid, px - 1, flareTop + 1, pz - 1, px + 1, flareTop + 3, pz + 1);
    }
    paintRing(grid, cx, cz, cy - 2, rx + 0.5, rx - 1.5, VoxelMaterial.ArmoredSteel);
  }

  const loadZones: Zone[] = [
    [cx, zoneY, cz + zr],
    [cx + zr, zoneY, cz],
    [cx, zoneY, cz - zr],
    [cx - zr, zoneY, cz],
  ];
  const regions: LevelRegion[] = [
    makeRegion('tank', 'target', 'Spheroid Tank', [cx - reach, cupY, cz - reach], [cx + reach, top, cz + reach]),
  ];
  grid.markAllDirty();
  return { grid, loadZones, playerSpawn: frontSpawn(depth), regions };
}

// ---------------------------------------------------------------------------------------------
// standpipe
// ---------------------------------------------------------------------------------------------

function buildStandpipe(ctx: Ctx): Omit<ArchetypeBuildResult, 'variant' | 'armor'> {
  const { rng, armor } = ctx;
  const n = rng.pick([6, 7, 8] as const);
  // Adjacent legs ≤ ~8.5 voxels apart so one breach between two legs takes both.
  const ringR = Math.floor((8.4 * n) / (2 * Math.PI));
  const R = ringR + rng.int(6, 8);
  const floorY = rng.int(24, 30);
  const tankH = rng.int(9, 12);
  const wallT = rng.int(2, 3);
  const riserR = rng.pick([3.6, 4.2] as const);
  const legMat = pickMain(rng, 0.55);
  const trimMat = legMat === VoxelMaterial.Stone ? VoxelMaterial.Concrete : VoxelMaterial.Stone;
  const tankMat = pickMain(rng, 0.2);
  const roofStyle = rng.pick(['cone', 'flat', 'dome'] as const);
  const rot = rng.range(0, Math.PI / n);

  const reach = R + 4;
  const roofAllowance = roofStyle === 'cone' ? Math.ceil(R / 1.8) + 6 : roofStyle === 'dome' ? Math.round(R * 0.45) + 6 : 8;
  const [width, height, depth] = clampGridSize(
    reach * 2 + 19,
    floorY + 2 + tankH + roofAllowance + 3,
    reach * 2 + 19
  );
  const grid = createGroundedGrid(width, height, depth);
  ctx.grid = grid;
  const cx = Math.floor(width / 2);
  const cz = Math.floor(depth / 2);

  const legPos: Array<[number, number]> = [];
  for (let i = 0; i < n; i++) {
    const a = rot + (i / n) * Math.PI * 2;
    legPos.push([Math.round(cx + Math.sin(a) * ringR), Math.round(cz + Math.cos(a) * ringR)]);
  }

  // Tank floor slab.
  fillCylinderRing(grid, cx, cz, floorY, floorY + 1, R, 0, tankMat);
  // Tank wall, hoops, rim.
  const wallTop = floorY + 1 + tankH;
  fillCylinderRing(grid, cx, cz, floorY + 2, wallTop, R, R - wallT, tankMat);
  for (let y = floorY + 3; y < wallTop; y += rng.int(3, 4)) {
    paintRing(grid, cx, cz, y, R + 0.5, R - 1, trimMat);
  }
  fillCylinderRing(grid, cx, cz, wallTop, wallTop, R + 1, R - 2, trimMat);
  const top = buildRoof(ctx, cx, cz, wallTop + 1, R + 1, roofStyle, tankMat, trimMat);

  // Size the legs from the tank they carry (support ratio ~0.15 at the leg roots).
  const carried = massFrom(grid, floorY) * 1.15;
  const legD = MATERIALS[legMat].density;
  const legS = legD * (legMat === VoxelMaterial.Stone ? 9.6 : 8);
  const riserD = MATERIALS[tankMat].density;
  const riserA = Math.PI * (riserR * riserR - 1.6 * 1.6);
  const hLeg = floorY - 5;
  const rho = 0.15;
  const w2 = (rho * (carried + riserA * hLeg * riserD) - riserA * riserD * 8) / (n * Math.max(1, legS - rho * hLeg * legD));
  const legW = Math.max(armor === 'heavy' ? 4 : 3, Math.min(5, Math.ceil(Math.sqrt(Math.max(0, w2)) - 0.25)));

  // Legs with small footings.
  for (const [lx, lz] of legPos) {
    const [a0, a1] = span(lx, legW);
    const [b0, b1] = span(lz, legW);
    grid.fillBox(a0 - 1, 2, b0 - 1, a1 + 1, 3, b1 + 1, trimMat);
    grid.fillBox(a0, 2, b0, a1, floorY - 1, b1, legMat);
  }
  // Fat central riser (hollow pipe) with a flanged foot.
  fillCylinderRing(grid, cx, cz, 2, floorY - 1, riserR, 1.6, tankMat);
  fillCylinderRing(grid, cx, cz, 2, 3, riserR + 1.5, 1.6, trimMat);
  // Mid-height tie ring between neighbouring legs (+ radial struts to the riser).
  const tieY = rng.int(Math.round(floorY * 0.5), Math.round(floorY * 0.62));
  const spokes = rng.chance(0.5);
  for (let i = 0; i < n; i++) {
    const [ax, az] = legPos[i];
    const [bx, bz] = legPos[(i + 1) % n];
    line6(grid, [ax, tieY, az], [bx, tieY, bz], trimMat);
    line6(grid, [ax, tieY + 1, az], [bx, tieY + 1, bz], trimMat);
    if (spokes && i % 2 === 0) line6(grid, [ax, tieY + 1, az], [cx, tieY + 1, cz], VoxelMaterial.Rebar);
  }
  // Ring beam on the leg heads.
  fillCylinderRing(grid, cx, cz, floorY - 3, floorY - 1, ringR + 2.6, ringR - 2.6, trimMat);
  // Haunches: short struts from each leg head out to the tank rim (cantilever look).
  for (let i = 0; i < n; i++) {
    const [lx, lz] = legPos[i];
    const dx = lx - cx;
    const dz = lz - cz;
    const len = Math.hypot(dx, dz) || 1;
    const ox = cx + (dx / len) * (R - 1);
    const oz = cz + (dz / len) * (R - 1);
    line6(grid, [lx, floorY - 5, lz], [ox, floorY - 1, oz], trimMat);
    line6(grid, [lx, floorY - 4, lz], [ox, floorY, oz], trimMat);
  }
  applyExteriorWeathering(grid, rng, 3, floorY, rng.range(0.04, 0.09));

  // Keystone: valve block at the head of the riser + amber band round the tank.
  grid.fillBox(cx - 1, floorY - 3, cz - 1, cx + 1, floorY - 1, cz + 1, VoxelMaterial.Keystone);
  const bandY = floorY + 2 + Math.round(tankH * rng.range(0.3, 0.6));
  paintRing(grid, cx, cz, bandY, R + 0.5, R - 1, VoxelMaterial.Keystone, 160);

  if (armor === 'heavy') {
    const mass = massFrom(grid, DRILL_REACH_Y + 1);
    // Riser gets a fixed 2×2 steel core; 2×2 spines go into evenly spread legs (at least every
    // other one) until the steel alone reaches the target ratio.
    const spineStrength = 4 * STEEL_VOXEL_STRENGTH;
    const legNeed = Math.max(0, STEEL_TARGET_RATIO * 0.9 * mass - spineStrength);
    const k = Math.min(n, Math.max(Math.ceil(n / 2), Math.ceil(legNeed / spineStrength)));
    for (let i = 0; i < n; i++) {
      if (Math.floor(((i + 1) * k) / n) === Math.floor((i * k) / n)) continue;
      const [lx, lz] = legPos[i];
      const [a0, a1] = span(lx, 2);
      const [b0, b1] = span(lz, 2);
      grid.fillBox(a0, 2, b0, a1, floorY + 1, b1, VoxelMaterial.ArmoredSteel);
    }
    grid.fillBox(cx - 1, 2, cz - 1, cx, floorY + 1, cz, VoxelMaterial.ArmoredSteel);
  } else if (armor === 'light') {
    for (let i = 0; i < n; i += 2) {
      const [lx, lz] = legPos[i];
      const [a0, a1] = span(lx, legW + 2);
      const [b0, b1] = span(lz, legW + 2);
      // Collar on three sides only (open on the inner side) so the leg stays drillable.
      armorSteelSlab(grid, a0, 5, b0, a1, 6, b0);
      armorSteelSlab(grid, a0, 5, b1, a1, 6, b1);
      armorSteelSlab(grid, lx < cx ? a0 : a1, 5, b0, lx < cx ? a0 : a1, 6, b1);
    }
    paintRing(grid, cx, cz, wallTop, R + 1, R - 0.5, VoxelMaterial.ArmoredSteel);
  }

  // Load zones: the riser, then one breach point between each pair of neighbouring legs.
  const zoneY = rng.int(8, 12);
  const loadZones: Zone[] = [];
  for (let i = 0; i + 1 < n && loadZones.length < 5; i += 2) {
    const [ax, az] = legPos[i];
    const [bx, bz] = legPos[i + 1];
    loadZones.push([Math.round((ax + bx) / 2), zoneY, Math.round((az + bz) / 2)]);
  }
  if (n % 2 === 1) {
    const [lx, lz] = legPos[n - 1];
    loadZones.push([lx, zoneY, lz]);
  }
  loadZones.splice(Math.min(2, loadZones.length), 0, [cx + Math.round(riserR) - 1, zoneY, cz]);

  const regions: LevelRegion[] = [
    makeRegion('tank', 'target', 'Water Tank', [cx - R - 2, floorY - 3, cz - R - 2], [cx + R + 2, top, cz + R + 2]),
  ];
  grid.markAllDirty();
  return { grid, loadZones, playerSpawn: frontSpawn(depth), regions };
}

// ---------------------------------------------------------------------------------------------

export function buildWatertowerArchetype(
  rng: SeededRng,
  _modules: Record<string, VoxBinModuleData>,
  options?: ArchetypeBuildOptions
): ArchetypeBuildResult {
  const variant: WatertowerVariant = pickVariant(rng, VARIANTS, options);
  const armor = pickArmor(rng, options, 0.35);
  const ctx: Ctx = { grid: undefined as unknown as VoxelGrid, rng, armor };
  const built =
    variant === 'fourleg' ? buildFourleg(ctx) : variant === 'stem' ? buildStem(ctx) : buildStandpipe(ctx);
  return { ...built, variant, armor };
}
