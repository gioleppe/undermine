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
  frontSpawn,
  makeRegion,
  pickArmor,
  pickVariant,
  replaceMaterialInBox,
  type ArchetypeBuildResult,
} from './common';

/**
 * COOLER — power-plant cooling towers.
 *
 * - `hyperboloid`: natural-draft tower. A thin hyperboloid shell (wide base, throat at ~70% height,
 *   flared rim) sits on a lintel ring beam carried by a ring of diagonal V / A leg pairs.
 *   Load path: shell → lintel → legs → footing ring. Cut enough legs and the whole shell drops.
 * - `twin`: two smaller natural-draft towers on the X axis linked by a light pipe gantry. Tower A
 *   (+X) is the contract target, tower B (−X) must survive. The gantry is anchored to tower A and
 *   rests on its own trestle; it ends at an expansion joint short of tower B, so A cannot hang on B.
 * - `forced`: mechanical-draft cell block. 3–4 louvred cells in a row on a raised floor carried by
 *   column stilts, with a fan stack + fan hub per cell on the roof deck.
 *
 * Heavy armor: ArmoredSteel 2×2 spines inside a subset of the legs / stilts (every 2nd or 3rd leg
 * pair, every other stilt), running from the bedrock up past the drill reach band into the carried
 * mass. Spines alone carry the structure once all concrete in reach is drilled away; the remaining
 * plain legs are deliberately too slender to carry it on their own, so breaching the armored
 * supports with C4 (one charge per armored pair / stilt, the load zones) brings it down.
 */

type CoolerVariant = 'hyperboloid' | 'twin' | 'forced';
type Vec3 = [number, number, number];

const VARIANTS: readonly CoolerVariant[] = ['hyperboloid', 'twin', 'forced'];
const LIGHT_CHANCE = 0.35;

/** Mirrors SUPPORT_RATIO_MIN / the stress model (connectivity.ts). */
const RATIO_MIN = 0.08;
/** Highest layer the drill can reach from the yard (solvability.ts). */
const DRILL_REACH_Y = 22;
const CONCRETE_STRENGTH = MATERIALS[VoxelMaterial.Concrete].density * 8.0;
const STEEL_STRENGTH = MATERIALS[VoxelMaterial.ArmoredSteel].density * 40.0;
/** Cross-section of one 2×2 steel spine. */
const SPINE_STRENGTH = 4 * STEEL_STRENGTH;
/** Intact concrete supports carry ~2.1× the load they need (none / light). */
const PLAIN_MARGIN = 2.1;
/** Heavy: steel spines alone carry the mass above the reach band with this ratio. */
const HEAVY_STEEL_RATIO = 0.105;
/** Heavy: what the plain (un-armored) supports may carry at most — well below RATIO_MIN. */
const HEAVY_PLAIN_RATIO = 0.042;

const RHO_OPTIONS = [1.5, 2, 2.3, 2.9, 3.2] as const;
const SPINE_OFFSETS: ReadonlyArray<[number, number]> = [
  [0, 0],
  [1, 0],
  [0, 1],
  [1, 1],
];
const BLADE_OFFSETS: ReadonlyArray<[number, number]> = [
  [0, 0],
  [1, 0],
];

// ---------------------------------------------------------------------------------------------
// Local helpers
// ---------------------------------------------------------------------------------------------

function discOffsets(rho: number): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  const r = Math.ceil(rho);
  const r2 = rho * rho + 1e-6;
  for (let dz = -r; dz <= r; dz++) {
    for (let dx = -r; dx <= r; dx++) {
      if (dx * dx + dz * dz <= r2) out.push([dx, dz]);
    }
  }
  return out;
}

function discArea(rho: number): number {
  return discOffsets(rho).length;
}

/** Density-weighted mass of every structural voxel inside the inclusive box. */
function massInBox(
  grid: VoxelGrid,
  x0: number,
  y0: number,
  z0: number,
  x1: number,
  y1: number,
  z1: number
): number {
  let m = 0;
  for (let y = Math.max(2, y0); y <= Math.min(grid.height - 1, y1); y++) {
    for (let z = Math.max(0, z0); z <= Math.min(grid.depth - 1, z1); z++) {
      for (let x = Math.max(0, x0); x <= Math.min(grid.width - 1, x1); x++) {
        const mat = grid.get(x, y, z);
        if (mat === VoxelMaterial.Air || mat === VoxelMaterial.Bedrock) continue;
        m += MATERIALS[mat].density;
      }
    }
  }
  return m;
}

/** Stamps `offsets` at every integer point of the segment a→b in layer y (keeps paths 6-connected). */
function strokeLayer(
  grid: VoxelGrid,
  ax: number,
  az: number,
  bx: number,
  bz: number,
  y: number,
  offsets: ReadonlyArray<[number, number]>,
  mat: VoxelMaterial
): void {
  const steps = Math.max(Math.abs(bx - ax), Math.abs(bz - az));
  for (let i = 0; i <= steps; i++) {
    const t = steps === 0 ? 0 : i / steps;
    const px = Math.round(ax + (bx - ax) * t);
    const pz = Math.round(az + (bz - az) * t);
    for (const [dx, dz] of offsets) grid.set(px + dx, y, pz + dz, mat);
  }
}

/** Sets voxels only where the grid is currently Air. */
function fillAir(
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
    for (let z = z0; z <= z1; z++) {
      for (let x = x0; x <= x1; x++) {
        if (grid.get(x, y, z) === VoxelMaterial.Air) grid.set(x, y, z, mat);
      }
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Natural-draft tower (used by `hyperboloid` and `twin`)
// ---------------------------------------------------------------------------------------------

interface TowerSpec {
  cx: number;
  cz: number;
  /** Legs occupy y = 2..legTop; the lintel ring beam starts at legTop + 1. */
  legTop: number;
  rLintel: number;
  /** Extra radius of the leg feet (legs lean outward towards the ground). */
  lean: number;
  rThroat: number;
  yThroat: number;
  yTop: number;
  thickness: number;
  legStyle: 'V' | 'A';
  spreadExtra: number;
  shellMat: VoxelMaterial;
  trimMat: VoxelMaterial;
  stripes: number;
  stiffRings: number;
  cores: { mode: 'rim' | 'throat'; count: number; angle: number } | null;
  riser: boolean;
  basin: boolean;
  /** Largest leg radius allowed (keeps the footprint inside the grid margins). */
  maxRho: number;
  phase: number;
  /** Prefer armoring every 3rd (true) or every 2nd (false) leg pair. */
  sparseArmor: boolean;
  rhoStartIndex: number;
}

interface TowerInfo {
  zones: Vec3[];
  pairs: number;
  armoredPairs: number;
  footprint: number;
  profile: (y: number) => number;
}

/** Outer radius (from the tower axis) reached by the pad / basin of a tower spec. */
function towerFootprint(spec: Pick<TowerSpec, 'rLintel' | 'lean' | 'maxRho' | 'basin'>): number {
  return spec.rLintel + spec.lean + spec.maxRho + (spec.basin ? 5 : 1.5);
}

interface LegLayout {
  pairs: number;
  /** Armor every k-th pair (0 = no armored pairs). */
  k: number;
  rhoPlain: number;
  rhoArmored: number;
  delta: number;
}

function buildTower(
  grid: VoxelGrid,
  spec: TowerSpec,
  armor: ArmorLevel,
  rng: SeededRng
): TowerInfo {
  const { cx, cz, legTop } = spec;
  const y0 = legTop + 1;
  const kRatio = spec.rLintel / spec.rThroat;
  const b = (spec.yThroat - y0) / Math.sqrt(kRatio * kRatio - 1);
  const profile = (y: number): number =>
    spec.rThroat * Math.sqrt(1 + ((y - spec.yThroat) / b) ** 2);
  const stripeMat =
    spec.shellMat === VoxelMaterial.Concrete ? VoxelMaterial.Stone : VoxelMaterial.Concrete;
  const R = Math.ceil(towerFootprint(spec)) + 1;

  // --- Shell -------------------------------------------------------------------------------
  const rl = profile(y0);
  // Lintel ring beam: the shell's "foot" that collects the leg loads.
  fillCylinderRing(grid, cx, cz, y0, y0 + 1, rl + 2.4, rl - 2.4, spec.trimMat);
  for (let y = y0 + 2; y <= spec.yTop; y++) {
    const rr = profile(y);
    const t = y < y0 + 6 ? spec.thickness + 1 : spec.thickness;
    fillCylinderRing(grid, cx, cz, y, y, rr + t / 2, rr - t / 2, spec.shellMat);
  }
  // Stiffening rings below the throat.
  for (let i = 1; i <= spec.stiffRings; i++) {
    const y = Math.round(y0 + ((spec.yThroat - y0) * i) / (spec.stiffRings + 1));
    const rr = profile(y);
    fillCylinderRing(grid, cx, cz, y, y, rr + 1.9, rr - 1, spec.trimMat);
  }
  // Throat ring.
  const rt = profile(spec.yThroat);
  fillCylinderRing(grid, cx, cz, spec.yThroat, spec.yThroat + 1, rt + 2, rt - 1, spec.trimMat);
  // Painted aviation stripes below the rim.
  for (let i = 0; i < spec.stripes; i++) {
    const ys = spec.yTop - 4 - i * 5;
    replaceMaterialInBox(grid, cx - R, ys, cz - R, cx + R, ys + 1, cz + R, spec.shellMat, stripeMat);
  }
  // Flared stiffening rim.
  const rTop = profile(spec.yTop);
  fillCylinderRing(grid, cx, cz, spec.yTop - 1, spec.yTop, rTop + 2.6, rTop - 1.2, spec.trimMat);

  // Keystone cores: amber blocks set into the rim or the throat ring.
  if (spec.cores) {
    const yc = spec.cores.mode === 'rim' ? spec.yTop - 1 : spec.yThroat;
    const rr = profile(yc) + 0.5;
    for (let i = 0; i < spec.cores.count; i++) {
      const phi = spec.cores.angle + (2 * Math.PI * i) / spec.cores.count;
      const px = Math.round(cx + rr * Math.cos(phi));
      const pz = Math.round(cz + rr * Math.sin(phi));
      grid.fillBox(px - 1, yc - 1, pz - 1, px + 1, yc + 1, pz + 1, VoxelMaterial.Keystone);
    }
  }

  // --- Carried mass ------------------------------------------------------------------------
  const top = grid.height - 1;
  const massCarried = massInBox(grid, cx - R, y0, cz - R, cx + R, top, cz + R);
  const massUp = massInBox(grid, cx - R, DRILL_REACH_Y + 1, cz - R, cx + R, top, cz + R);

  // --- Leg layout --------------------------------------------------------------------------
  const Rt = rl;
  const Rb = rl + spec.lean;
  const spreadR = spec.legStyle === 'V' ? Rb : Rt; // radius where a pair is spread
  const pinchR = spec.legStyle === 'V' ? Rt : Rb; // radius where a pair nearly meets

  const tryLayout = (pairs: number, rhoPlain: number, rhoArmored: number, k: number): LegLayout | null => {
    const rhoMax = Math.max(rhoPlain, k > 0 ? rhoArmored : 0);
    const s = rhoMax + 0.6;
    const spreadArc = (2 * Math.PI * spreadR) / pairs;
    const pinchArc = (2 * Math.PI * pinchR) / pairs;
    if (pinchArc - 2 * s < 2 * rhoMax + 2) return null;
    const deltaMax = (spreadArc - 2 * rhoMax - 2) / 2;
    const delta = Math.min(deltaMax, s + spec.spreadExtra);
    if (delta < s + 1) return null;
    return { pairs, k, rhoPlain, rhoArmored, delta };
  };

  const rhoList = RHO_OPTIONS.filter((r) => r <= spec.maxRho + 1e-6);
  let layout: LegLayout | null = null;
  let armoredPairs = 0;
  let spinesPerPair = 2;
  if (armor === 'heavy') {
    // One spine per armored pair when that is enough, otherwise both legs of the pair.
    const steelNeed = HEAVY_STEEL_RATIO * massUp;
    const single = Math.ceil(steelNeed / SPINE_STRENGTH);
    spinesPerPair = single <= 5 ? 1 : 2;
    const P = Math.max(3, Math.min(5, Math.ceil(steelNeed / (spinesPerPair * SPINE_STRENGTH))));
    const budget = (HEAVY_PLAIN_RATIO * massCarried) / CONCRETE_STRENGTH;
    const ks = spec.sparseArmor ? [3, 2] : [2, 3];
    outer: for (const k of ks) {
      for (const rhoP of [1.5, 1]) {
        const pairs = k * P;
        const plainLegs = 2 * (pairs - P);
        if (plainLegs * discArea(rhoP) > budget) continue;
        layout = tryLayout(pairs, rhoP, 2, k);
        if (layout) break outer;
      }
    }
    if (!layout) layout = tryLayout(P, 1, 2, 1) ?? { pairs: P, k: 1, rhoPlain: 1, rhoArmored: 2, delta: 4 };
    armoredPairs = P;
  } else {
    const need = (PLAIN_MARGIN * RATIO_MIN * massCarried) / CONCRETE_STRENGTH;
    const start = Math.min(spec.rhoStartIndex, rhoList.length - 1);
    const order = [...rhoList.slice(start), ...rhoList.slice(0, start).reverse()];
    for (const rho of order) {
      const pairs = Math.max(4, Math.ceil(need / (2 * discArea(rho))));
      layout = tryLayout(pairs, rho, rho, 0);
      if (layout) break;
    }
    if (!layout) {
      const rho = rhoList[rhoList.length - 1];
      const pairs = Math.max(4, Math.ceil(need / (2 * discArea(rho))));
      layout = { pairs, k: 0, rhoPlain: rho, rhoArmored: rho, delta: rho + 1 };
    }
  }

  // --- Legs, spines, collars ----------------------------------------------------------------
  const zones: Vec3[] = [];
  const legSpan = legTop - 2;
  const legXZ = (thB: number, thT: number, y: number): [number, number] => {
    const t = (y - 2) / legSpan;
    const th = thB + (thT - thB) * t;
    const r = Rb + (Rt - Rb) * t;
    return [Math.round(cx + r * Math.cos(th)), Math.round(cz + r * Math.sin(th))];
  };
  const pairCentre = (phi: number, y: number): Vec3 => {
    const t = (y - 2) / legSpan;
    const r = Rb + (Rt - Rb) * t;
    return [Math.round(cx + r * Math.cos(phi)), y, Math.round(cz + r * Math.sin(phi))];
  };
  const collarY = rng.int(4, 6);

  for (let i = 0; i < layout.pairs; i++) {
    const phi = spec.phase + (2 * Math.PI * i) / layout.pairs;
    const armored = layout.k > 0 && i % layout.k === 0;
    const rho = armored ? layout.rhoArmored : layout.rhoPlain;
    const s = rho + 0.6;
    for (const side of [-1, 1]) {
      const spined = armored && (spinesPerPair === 2 || side === 1);
      // Spined legs are visibly fatter (steel core + concrete jacket); the rest stay slender.
      const disc = discOffsets(spined ? layout.rhoArmored : layout.rhoPlain);
      const thB =
        phi + (side * (spec.legStyle === 'V' ? layout.delta : s)) / Rb;
      const thT =
        phi + (side * (spec.legStyle === 'V' ? s : layout.delta)) / Rt;
      let prev: [number, number] | null = null;
      for (let y = 2; y <= legTop; y++) {
        const cur = legXZ(thB, thT, y);
        const p = prev ?? cur;
        strokeLayer(grid, p[0], p[1], cur[0], cur[1], y, disc, VoxelMaterial.Concrete);
        prev = cur;
      }
      if (spined) {
        // Continuous 2×2 steel spine: footing → leg → lintel → shell, past the drill reach band.
        prev = null;
        for (let y = 2; y <= DRILL_REACH_Y + 5; y++) {
          let cur: [number, number];
          if (y <= legTop) {
            cur = legXZ(thB, thT, y);
          } else {
            const rr = profile(y);
            cur = [Math.round(cx + rr * Math.cos(thT)), Math.round(cz + rr * Math.sin(thT))];
          }
          const p = prev ?? cur;
          strokeLayer(grid, p[0], p[1], cur[0], cur[1], y, SPINE_OFFSETS, VoxelMaterial.ArmoredSteel);
          prev = cur;
        }
      }
      if (armor === 'light' && i % 3 === 0) {
        // Bolted steel collar around the leg: the drill simply goes above or below it.
        const ring = discOffsets(rho + 1.2).filter(([dx, dz]) => dx * dx + dz * dz > rho * rho + 1e-6);
        for (let y = collarY; y <= collarY + 1; y++) {
          const [px, pz] = legXZ(thB, thT, y);
          for (const [dx, dz] of ring) {
            if (grid.get(px + dx, y, pz + dz) === VoxelMaterial.Air) {
              grid.set(px + dx, y, pz + dz, VoxelMaterial.ArmoredSteel);
            }
          }
        }
      }
    }
    if (armored) {
      zones.push(pairCentre(phi, spec.legStyle === 'V' ? legTop - 3 : 5));
    }
  }
  if (zones.length === 0) {
    const nz = Math.min(layout.pairs, rng.int(4, 6));
    const used = new Set<number>();
    for (let j = 0; j < nz; j++) {
      const i = Math.round((j * layout.pairs) / nz) % layout.pairs;
      if (used.has(i)) continue;
      used.add(i);
      const phi = spec.phase + (2 * Math.PI * i) / layout.pairs;
      zones.push(pairCentre(phi, Math.round((2 + legTop) / 2)));
    }
  }

  // --- Footing ring, pond basin, hot-water riser --------------------------------------------
  const rhoMax = Math.max(layout.rhoPlain, layout.rhoArmored);
  fillAirRing(grid, cx, cz, 2, 3, Rb + rhoMax + 1.5, Rt - rhoMax - 1.5, VoxelMaterial.Concrete);
  if (spec.basin) {
    const rOut = Rb + spec.maxRho + 5;
    fillCylinderRing(grid, cx, cz, 2, 4, rOut, rOut - 1.3, spec.trimMat);
  }
  if (spec.riser) {
    const yr = y0 + 2;
    fillCylinderRing(grid, cx, cz, 2, yr, 2.6, 1.2, VoxelMaterial.Concrete);
    const reach = Math.floor(profile(yr) - spec.thickness / 2 - 4);
    grid.fillBox(cx + 2, yr, cz, cx + reach, yr, cz, VoxelMaterial.Concrete);
    grid.fillBox(cx - reach, yr, cz, cx - 2, yr, cz, VoxelMaterial.Concrete);
    grid.fillBox(cx, yr, cz + 2, cx, yr, cz + reach, VoxelMaterial.Concrete);
    grid.fillBox(cx, yr, cz - reach, cx, yr, cz - 2, VoxelMaterial.Concrete);
  }

  return {
    zones,
    pairs: layout.pairs,
    armoredPairs,
    footprint: R,
    profile,
  };
}

/** Cylinder ring that only fills Air (so it never overwrites legs / spines). */
function fillAirRing(
  grid: VoxelGrid,
  cx: number,
  cz: number,
  y0: number,
  y1: number,
  outerR: number,
  innerR: number,
  mat: VoxelMaterial
): void {
  const o2 = outerR * outerR;
  const i2 = innerR * innerR;
  const r = Math.ceil(outerR);
  for (let y = Math.max(2, y0); y <= y1; y++) {
    for (let z = cz - r; z <= cz + r; z++) {
      for (let x = cx - r; x <= cx + r; x++) {
        const d2 = (x - cx) ** 2 + (z - cz) ** 2;
        if (d2 > o2 || (innerR > 0 && d2 < i2)) continue;
        if (grid.get(x, y, z) === VoxelMaterial.Air) grid.set(x, y, z, mat);
      }
    }
  }
}

function pickShellMats(rng: SeededRng): { shellMat: VoxelMaterial; trimMat: VoxelMaterial } {
  const stoneShell = rng.chance(0.25);
  return stoneShell
    ? { shellMat: VoxelMaterial.Stone, trimMat: VoxelMaterial.Concrete }
    : { shellMat: VoxelMaterial.Concrete, trimMat: VoxelMaterial.Stone };
}

// ---------------------------------------------------------------------------------------------
// Variants
// ---------------------------------------------------------------------------------------------

function buildHyperboloid(rng: SeededRng, armor: ArmorLevel): ArchetypeBuildResult {
  const legTop = rng.int(11, 14);
  const rLintel = rng.int(25, 28);
  const lean = rng.int(1, Math.min(3, 30 - rLintel));
  const yTop = rng.int(63, 67);
  const y0 = legTop + 1;
  const yThroat = Math.round(y0 + (yTop - y0) * rng.range(0.68, 0.76));
  const rThroat = rLintel * rng.range(0.58, 0.66);
  const mats = pickShellMats(rng);
  const maxRho = 3.2;
  const basin = true;
  const footprint = towerFootprint({ rLintel, lean, maxRho, basin });
  const span = 2 * Math.ceil(footprint) + 18;
  const [width, height, depth] = clampGridSize(span, 72, span);
  const grid = createGroundedGrid(width, height, depth);
  const cx = Math.floor(width / 2);
  const cz = Math.floor(depth / 2);

  const spec: TowerSpec = {
    cx,
    cz,
    legTop,
    rLintel,
    lean,
    rThroat,
    yThroat,
    yTop,
    thickness: rng.pick([2, 2, 2.4] as const),
    legStyle: rng.chance(0.6) ? 'V' : 'A',
    spreadExtra: rng.int(2, 4),
    ...mats,
    stripes: rng.pick([0, 0, 2, 3] as const),
    stiffRings: rng.int(0, 2),
    cores: { mode: rng.chance(0.6) ? 'rim' : 'throat', count: rng.int(3, 4), angle: rng.range(0, Math.PI * 2) },
    riser: rng.chance(0.7),
    basin,
    maxRho,
    phase: rng.range(0, Math.PI * 2),
    sparseArmor: rng.chance(0.5),
    rhoStartIndex: rng.int(0, 2),
  };
  const info = buildTower(grid, spec, armor, rng);
  applyExteriorWeathering(grid, rng, legTop + 4, yTop, rng.range(0.03, 0.08));
  grid.markAllDirty();

  const R = Math.ceil(rLintel + 2.6);
  const regions: LevelRegion[] = [
    makeRegion('shell', 'target', 'Cooling tower shell', [cx - R, y0, cz - R], [cx + R, yTop, cz + R]),
  ];
  return {
    grid,
    loadZones: info.zones,
    playerSpawn: frontSpawn(depth),
    variant: 'hyperboloid',
    armor,
    regions,
  };
}

function buildTwin(rng: SeededRng, armor: ArmorLevel): ArchetypeBuildResult {
  const legTop = rng.int(10, 12);
  const rLA = rng.int(13, 14);
  const rLB = rLA - rng.int(1, 2); // the sister tower is a little smaller
  const lean = 1;
  const maxRho = 2;
  const gapRoll = rng.int(2, 4);
  const fA = Math.ceil(towerFootprint({ rLintel: rLA, lean, maxRho, basin: false }));
  const fB = Math.ceil(towerFootprint({ rLintel: rLB, lean, maxRho, basin: false }));
  const fixedSpan = 8 + 2 * fA + 1 + 2 * fB + 1 + 8 + 1;
  const gap = Math.max(1, Math.min(gapRoll, 96 - fixedSpan));
  const span = fixedSpan + gap;
  const deep = 2 * Math.max(fA, fB) + 19;
  const [width, height, depth] = clampGridSize(span, 72, deep);
  const grid = createGroundedGrid(width, height, depth);
  const cz = Math.floor(depth / 2);
  const cxA = width - 9 - fA;
  const cxB = 8 + fB;

  const yTopA = rng.int(56, 63);
  const yTopB = yTopA - rng.int(2, 6);
  const throatF = rng.range(0.68, 0.76);
  const throatR = rng.range(0.6, 0.68);
  // Heavy twins get a thicker (heavier) shell so three steel-cored legs are just enough for it.
  const thicknessRoll = rng.pick([2, 2.4] as const);
  const thickness = armor === 'heavy' ? 3 : thicknessRoll;
  const legStyle: 'V' | 'A' = rng.chance(0.6) ? 'V' : 'A';
  const spreadExtra = rng.int(1, 3);
  const mats = pickShellMats(rng);
  const stripes = rng.pick([0, 2] as const);
  const phase = rng.range(0, Math.PI * 2);
  const sparseArmor = rng.chance(0.5);
  const rhoStartIndex = rng.int(0, 1);
  const y0 = legTop + 1;

  const mkSpec = (cx: number, rL: number, yTop: number, withCores: boolean): TowerSpec => ({
    cx,
    cz,
    legTop,
    rLintel: rL,
    lean,
    rThroat: rL * throatR,
    yThroat: Math.round(y0 + (yTop - y0) * throatF),
    yTop,
    thickness,
    legStyle,
    spreadExtra,
    ...mats,
    stripes,
    stiffRings: 0,
    cores: withCores
      ? { mode: rng.chance(0.6) ? 'rim' : 'throat', count: rng.int(3, 4), angle: rng.range(0, Math.PI * 2) }
      : null,
    riser: false,
    basin: false,
    maxRho,
    phase,
    sparseArmor,
    rhoStartIndex,
  });

  const specA = mkSpec(cxA, rLA, yTopA, true);
  const specB = mkSpec(cxB, rLB, yTopB, false);
  const infoA = buildTower(grid, specA, armor, rng);
  const infoB = buildTower(grid, specB, armor, rng);

  // --- Pipe gantry: anchored in tower A, resting on a trestle, expansion joint at tower B. --
  const yG = legTop + rng.int(4, 7);
  // Outermost solid voxel of tower B in the gantry corridor.
  let bEdge = cxB;
  for (let y = yG; y <= yG + 2; y++) {
    for (let z = cz - 2; z <= cz + 2; z++) {
      for (let x = cxB; x < cxB + infoB.footprint + 2; x++) {
        if (grid.get(x, y, z) !== VoxelMaterial.Air) bEdge = Math.max(bEdge, x);
      }
    }
  }
  const xStart = bEdge + 2; // one-voxel expansion joint
  let aEdge = cxA;
  const runRow = (y: number, z: number, mat: VoxelMaterial): void => {
    for (let x = xStart; x < cxA; x++) {
      if (grid.get(x, y, z) !== VoxelMaterial.Air) {
        aEdge = Math.min(aEdge, x);
        break;
      }
      grid.set(x, y, z, mat);
    }
  };
  for (let z = cz - 1; z <= cz + 1; z++) runRow(yG, z, VoxelMaterial.Concrete); // walkway
  for (const z of [cz - 1, cz + 1]) {
    runRow(yG + 1, z, VoxelMaterial.Sandstone); // twin pipes
    runRow(yG + 2, z, VoxelMaterial.Sandstone);
  }
  // Trestle bent at mid-span (light sandstone frame).
  const xT = Math.round((xStart + aEdge) / 2) - 1;
  fillAir(grid, xT, 2, cz - 2, xT + 1, yG - 1, cz - 1, VoxelMaterial.Sandstone);
  fillAir(grid, xT, 2, cz + 1, xT + 1, yG - 1, cz + 2, VoxelMaterial.Sandstone);
  fillAir(grid, xT, Math.round((2 + yG) / 2), cz - 2, xT + 1, Math.round((2 + yG) / 2), cz + 2, VoxelMaterial.Sandstone);

  applyExteriorWeathering(grid, rng, legTop + 4, yTopA, rng.range(0.03, 0.08));
  grid.markAllDirty();

  const fAa = infoA.footprint;
  const fBb = infoB.footprint;
  const regions: LevelRegion[] = [
    makeRegion('tower_a', 'target', 'Tower A', [cxA - fAa + 1, 2, cz - fAa], [cxA + fAa, yTopA, cz + fAa]),
    makeRegion('tower_b', 'preserve', 'Tower B', [cxB - fBb, 2, cz - fBb], [cxB + fBb - 1, yTopB, cz + fBb]),
  ];
  return {
    grid,
    loadZones: infoA.zones,
    playerSpawn: frontSpawn(depth),
    variant: 'twin',
    armor,
    regions,
  };
}

function buildForced(rng: SeededRng, armor: ArmorLevel): ArchetypeBuildResult {
  const nCells = rng.pick([3, 4] as const);
  const wx = nCells === 4 ? rng.int(15, 17) : rng.int(17, 20);
  const dz = rng.int(20, 25);
  const yDeck = rng.int(9, 11);
  const yRoof = Math.max(DRILL_REACH_Y + 1, yDeck + 2 + rng.int(11, 14));
  const stackH = rng.int(7, 11);
  const stackTop = yRoof + 1 + stackH;
  const span = nCells * wx;
  const [width, height, depth] = clampGridSize(span + 28, stackTop + 6, dz + 28);
  const grid = createGroundedGrid(width, height, depth);
  const cx = Math.floor(width / 2);
  const cz = Math.floor(depth / 2);
  const x0 = cx - Math.floor(span / 2);
  const x1 = x0 + span;
  const z0 = cz - Math.floor(dz / 2);
  const z1 = z0 + dz;
  const lines: number[] = [];
  for (let i = 0; i <= nCells; i++) lines.push(x0 + i * wx);

  const mainMat = rng.chance(0.7) ? VoxelMaterial.Concrete : VoxelMaterial.Stone;
  const trimMat = mainMat === VoxelMaterial.Concrete ? VoxelMaterial.Stone : VoxelMaterial.Concrete;
  const louvrePitch = rng.pick([2, 3] as const);
  const louvreTop = yDeck + 2 + Math.round((yRoof - yDeck - 3) * rng.range(0.5, 0.65));
  const flared = rng.chance(0.6);
  const blades = rng.pick([3, 4, 6] as const);
  const doorCut = rng.chance(0.6);

  // --- Superstructure ----------------------------------------------------------------------
  // Raised cold-water floor slab and fan deck.
  grid.fillBox(x0 - 1, yDeck, z0 - 1, x1 + 1, yDeck + 1, z1 + 1, mainMat);
  grid.fillBox(x0 - 1, yRoof, z0 - 1, x1 + 1, yRoof + 1, z1 + 1, mainMat);
  const wy0 = yDeck + 2;
  const wy1 = yRoof - 1;
  // Casing: louvred air inlets below, solid casing above with a trim band.
  for (let y = wy0; y <= wy1; y++) {
    const louvred = y <= louvreTop;
    const slat = !louvred || (y - wy0) % louvrePitch === 0;
    if (!slat) continue;
    const m = !louvred && y === louvreTop + 1 ? trimMat : mainMat;
    grid.fillBox(x0, y, z0, x1, y, z0, m);
    grid.fillBox(x0, y, z1, x1, y, z1, m);
    grid.fillBox(x0, y, z0, x0, y, z1, m);
    grid.fillBox(x1, y, z0, x1, y, z1, m);
    if (louvred) {
      // Drip lip on every slat so the louvres read as angled blades.
      fillAir(grid, x0 + 1, y, z1 + 1, x1 - 1, y, z1 + 1, m);
      fillAir(grid, x0 + 1, y, z0 - 1, x1 - 1, y, z0 - 1, m);
    }
  }
  // Partition walls between cells (with optional access doors) and boundary posts.
  for (let i = 0; i <= nCells; i++) {
    const x = lines[i];
    if (i > 0 && i < nCells) {
      grid.fillBox(x, wy0, z0, x, wy1, z1, mainMat);
      if (doorCut) grid.fillBox(x, wy0, cz - 1, x, wy0 + 3, cz + 1, VoxelMaterial.Air);
    }
    for (const z of [z0, z1]) grid.fillBox(x - 1, yDeck, z - 1, x + 1, yRoof + 1, z + 1, trimMat);
  }
  // Fan stacks, gearbox pedestals and the fan hubs (Keystone cores).
  const rs = Math.floor(Math.min(wx, dz) / 2) - 2;
  for (let c = 0; c < nCells; c++) {
    const sx = x0 + c * wx + Math.floor(wx / 2);
    fillCylinderRing(grid, sx, cz, yRoof + 2, stackTop, rs + 0.5, rs - 1, trimMat);
    if (flared) fillCylinderRing(grid, sx, cz, stackTop - 1, stackTop, rs + 1.6, rs - 0.5, trimMat);
    else fillCylinderRing(grid, sx, cz, stackTop, stackTop, rs + 1.2, rs - 1, mainMat);
    grid.fillBox(sx - 1, yRoof + 2, cz - 1, sx + 1, yRoof + 3, cz + 1, mainMat);
    const hy = yRoof + 4;
    for (let k = 0; k < blades; k++) {
      const a = (2 * Math.PI * k) / blades + c * 0.4;
      // 2-wide stroke keeps diagonal blades 6-connected from hub to stack wall.
      strokeLayer(
        grid,
        sx,
        cz,
        Math.round(sx + (rs - 1) * Math.cos(a)),
        Math.round(cz + (rs - 1) * Math.sin(a)),
        hy + 1,
        BLADE_OFFSETS,
        mainMat
      );
    }
    // Fan hub / gearbox (Keystone core) on its pedestal, over the blade roots.
    grid.fillBox(sx - 1, hy, cz - 1, sx + 1, hy + 2, cz + 1, VoxelMaterial.Keystone);
  }
  // Hot-water header along the back of the fan deck and a handrail around the deck.
  grid.fillBox(x0 + 1, yRoof + 2, z0, x1 - 1, yRoof + 3, z0, trimMat);
  for (let x = x0 - 1; x <= x1 + 1; x++) {
    for (const z of [z0 - 1, z1 + 1]) {
      if ((x - x0) % 3 === 0) grid.set(x, yRoof + 2, z, mainMat);
      grid.set(x, yRoof + 3, z, mainMat);
    }
  }
  for (let z = z0 - 1; z <= z1 + 1; z++) {
    for (const x of [x0 - 1, x1 + 1]) {
      if ((z - z0) % 3 === 0) grid.set(x, yRoof + 2, z, mainMat);
      grid.set(x, yRoof + 3, z, mainMat);
    }
  }

  // --- Stilts ------------------------------------------------------------------------------
  const top = grid.height - 1;
  const massCarried = massInBox(grid, 0, yDeck, 0, width - 1, top, depth - 1);
  const massUp = massInBox(grid, 0, DRILL_REACH_Y + 1, 0, width - 1, top, depth - 1);
  const zm = cz;
  type Stilt = { x: number; z: number; front: boolean; back: boolean; armored: boolean };
  const stilts: Stilt[] = [];
  for (let i = 0; i <= nCells; i++) {
    for (const z of [z1, zm, z0]) {
      stilts.push({ x: lines[i], z, front: z === z1, back: z === z0, armored: false });
    }
  }
  const zones: Vec3[] = [];
  const zoneY = Math.max(4, Math.round((2 + yDeck - 1) / 2));
  let plainA: number;
  let plainB: number;
  if (armor === 'heavy') {
    const A = Math.max(3, Math.min(nCells + 1, 5, Math.ceil((HEAVY_STEEL_RATIO * massUp) / SPINE_STRENGTH)));
    // Zig-zag front/back along the wall lines: armored stilts sit under the boundary posts.
    for (let j = 0; j < A; j++) {
      const i = A === 1 ? 0 : Math.round((j * nCells) / (A - 1));
      const wantFront = j % 2 === 0;
      const s = stilts.find((st) => st.x === lines[i] && (wantFront ? st.front : st.back));
      if (s) s.armored = true;
    }
    const nPlain = stilts.filter((s) => !s.armored).length;
    const budget = (HEAVY_PLAIN_RATIO * massCarried) / CONCRETE_STRENGTH;
    const per = Math.max(4, budget / Math.max(1, nPlain));
    plainA = 2;
    plainB = Math.max(2, Math.min(3, Math.floor(per / 2)));
  } else {
    const need = (PLAIN_MARGIN * RATIO_MIN * massCarried) / CONCRETE_STRENGTH;
    const per = need / stilts.length;
    plainA = Math.max(3, Math.min(7, Math.ceil(Math.sqrt(per))));
    plainB = Math.max(3, Math.min(7, Math.ceil(per / plainA)));
  }
  for (const s of stilts) {
    if (s.armored) {
      grid.fillBox(s.x - 1, 2, s.z - 1, s.x + 2, yDeck - 1, s.z + 2, VoxelMaterial.Concrete);
      grid.fillBox(s.x, 2, s.z, s.x + 1, yRoof + 1, s.z + 1, VoxelMaterial.ArmoredSteel);
      zones.push([s.x, zoneY, s.z]);
    } else {
      const ox = s.x - Math.floor((plainA - 1) / 2);
      const oz = s.z - Math.floor((plainB - 1) / 2);
      grid.fillBox(ox, 2, oz, ox + plainA - 1, yDeck - 1, oz + plainB - 1, VoxelMaterial.Concrete);
      if (armor === 'light' && s.front) {
        for (let y = 4; y <= 5; y++) {
          for (let z = oz - 1; z <= oz + plainB; z++) {
            for (let x = ox - 1; x <= ox + plainA; x++) {
              if (grid.get(x, y, z) === VoxelMaterial.Air) grid.set(x, y, z, VoxelMaterial.ArmoredSteel);
            }
          }
        }
      }
    }
  }
  if (zones.length === 0) {
    const nz = rng.int(4, 6);
    const front = stilts.filter((s) => s.front);
    const mid = stilts.filter((s) => s.z === zm);
    const pool = [...front, ...mid.filter((_, i) => i % 2 === 1)];
    for (let j = 0; j < Math.min(nz, pool.length); j++) {
      const s = pool[j];
      zones.push([s.x, zoneY, s.z]);
    }
  }
  // Downstand beams tying the stilt heads under the floor, and the cold-water basin curb.
  for (const z of [z0, zm, z1]) fillAir(grid, x0, yDeck - 1, z, x1, yDeck - 1, z, trimMat);
  const bx0 = x0 - 5;
  const bx1 = x1 + 5;
  const bz0 = z0 - 5;
  const bz1 = z1 + 5;
  grid.fillBox(bx0, 2, bz0, bx1, 3, bz0, trimMat);
  grid.fillBox(bx0, 2, bz1, bx1, 3, bz1, trimMat);
  grid.fillBox(bx0, 2, bz0, bx0, 3, bz1, trimMat);
  grid.fillBox(bx1, 2, bz0, bx1, 3, bz1, trimMat);

  applyExteriorWeathering(grid, rng, yDeck + 2, stackTop, rng.range(0.03, 0.08));
  grid.markAllDirty();

  const regions: LevelRegion[] = [
    makeRegion('shell', 'target', 'Cell block', [x0 - 2, yDeck, z0 - 2], [x1 + 2, stackTop, z1 + 2]),
  ];
  return {
    grid,
    loadZones: zones,
    playerSpawn: frontSpawn(depth),
    variant: 'forced',
    armor,
    regions,
  };
}

export function buildCoolerArchetype(
  rng: SeededRng,
  _modules: Record<string, VoxBinModuleData>,
  options?: ArchetypeBuildOptions
): ArchetypeBuildResult {
  const variant = pickVariant(rng, VARIANTS, options);
  const armor = pickArmor(rng, options, LIGHT_CHANCE);
  switch (variant) {
    case 'twin':
      return buildTwin(rng, armor);
    case 'forced':
      return buildForced(rng, armor);
    case 'hyperboloid':
    default:
      return buildHyperboloid(rng, armor);
  }
}
