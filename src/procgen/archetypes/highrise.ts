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
 * HIGHRISE — multi-storey frame buildings at scale-model proportions.
 *
 * Demolition lesson: progressive collapse. Thin floor slabs sit on a small number of
 * primary supports (pilotis / blade columns / tower columns + core) that are sized by
 * a little "engineer" pass from the real load they carry (top-down, so columns thicken
 * toward the ground). Take out the ground-floor supports and the floors pancake.
 *
 *  - office  : slab-and-column block on six pilotis with a hollow lift core, banded
 *              facade, rooftop plant room (cores) + a separate Lobby Pavilion annex.
 *  - carpark : wide, low multi-deck car park on six blade columns, edge parapets,
 *              ramps between decks, corner stair tower, amber "cars" on the top deck.
 *  - podium  : wide retail podium with a slender off-centre tower whose corner columns
 *              and core run down through the podium to the ground (cores in the crown).
 *
 * Heavy armor puts ArmoredSteel spines inside the primary columns from y = 2 up past the
 * drill reach band, sized so the steel alone carries everything above y = 22, while the
 * secondary structure is too weak to hold the building once the primaries are breached.
 */

const VARIANTS = ['office', 'carpark', 'podium'] as const;
type HighriseVariant = (typeof VARIANTS)[number];

const C = VoxelMaterial;
type Zone = [number, number, number];

interface Rect {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
}

// Mirrors MATERIAL_STRENGTH_FACTOR in physics/connectivity.ts (strength = density * factor).
const STRENGTH_FACTOR = [0, 20, 6, 8, 9.6, 15, 8, 40];
const SUPPORT_RATIO = 0.08;
const CONCRETE_STRENGTH = MATERIALS[C.Concrete].density * STRENGTH_FACTOR[C.Concrete];
const STEEL_STRENGTH = MATERIALS[C.ArmoredSteel].density * STRENGTH_FACTOR[C.ArmoredSteel];
const CONCRETE_DENSITY = MATERIALS[C.Concrete].density;
/** Highest layer the drill-everything check removes (solvability.SIM_DRILL_REACH_Y). */
const DRILL_REACH_Y = 22;

function densityOf(m: number): number {
  if (m === C.Air || m === C.Bedrock) return 0;
  return MATERIALS[m as VoxelMaterial]?.density ?? 0;
}

function strengthOf(m: number): number {
  if (m === C.Air || m === C.Bedrock) return 0;
  return densityOf(m) * (STRENGTH_FACTOR[m] ?? 0);
}

function sumBox(
  grid: VoxelGrid,
  x0: number,
  y0: number,
  z0: number,
  x1: number,
  y1: number,
  z1: number,
  f: (m: number) => number
): number {
  let s = 0;
  for (let y = Math.max(0, y0); y <= Math.min(grid.height - 1, y1); y++) {
    for (let z = Math.max(0, z0); z <= Math.min(grid.depth - 1, z1); z++) {
      for (let x = Math.max(0, x0); x <= Math.min(grid.width - 1, x1); x++) {
        const m = grid.get(x, y, z);
        if (m !== C.Air) s += f(m);
      }
    }
  }
  return s;
}

/** Density-weighted mass strictly above layer `y` inside the rect. */
function loadAbove(grid: VoxelGrid, y: number, r: Rect): number {
  return sumBox(grid, r.x0, y + 1, r.z0, r.x1, grid.height - 1, r.z1, densityOf);
}

/** Compressive strength of layer `y` inside the rect. */
function layerStrength(grid: VoxelGrid, y: number, r: Rect): number {
  return sumBox(grid, r.x0, y, r.z0, r.x1, y, r.z1, strengthOf);
}

/**
 * Cross-section (in concrete voxels) each of `n` new columns needs so the layer reaches
 * `margin` x the stress threshold, accounting for the columns' own weight over `colH`.
 */
function requiredColumnArea(load: number, existing: number, n: number, colH: number, margin: number): number {
  const need = SUPPORT_RATIO * margin * load - existing;
  if (need <= 0) return 0;
  const perArea = CONCRETE_STRENGTH - SUPPORT_RATIO * margin * colH * CONCRETE_DENSITY;
  return need / (n * Math.max(4, perArea));
}

function span(c: number, size: number): [number, number] {
  const lo = c - Math.floor(size / 2);
  return [lo, lo + size - 1];
}

function fillColumn(
  grid: VoxelGrid,
  cx: number,
  cz: number,
  sx: number,
  sz: number,
  y0: number,
  y1: number,
  mat: VoxelMaterial
): void {
  const [x0, x1] = span(cx, sx);
  const [z0, z1] = span(cz, sz);
  grid.fillBox(x0, y0, z0, x1, y1, z1, mat);
}

/** Number of voxels a `fillCylinderRing(innerR = 0)` disc of radius r covers. */
function discArea(r: number): number {
  let n = 0;
  const R = Math.ceil(r);
  for (let dz = -R; dz <= R; dz++) {
    for (let dx = -R; dx <= R; dx++) {
      if (dx * dx + dz * dz <= r * r) n++;
    }
  }
  return n;
}

/** Perimeter ring of a rect, `y0..y1`. */
function ring(grid: VoxelGrid, r: Rect, y0: number, y1: number, mat: VoxelMaterial): void {
  grid.fillBox(r.x0, y0, r.z0, r.x1, y1, r.z0, mat);
  grid.fillBox(r.x0, y0, r.z1, r.x1, y1, r.z1, mat);
  grid.fillBox(r.x0, y0, r.z0, r.x0, y1, r.z1, mat);
  grid.fillBox(r.x1, y0, r.z0, r.x1, y1, r.z1, mat);
}

/** Converts the exposed skin (any horizontal air neighbour) of solids in the box to steel. */
function steelSkin(grid: VoxelGrid, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): void {
  const marks: Array<[number, number, number]> = [];
  for (let y = y0; y <= y1; y++) {
    for (let z = z0; z <= z1; z++) {
      for (let x = x0; x <= x1; x++) {
        const m = grid.get(x, y, z);
        if (m === C.Air || m === C.Bedrock || m === C.Keystone) continue;
        if (
          grid.get(x - 1, y, z) === C.Air ||
          grid.get(x + 1, y, z) === C.Air ||
          grid.get(x, y, z - 1) === C.Air ||
          grid.get(x, y, z + 1) === C.Air
        ) {
          marks.push([x, y, z]);
        }
      }
    }
  }
  for (const [x, y, z] of marks) grid.set(x, y, z, C.ArmoredSteel);
}

/** Steel spine size (2 or 3) so `count` spines alone carry everything above the drill band. */
function spineSize(grid: VoxelGrid, r: Rect, count: number): number {
  const load = loadAbove(grid, DRILL_REACH_Y, r);
  const need = (SUPPORT_RATIO * 1.7 * load) / (STEEL_STRENGTH * count);
  return need <= 4 ? 2 : 3;
}

/** Stacked-box "car" in Keystone (amber cores on the car park top deck). */
function keystoneCar(grid: VoxelGrid, x0: number, y: number, z0: number, alongX: boolean): void {
  const lx = alongX ? 5 : 3;
  const lz = alongX ? 3 : 5;
  grid.fillBox(x0, y, z0, x0 + lx - 1, y + 1, z0 + lz - 1, C.Keystone);
  if (alongX) grid.fillBox(x0 + 1, y + 2, z0, x0 + 3, y + 2, z0 + 2, C.Keystone);
  else grid.fillBox(x0, y + 2, z0 + 1, x0 + 2, y + 2, z0 + 3, C.Keystone);
}

/** Extra concrete-equivalent strength a steel voxel adds over the concrete it replaces. */
const STEEL_EXTRA_EQ = STEEL_STRENGTH / CONCRETE_STRENGTH - 1;
const REBAR_EQ = (MATERIALS[C.Rebar].density * STRENGTH_FACTOR[C.Rebar]) / CONCRETE_STRENGTH;

interface PilotiShape {
  kind: 'blade' | 'round' | 'square';
  /** blade/square: x size; round: outer radius. */
  a: number;
  /** blade/square: z size; round: rebar core radius (0 = none). */
  b: number;
  /** Rebar cage inside (unarmored builds). */
  rebar: boolean;
}

/** Smallest reinforced piloti of the given style whose strength reaches `area` concrete voxels. */
function pilotiShape(style: 'blade' | 'round' | 'square', area: number, spine: number): PilotiShape {
  // Heavy (spine > 0): composite columns, the steel spine replaces the rebar cage.
  const reb = spine > 0 ? 0 : REBAR_EQ - 1;
  if (style === 'round') {
    for (let r = 2.5; r <= 5; r += 0.5) {
      const core = r >= 4 && spine === 0 ? r - 2 : 0;
      if (discArea(r) + (core > 0 ? discArea(core) * reb : 0) >= area || r === 5) {
        return { kind: 'round', a: Math.max(r, spine >= 3 ? 3 : 2.5), b: core, rebar: core > 0 };
      }
    }
  }
  if (style === 'square') {
    for (let c = Math.max(4, spine + 2); c <= 9; c++) {
      const eq = c * c + (c > 4 ? (c - 4) * (c - 4) * reb : 0);
      if (eq >= area || c === 9) return { kind: 'square', a: c, b: c, rebar: spine === 0 };
    }
  }
  for (let t = Math.max(4, spine + 2); t <= 6; t++) {
    for (let L = spine > 0 ? 4 : 6; L <= 11; L++) {
      const eq = t * L + (t - 2) * (L - 2) * reb;
      if (eq >= area || (t === 6 && L === 11)) return { kind: 'blade', a: t, b: L, rebar: spine === 0 };
    }
  }
  return { kind: 'blade', a: 6, b: 11, rebar: spine === 0 };
}

// ---------------------------------------------------------------------------------------
// OFFICE — slab-and-column block on pilotis + Lobby Pavilion annex
// ---------------------------------------------------------------------------------------

function buildOffice(rng: SeededRng, armor: ArmorLevel): ArchetypeBuildResult {
  // Heavy blueprints are the bigger blocks: the composite pilotis' steel must stay a
  // minority of the lobby strength so that breaching most of them still drops the block.
  const heavyBuild = armor === 'heavy';
  const W = Math.max(rng.int(36, 46), heavyBuild ? 40 : 0);
  const D = rng.int(26, 32);
  const nUpper = Math.max(rng.int(4, 6), heavyBuild ? 5 : 0); // floor slabs = nUpper + 1 (5..7)
  const h = rng.int(6, 7);
  const hL = h + rng.int(2, 3); // double-height lobby
  const facade = rng.pick(['ribbon', 'grid', 'fins'] as const);
  const clad = rng.chance(0.55) ? C.Stone : C.Concrete;
  const pilotiStyle = rng.pick(['blade', 'blade', 'round', 'square'] as const);
  const coreW = 6;
  const coreD = rng.int(9, 11);
  const coreSide = rng.chance(0.5) ? 0 : 1;
  const aW = rng.int(11, 14);
  const aD = rng.int(12, 16);
  const aH = rng.int(5, 7);
  const gap = rng.int(7, 9);
  const pH = rng.int(5, 6);
  const mastH = rng.int(3, 6);
  const margin = 8;

  const ax0 = margin;
  const ax1 = ax0 + aW - 1;
  const bx0 = ax1 + 1 + gap + 1; // +1: fins may protrude one voxel
  const bx1 = bx0 + W - 1;
  const bz0 = margin + 1;
  const bz1 = bz0 + D - 1;

  const yT = 2 + hL; // transfer slab yT..yT+1
  const ybs = (s: number): number => yT + 2 + s * h;
  const slabY = (s: number): number => ybs(s) + h - 1;
  const yR = slabY(nUpper - 1);
  const yPlantRoof = yR + pH + 1;
  const yTopWanted = yPlantRoof + mastH;

  const [width, height, depth] = clampGridSize(bx1 + 2 + margin, yTopWanted + 3, bz1 + 1 + 4 + margin);
  const grid = createGroundedGrid(width, height, depth);
  const yTop = Math.min(height - 3, yTopWanted);

  const block: Rect = { x0: bx0 - 1, z0: bz0 - 1, x1: bx1 + 1, z1: bz1 + 4 };
  const foot: Rect = { x0: bx0, z0: bz0, x1: bx1, z1: bz1 };

  const xm = bx0 + Math.floor(W / 2);
  const pxs = [bx0 + 5, xm, bx1 - 5];
  const pzs = [bz0 + 6, bz1 - 6];
  // Off-centre core in the bay between two piloti lines (long axis front-to-back)
  const coreCx = Math.round((pxs[coreSide] + pxs[coreSide + 1]) / 2);
  const coreCz = bz0 + Math.floor(D / 2);
  const [cx0, cx1] = span(coreCx, coreW);
  const [cz0, cz1] = span(coreCz, coreD);

  // --- Slabs -------------------------------------------------------------------------
  // Transfer floor: slab + downstand beams on the piloti lines + edge beam
  grid.fillBox(bx0, yT + 1, bz0, bx1, yT + 1, bz1, C.Concrete);
  for (const pz of pzs) grid.fillBox(bx0, yT, pz - 1, bx1, yT, pz + 1, C.Concrete);
  for (const px of pxs) grid.fillBox(px - 1, yT, bz0, px + 1, yT, bz1, C.Concrete);
  ring(grid, foot, yT, yT + 1, clad);
  ring(grid, foot, yT - 1, yT - 1, clad); // fascia downstand over the recessed lobby
  // Entrance canopy on the street (+Z) side
  const canW = rng.int(4, 6);
  grid.fillBox(xm - canW, yT, bz1 + 1, xm + canW, yT, bz1 + 3, clad);
  for (let s = 0; s < nUpper; s++) {
    grid.fillBox(bx0, slabY(s), bz0, bx1, slabY(s), bz1, C.Concrete);
    ring(grid, foot, slabY(s), slabY(s), clad);
  }

  // --- Facade ------------------------------------------------------------------------
  const sp = facade === 'ribbon' ? 2 : 1;
  const mStep = facade === 'ribbon' ? 6 : facade === 'grid' ? 3 : 4;
  for (let s = 0; s < nUpper; s++) {
    const y0 = ybs(s);
    const y1 = slabY(s) - 1;
    ring(grid, foot, y0, y0 + sp - 1, clad); // spandrel band
    if (facade === 'ribbon') ring(grid, foot, y1, y1, clad); // head band → ribbon windows
    if (facade !== 'fins') {
      for (let x = bx0 + mStep; x <= bx1 - mStep + 1; x += mStep) {
        grid.fillBox(x, y0, bz0, x, y1, bz0, C.Concrete);
        grid.fillBox(x, y0, bz1, x, y1, bz1, C.Concrete);
      }
      for (let z = bz0 + mStep; z <= bz1 - mStep + 1; z += mStep) {
        grid.fillBox(bx0, y0, z, bx0, y1, z, C.Concrete);
        grid.fillBox(bx1, y0, z, bx1, y1, z, C.Concrete);
      }
    }
  }
  if (facade === 'fins') {
    // Continuous vertical fins protruding one voxel: strong vertical rhythm.
    const f0 = ybs(0);
    for (let x = bx0 + mStep; x <= bx1 - mStep + 1; x += mStep) {
      grid.fillBox(x, f0, bz0 - 1, x, yR + 1, bz0, clad);
      grid.fillBox(x, f0, bz1, x, yR + 1, bz1 + 1, clad);
    }
    for (let z = bz0 + mStep; z <= bz1 - mStep + 1; z += mStep) {
      grid.fillBox(bx0 - 1, f0, z, bx0, yR + 1, z, clad);
      grid.fillBox(bx1, f0, z, bx1 + 1, yR + 1, z, clad);
    }
  }
  // Corner mullions (2x2) for the full upper height
  for (const [x, z] of [
    [bx0, bz0],
    [bx1 - 1, bz0],
    [bx0, bz1 - 1],
    [bx1 - 1, bz1 - 1],
  ] as const) {
    grid.fillBox(x, ybs(0), z, x + 1, yR, z + 1, clad);
  }
  // Roof parapet
  ring(grid, foot, yR + 1, yR + (facade === 'ribbon' ? 2 : 1), clad);

  // --- Core (hollow lift / stair shaft, ground to roof) --------------------------------
  fillHollowBox(grid, cx0, 2, cz0, cx1, yR - 1, cz1, 1, C.Concrete);
  for (let s = 0; s < nUpper; s++) {
    grid.fillBox(coreCx - 1, ybs(s), cz1, coreCx, ybs(s) + 3, cz1, C.Air); // lift doors
  }
  grid.fillBox(coreCx - 1, 2, cz1, coreCx + 1, 6, cz1, C.Air); // lobby entrance
  grid.fillBox(cx0 + 1, yT, cz0 + 1, cx1 - 1, yR - 1, cz1 - 1, C.Air); // open shaft

  // --- Rooftop plant room with Keystone chillers ----------------------------------------
  const pw = Math.min(W - 10, rng.int(13, 17));
  const pd = Math.min(D - 10, rng.int(8, 10));
  const plantCx = Math.max(bx0 + 5 + Math.floor(pw / 2), Math.min(bx1 - 5 - Math.floor(pw / 2), coreCx));
  const [px0, px1] = span(plantCx, pw);
  const [pz0, pz1] = span(coreCz, pd);
  fillHollowBox(grid, px0, yR + 1, pz0, px1, yR + pH, pz1, 1, C.Concrete);
  for (let y = yR + 2; y <= yR + pH - 1; y += 2) {
    // louvre slots on the long faces
    grid.fillBox(px0 + 2, y, pz0, px1 - 2, y, pz0, C.Air);
    grid.fillBox(px0 + 2, y, pz1, px1 - 2, y, pz1, C.Air);
  }
  grid.fillBox(px0 - 1, yPlantRoof, pz0 - 1, px1 + 1, yPlantRoof, pz1 + 1, clad);
  const units = rng.int(2, 3);
  const unitLen = pd - 4;
  const slot = Math.floor((pw - 2) / units);
  for (let u = 0; u < units; u++) {
    const ux = px0 + 1 + u * slot + Math.max(0, Math.floor((slot - 3) / 2));
    grid.fillBox(ux, yR + 1, pz0 + 2, ux + 2, yR + 3, pz0 + 1 + unitLen, C.Keystone);
  }
  // Water tank + mast on the plant roof
  if (rng.chance(0.6)) {
    fillCylinderRing(grid, px1 - 3, pz0 + 2, yPlantRoof + 1, yPlantRoof + 3, 2, 1, C.Concrete);
  }
  grid.fillBox(px0 + 1, yPlantRoof + 1, pz1 - 1, px0 + 1, yTop, pz1 - 1, C.Rebar);

  // --- Engineered columns: storeys top-down, then the pilotis ---------------------------
  const heavy = armor === 'heavy';
  const spineTop = Math.max(slabY(1), DRILL_REACH_Y + 4);
  let colSize = 2;
  for (let s = nUpper - 1; s >= 0; s--) {
    const yL = ybs(s) + sp;
    const load = loadAbove(grid, yL, block);
    const existing = layerStrength(grid, yL, block);
    const area = requiredColumnArea(load, existing, 6, h, 1.8);
    let size = Math.max(colSize, 3, Math.ceil(Math.sqrt(area)));
    if (heavy && ybs(s) <= spineTop) size = Math.max(size, 5);
    colSize = Math.min(6, size);
    for (const px of pxs) for (const pz of pzs) fillColumn(grid, px, pz, colSize, colSize, ybs(s), slabY(s) - 1, C.Concrete);
  }
  const spine = heavy ? spineSize(grid, block, 6) : 0;
  {
    // Reinforced pilotis: concrete with a rebar core, sized for 2x the whole upper load.
    const load = loadAbove(grid, 3, block);
    const existing = layerStrength(grid, 3, block);
    // Composite design: the spine's steel counts toward the 2x margin, so breaching a
    // majority of the pilotis still brings the block down in heavy armor.
    const area = Math.max(
      heavy ? 16 : (colSize + 1) * (colSize + 1),
      requiredColumnArea(load, existing, 6, hL, heavy ? 1.7 : 2.0) - spine * spine * STEEL_EXTRA_EQ
    );
    const pick = pilotiShape(pilotiStyle, area, spine);
    for (const px of pxs) {
      for (const pz of pzs) {
        if (pick.kind === 'round') {
          fillCylinderRing(grid, px, pz, 2, yT - 1, pick.a, 0, C.Concrete);
          if (pick.b > 0) fillCylinderRing(grid, px, pz, 2, yT - 1, pick.b, 0, C.Rebar);
        } else {
          fillColumn(grid, px, pz, pick.a, pick.b, 2, yT - 1, C.Concrete);
          const cov = pick.kind === 'blade' ? 1 : 2;
          if (pick.rebar && pick.a - 2 * cov > 0 && pick.b - 2 * cov > 0) {
            const [x0, x1] = span(px, pick.a);
            const [z0, z1] = span(pz, pick.b);
            grid.fillBox(x0 + cov, 2, z0 + cov, x1 - cov, yT - 1, z1 - cov, C.Rebar);
          }
        }
      }
    }
  }

  // --- Armor ---------------------------------------------------------------------------
  if (heavy) {
    for (const px of pxs) for (const pz of pzs) fillColumn(grid, px, pz, spine, spine, 2, spineTop, C.ArmoredSteel);
  } else if (armor === 'light') {
    const picks = rng.int(2, 4);
    const order = [0, 1, 2, 3, 4, 5];
    for (let i = 0; i < picks; i++) {
      const j = rng.int(i, order.length - 1);
      [order[i], order[j]] = [order[j], order[i]];
      const px = pxs[order[i] % 3];
      const pz = pzs[Math.floor(order[i] / 3)];
      steelSkin(grid, px - 6, 4, pz - 7, px + 6, 5, pz + 7);
    }
  }

  // --- Lobby Pavilion annex (independent, preserve region) ------------------------------
  const az1 = bz1;
  const az0 = az1 - aD + 1;
  const aTop = 2 + aH;
  const aRect: Rect = { x0: ax0 + 1, z0: az0 + 1, x1: ax1 - 1, z1: az1 - 1 };
  grid.fillBox(ax0 + 1, 2, az0 + 1, ax1 - 1, 2, az1 - 1, clad); // plinth
  ring(grid, aRect, 3, 3, C.Concrete); // sill
  for (const [x, z] of [
    [aRect.x0, aRect.z0],
    [aRect.x1 - 1, aRect.z0],
    [aRect.x0, aRect.z1 - 1],
    [aRect.x1 - 1, aRect.z1 - 1],
  ] as const) {
    grid.fillBox(x, 3, z, x + 1, aTop - 1, z + 1, C.Concrete);
  }
  for (let x = aRect.x0 + 3; x <= aRect.x1 - 3; x += 3) {
    grid.fillBox(x, 3, aRect.z0, x, aTop - 1, aRect.z0, C.Concrete);
    grid.fillBox(x, 3, aRect.z1, x, aTop - 1, aRect.z1, C.Concrete);
  }
  for (let z = aRect.z0 + 3; z <= aRect.z1 - 3; z += 3) {
    grid.fillBox(aRect.x0, 3, z, aRect.x0, aTop - 1, z, C.Concrete);
    grid.fillBox(aRect.x1, 3, z, aRect.x1, aTop - 1, z, C.Concrete);
  }
  ring(grid, aRect, aTop - 1, aTop - 1, clad); // head band
  const ex = Math.floor((aRect.x0 + aRect.x1) / 2);
  grid.fillBox(ex - 1, 3, aRect.z1, ex + 1, aTop - 2, aRect.z1, C.Air); // entrance
  grid.fillBox(ax0, aTop, az0, ax1, aTop, az1, C.Concrete); // overhanging flat roof
  ring(grid, { x0: ax0, z0: az0, x1: ax1, z1: az1 }, aTop + 1, aTop + 1, clad);

  applyExteriorWeathering(grid, rng, 3, yTop, 0.04);
  grid.markAllDirty();

  const zy = 2 + Math.floor(hL / 2);
  const loadZones: Zone[] = [
    [pxs[0], zy, pzs[1]],
    [pxs[2], zy, pzs[1]],
    [pxs[0], zy, pzs[0]],
    [pxs[2], zy, pzs[0]],
    [pxs[1], zy, pzs[1]],
    [coreCx, zy, coreCz],
  ];
  const regions: LevelRegion[] = [
    makeRegion('main', 'target', 'Office Block', [block.x0, 2, block.z0], [block.x1, yTop, block.z1]),
    makeRegion('annex', 'preserve', 'Lobby Pavilion', [ax0, 2, az0], [ax1, aTop + 1, az1]),
  ];
  return { grid, loadZones, playerSpawn: frontSpawn(depth), variant: 'office', armor, regions };
}

// ---------------------------------------------------------------------------------------
// CARPARK — multi-deck parking structure on blade columns
// ---------------------------------------------------------------------------------------

function buildCarpark(rng: SeededRng, armor: ArmorLevel): ArchetypeBuildResult {
  // Heavy blueprints are the big 4-deck steel-cored structures (the steel must stay a
  // minority of the ground-floor strength, so the deck mass has to be substantial).
  const heavyBuild = armor === 'heavy';
  const W = Math.max(rng.int(54, 66), heavyBuild ? 60 : 0);
  const D = Math.max(rng.int(34, 42), heavyBuild ? 37 : 0);
  const nD = heavyBuild ? Math.max(4, rng.int(3, 4)) : rng.int(3, 4);
  const h = nD === 3 ? 8 : rng.int(6, 7);
  const parapet = rng.pick(['solid', 'rails', 'slotted'] as const);
  const clad = rng.chance(0.5) ? C.Concrete : C.Stone;
  const stairLeft = rng.chance(0.5);
  const firstRampLeft = rng.chance(0.5);
  const nCars = rng.int(2, 4);
  const margin = 8;
  const stairS = 6;

  const bx0 = margin + (stairLeft ? stairS + 1 : 0);
  const bx1 = bx0 + W - 1;
  const bz0 = margin;
  const bz1 = bz0 + D - 1;
  const deckY = (k: number): number => 1 + k * h; // k = 1..nD
  const yTopDeck = deckY(nD);
  const yStairTop = yTopDeck + 6;
  const [width, height, depth] = clampGridSize(bx1 + 1 + margin + (stairLeft ? 0 : stairS + 1), yStairTop + 10, bz1 + 1 + 6 + margin);
  const grid = createGroundedGrid(width, height, depth);
  const foot: Rect = { x0: bx0, z0: bz0, x1: bx1, z1: bz1 };
  // Stair tower at a front corner, standing free behind a 1-voxel movement joint.
  const sx0 = stairLeft ? bx0 - stairS - 1 : bx1 + 2;
  const sx1 = sx0 + stairS - 1;
  const sz1 = bz1;
  const sz0 = sz1 - stairS + 1;
  const all: Rect = { x0: Math.min(bx0, sx0), z0: bz0, x1: Math.max(bx1, sx1), z1: bz1 };

  // --- Decks + edge parapets ---------------------------------------------------------
  for (let k = 1; k <= nD; k++) {
    const y = deckY(k);
    grid.fillBox(bx0, y, bz0, bx1, y, bz1, C.Concrete);
    ring(grid, foot, y, y, clad);
    if (parapet === 'solid') {
      ring(grid, foot, y + 1, y + 2, clad);
    } else if (parapet === 'rails') {
      ring(grid, foot, y + 1, y + 1, clad);
      ring(grid, foot, y + 3, y + 3, C.Concrete);
      for (let x = bx0; x <= bx1; x += 3) {
        grid.set(x, y + 2, bz0, clad);
        grid.set(x, y + 2, bz1, clad);
      }
      for (let z = bz0; z <= bz1; z += 3) {
        grid.set(bx0, y + 2, z, clad);
        grid.set(bx1, y + 2, z, clad);
      }
    } else {
      ring(grid, foot, y + 1, y + 2, clad);
      for (let x = bx0 + 2; x <= bx1 - 3; x += 4) {
        grid.fillBox(x, y + 2, bz0, x + 1, y + 2, bz0, C.Air);
        grid.fillBox(x, y + 2, bz1, x + 1, y + 2, bz1, C.Air);
      }
    }
  }

  // --- Ramps between decks (alternating edge bays, 1:3 slope) --------------------------
  const rampW = 5;
  for (let k = 0; k < nD; k++) {
    const left = (k % 2 === 0) === firstRampLeft;
    const rx0 = left ? bx0 + 1 : bx1 - rampW;
    const rx1 = rx0 + rampW - 1;
    const run = Math.min(D - 8, 3 * h);
    const forward = k % 2 === 0; // climb toward -Z, then +Z
    const yA = deckY(k);
    // The street ramp stops short of deck 1 (joint), so it is not a hidden prop.
    const last = k === 0 ? run - 2 : run;
    for (let i = 0; i <= last; i++) {
      const z = forward ? bz1 - 3 - i : bz0 + 3 + i;
      const y = yA + Math.round((i * h) / run);
      grid.fillBox(rx0, Math.max(2, y - 1), z, rx1, y, z, C.Concrete);
      if (i <= (k === 0 ? run - 1 : run - 3)) {
        grid.fillBox(rx0, deckY(k + 1), z, rx1, deckY(k + 1), z, C.Air); // opening in the deck above
      }
    }
  }

  // --- Corner stair tower --------------------------------------------------------------
  fillHollowBox(grid, sx0, 2, sz0, sx1, yStairTop, sz1, 1, C.Concrete);
  grid.fillBox(sx0, yStairTop + 1, sz0, sx1, yStairTop + 1, sz1, clad);
  const doorX = stairLeft ? sx1 : sx0;
  for (let k = 1; k <= nD; k++) {
    grid.fillBox(doorX, deckY(k) + 1, sz0 + 2, doorX, deckY(k) + 3, sz0 + 3, C.Air);
  }
  grid.fillBox(sx0 + 2, 2, sz1, sx0 + 3, 5, sz1, C.Air); // street door
  const outerX = stairLeft ? sx0 : sx1;
  for (let y = 4; y < yStairTop - 1; y += 3) {
    grid.fillBox(outerX, y, sz0 + 2, outerX, y + 1, sz0 + 3, C.Air); // slit windows
  }

  // --- Top deck: lamp posts + Keystone cars ------------------------------------------------
  const lampY = yTopDeck + 1;
  const zMid = bz0 + Math.floor(D / 2);
  for (let x = bx0 + 8; x <= bx1 - 8; x += 12) {
    grid.fillBox(x, lampY, zMid, x, lampY + 4, zMid, C.Concrete);
    grid.fillBox(x - 1, lampY + 4, zMid, x + 1, lampY + 4, zMid, C.Concrete);
  }
  const carSlot = Math.floor((W - 20) / nCars);
  for (let c = 0; c < nCars; c++) {
    const cx = bx0 + 10 + c * carSlot + rng.int(0, Math.max(0, carSlot - 6));
    const front = rng.chance(0.5);
    keystoneCar(grid, cx, lampY, front ? zMid + 3 : zMid - 6, true);
  }

  // --- Ticket booth + barrier at the street entrance (independent, grounded) --------------
  const boothX = firstRampLeft ? bx0 + 10 : bx1 - 12;
  grid.fillBox(boothX, 2, bz1 + 3, boothX + 2, 5, bz1 + 5, clad);
  grid.fillBox(boothX, 6, bz1 + 3, boothX + 2, 6, bz1 + 5, C.Concrete);
  grid.fillBox(boothX + 3, 4, bz1 + 4, boothX + 7, 4, bz1 + 4, C.Concrete);

  // --- Engineered blade columns (2 rows x 3) ------------------------------------------------
  const heavy = armor === 'heavy';
  const xs = [bx0 + Math.round(W / 6), bx0 + Math.floor(W / 2), bx1 - Math.round(W / 6)];
  const zs = [bz0 + Math.round(D / 4), bz1 - Math.round(D / 4)];
  let t = heavy ? 4 : 3; // heavy: composite steel-cored columns
  const spine = heavy ? spineSize(grid, all, 6) : 0;
  {
    const load = loadAbove(grid, 3, all);
    const existing = layerStrength(grid, 3, all);
    const area = Math.max(0, requiredColumnArea(load, existing, 6, yTopDeck - 2, 1.9) - spine * spine * STEEL_EXTRA_EQ);
    if (!heavy && area > 3 * 12) t = 4;
    let L = Math.max(heavy ? 4 : 5, Math.ceil(area / t));
    L = Math.min(13, L);
    for (const x of xs) for (const z of zs) fillColumn(grid, x, z, t, L, 2, yTopDeck - 1, C.Concrete);
    // Column capitals (drop panels) under every deck
    for (let k = 1; k <= nD; k++) {
      for (const x of xs) for (const z of zs) fillColumn(grid, x, z, t, L + 2, deckY(k) - 1, deckY(k) - 1, C.Concrete);
    }
  }

  if (heavy) {
    for (const x of xs) for (const z of zs) fillColumn(grid, x, z, spine, spine, 2, yTopDeck, C.ArmoredSteel);
  } else if (armor === 'light') {
    for (const x of xs) {
      for (const z of zs) {
        if (rng.chance(0.6)) steelSkin(grid, x - 3, 4, z - 7, x + 3, 5, z + 7);
      }
    }
  }

  applyExteriorWeathering(grid, rng, 3, yStairTop, 0.05);
  grid.markAllDirty();

  const zy = 2 + Math.floor(h / 2);
  const loadZones: Zone[] = [
    [xs[0], zy, zs[1]],
    [xs[2], zy, zs[1]],
    [xs[1], zy, zs[1]],
    [xs[0], zy, zs[0]],
    [xs[2], zy, zs[0]],
    [xs[1], zy, zs[0]],
  ];
  const regions: LevelRegion[] = [
    makeRegion('main', 'target', 'Parking Structure', [all.x0, 2, all.z0], [all.x1, yStairTop + 1, all.z1]),
  ];
  return { grid, loadZones, playerSpawn: frontSpawn(depth), variant: 'carpark', armor, regions };
}

// ---------------------------------------------------------------------------------------
// PODIUM — retail podium + slender off-centre tower
// ---------------------------------------------------------------------------------------

function buildPodium(rng: SeededRng, armor: ArmorLevel): ArchetypeBuildResult {
  const PW = rng.int(56, 68);
  const PD = rng.int(36, 42);
  const nP = rng.int(2, 3);
  const hp = rng.int(7, 8);
  const TW = rng.int(22, 24);
  const TD = rng.int(18, 20);
  let nT = rng.int(5, 6);
  const towerLeft = rng.chance(0.5);
  const crown = rng.pick(['spire', 'frame', 'helipad'] as const);
  const towerFacade = rng.pick(['fins', 'bands'] as const);
  const podClad = rng.chance(0.6) ? C.Stone : C.Concrete;
  const towerClad = rng.chance(0.5) ? C.Concrete : C.Stone;
  const margin = 8;

  const px0 = margin;
  const px1 = px0 + PW - 1;
  const pz0 = margin;
  const pz1 = pz0 + PD - 1;
  const podSlab = (k: number): number => 1 + (k + 1) * hp; // k = 0..nP-1
  const podTop = podSlab(nP - 1);
  let ht = Math.min(7, Math.floor((58 - podTop) / nT));
  if (ht < 6) {
    nT = 5;
    ht = Math.min(7, Math.floor((58 - podTop) / nT));
  }
  const tyb = (s: number): number => podTop + 1 + s * ht;
  const tSlab = (s: number): number => tyb(s) + ht - 1;
  const yRoof = tSlab(nT - 1);
  const yCrownTop = yRoof + (crown === 'spire' ? 10 : 6);

  const [width, height, depth] = clampGridSize(px1 + 1 + margin, yCrownTop + 3, pz1 + 1 + 3 + margin);
  const grid = createGroundedGrid(width, height, depth);
  const yTop = Math.min(height - 3, yCrownTop);

  const tx0 = towerLeft ? px0 + rng.int(5, 8) : px1 - TW + 1 - rng.int(5, 8);
  const tx1 = tx0 + TW - 1;
  const tz0 = pz0 + rng.int(3, 5);
  const tz1 = tz0 + TD - 1;
  const tower: Rect = { x0: tx0, z0: tz0, x1: tx1, z1: tz1 };
  const pod: Rect = { x0: px0, z0: pz0, x1: px1, z1: pz1 };
  const all: Rect = { x0: px0 - 1, z0: pz0 - 1, x1: px1 + 1, z1: pz1 + 4 };
  const tcx = Math.floor((tx0 + tx1) / 2);
  const tcz = Math.floor((tz0 + tz1) / 2);
  const coreW = 8;
  const coreD = 6;
  const [kx0, kx1] = span(tcx, coreW);
  const [kz0, kz1] = span(tcz, coreD);

  // --- Podium slabs, facade, canopy ---------------------------------------------------
  for (let k = 0; k < nP; k++) {
    const y = podSlab(k);
    grid.fillBox(px0, y, pz0, px1, y, pz1, C.Concrete);
    ring(grid, pod, y, y, podClad);
    if (k < nP - 1) {
      // upper retail floors: spandrel band + window band
      ring(grid, pod, y + 1, y + 2, podClad);
    }
  }
  ring(grid, pod, podTop + 1, podTop + 2, podClad); // roof parapet
  grid.fillBox(px0 + 2, podSlab(0), pz1 + 1, px1 - 2, podSlab(0), pz1 + 3, podClad); // shopfront canopy
  // Roof garden planters and skylight on the podium roof (clear of the tower)
  for (let x = px0 + 3; x <= px1 - 6; x += 7) {
    if (x + 3 >= tx0 - 2 && x <= tx1 + 2) continue;
    grid.fillBox(x, podTop + 1, pz1 - 4, x + 3, podTop + 1, pz1 - 3, C.Sandstone);
  }
  {
    const skx0 = towerLeft ? tx1 + 6 : px0 + 6;
    const skx1 = Math.min(skx0 + 8, towerLeft ? px1 - 4 : tx0 - 6);
    if (skx1 - skx0 >= 4) {
      fillHollowBox(grid, skx0, podTop + 1, pz0 + 6, skx1, podTop + 2, pz0 + 12, 1, C.Concrete);
    }
  }

  // --- Tower floors + facade --------------------------------------------------------------
  for (let s = 0; s < nT; s++) {
    grid.fillBox(tx0, tSlab(s), tz0, tx1, tSlab(s), tz1, C.Concrete);
    ring(grid, tower, tSlab(s), tSlab(s), towerClad);
    if (towerFacade === 'bands') {
      ring(grid, tower, tyb(s), tyb(s) + 1, towerClad);
      for (let x = tx0 + 4; x <= tx1 - 3; x += 4) {
        grid.fillBox(x, tyb(s), tz0, x, tSlab(s) - 1, tz0, C.Concrete);
        grid.fillBox(x, tyb(s), tz1, x, tSlab(s) - 1, tz1, C.Concrete);
      }
      for (let z = tz0 + 4; z <= tz1 - 3; z += 4) {
        grid.fillBox(tx0, tyb(s), z, tx0, tSlab(s) - 1, z, C.Concrete);
        grid.fillBox(tx1, tyb(s), z, tx1, tSlab(s) - 1, z, C.Concrete);
      }
    } else {
      ring(grid, tower, tyb(s), tyb(s), towerClad);
    }
  }
  if (towerFacade === 'fins') {
    for (let x = tx0 + 3; x <= tx1 - 3; x += 3) {
      grid.fillBox(x, podTop + 1, tz1, x, yRoof + 1, tz1 + 1, towerClad);
      grid.fillBox(x, podTop + 1, tz0 - 1, x, yRoof + 1, tz0, towerClad);
    }
    for (let z = tz0 + 3; z <= tz1 - 3; z += 3) {
      grid.fillBox(tx0 - 1, podTop + 1, z, tx0, yRoof + 1, z, towerClad);
      grid.fillBox(tx1, podTop + 1, z, tx1 + 1, yRoof + 1, z, towerClad);
    }
  }
  ring(grid, tower, yRoof + 1, yRoof + 1, towerClad);

  // --- Core: hollow lift shaft, ground to roof -----------------------------------------------
  fillHollowBox(grid, kx0, 2, kz0, kx1, yRoof - 1, kz1, 1, C.Concrete);
  grid.fillBox(kx0 + 1, podSlab(0), kz0 + 1, kx1 - 1, yRoof - 1, kz1 - 1, C.Air);
  grid.fillBox(tcx - 1, 2, kz1, tcx, 5, kz1, C.Air); // ground lobby door
  for (let s = 0; s < nT; s++) grid.fillBox(tcx - 1, tyb(s), kz1, tcx, tyb(s) + 3, kz1, C.Air);

  // --- Crown with Keystone machine room ----------------------------------------------------
  const mrW = rng.int(6, 8);
  const [mx0, mx1] = span(tcx, mrW);
  const [mz0, mz1] = span(tcz, 5);
  grid.fillBox(mx0, yRoof + 1, mz0, mx1, yRoof + 3, mz1, C.Keystone);
  grid.fillBox(mx0 - 1, yRoof + 4, mz0 - 1, mx1 + 1, yRoof + 4, mz1 + 1, towerClad);
  if (crown === 'spire') {
    grid.fillBox(tcx - 1, yRoof + 5, tcz - 1, tcx + 1, yRoof + 6, tcz + 1, C.Concrete);
    grid.fillBox(tcx, yRoof + 7, tcz, tcx, yTop, tcz, C.Rebar);
  } else if (crown === 'frame') {
    for (const [x, z] of [
      [tx0, tz0],
      [tx1, tz0],
      [tx0, tz1],
      [tx1, tz1],
    ] as const) {
      grid.fillBox(x, yRoof + 1, z, x, yRoof + 5, z, towerClad);
    }
    ring(grid, tower, yRoof + 5, yRoof + 5, towerClad);
  } else {
    grid.fillBox(mx0 - 1, yRoof + 4, mz0 - 1, mx1 + 1, yRoof + 4, mz1 + 1, C.Concrete);
    grid.fillBox(tcx - 5, yRoof + 5, tcz - 5, tcx + 5, yRoof + 5, tcz + 5, C.Concrete);
    grid.fillBox(tcx - 2, yRoof + 6, tcz - 2, tcx - 2, yRoof + 6, tcz + 2, C.Sandstone);
    grid.fillBox(tcx + 2, yRoof + 6, tcz - 2, tcx + 2, yRoof + 6, tcz + 2, C.Sandstone);
    grid.fillBox(tcx - 2, yRoof + 6, tcz, tcx + 2, yRoof + 6, tcz, C.Sandstone);
  }

  // --- Podium columns: slender 2x2 retail grid (secondary structure) ------------------------
  const pcols: Array<[number, number]> = [];
  const nxP = Math.round(PW / 10);
  const nzP = Math.round(PD / 10);
  for (let i = 0; i <= nxP; i++) {
    for (let j = 0; j <= nzP; j++) {
      const x = px0 + 1 + Math.round((i * (PW - 3)) / nxP);
      const z = pz0 + 1 + Math.round((j * (PD - 3)) / nzP);
      if (x >= tx0 - 3 && x <= tx1 + 3 && z >= tz0 - 3 && z <= tz1 + 3) continue;
      pcols.push([x, z]);
    }
  }
  for (const [x, z] of pcols) grid.fillBox(x, 2, z, x + 1, podTop - 1, z + 1, C.Concrete);

  // --- Engineered tower corner columns (top-down, then through the podium) ------------------
  const heavy = armor === 'heavy';
  const spineTop = Math.max(tSlab(Math.min(1, nT - 1)), DRILL_REACH_Y + 4);
  const corners = (size: number): Array<[number, number]> => {
    const o = Math.floor(size / 2);
    return [
      [tx0 + o, tz0 + o],
      [tx1 - size + 1 + o, tz0 + o],
      [tx0 + o, tz1 - size + 1 + o],
      [tx1 - size + 1 + o, tz1 - size + 1 + o],
    ];
  };
  let colSize = 2;
  for (let s = nT - 1; s >= 0; s--) {
    const yL = tyb(s) + (towerFacade === 'bands' ? 2 : 1);
    const towerOut: Rect = { x0: tx0 - 1, z0: tz0 - 1, x1: tx1 + 1, z1: tz1 + 1 };
    const load = loadAbove(grid, yL, towerOut);
    const existing = layerStrength(grid, yL, towerOut);
    const area = requiredColumnArea(load, existing, 4, ht, 1.8);
    let size = Math.max(colSize, 2, Math.ceil(Math.sqrt(area)));
    if (heavy && tyb(s) <= spineTop) size = Math.max(size, 5);
    colSize = Math.min(6, size);
    for (const [x, z] of corners(colSize)) fillColumn(grid, x, z, colSize, colSize, tyb(s), tSlab(s) - 1, towerClad);
  }
  const spine = heavy ? spineSize(grid, all, 4) : 0;
  {
    const load = loadAbove(grid, 3, all);
    const existing = layerStrength(grid, 3, all);
    const area = Math.max(0, requiredColumnArea(load, existing, 4, podTop, 1.9) - spine * spine * STEEL_EXTRA_EQ);
    colSize = Math.min(6, Math.max(colSize, 4, Math.ceil(Math.sqrt(area))));
    for (const [x, z] of corners(colSize)) fillColumn(grid, x, z, colSize, colSize, 2, podTop - 1, C.Concrete);
  }
  const tcols = corners(colSize);

  if (heavy) {
    for (const [x, z] of tcols) fillColumn(grid, x, z, spine, spine, 2, spineTop, C.ArmoredSteel);
  } else if (armor === 'light') {
    for (const [x, z] of tcols) {
      if (rng.chance(0.65)) steelSkin(grid, x - 4, 4, z - 4, x + 4, 5, z + 4);
    }
    // armored plate on the core's lobby face
    grid.fillBox(kx0 + 1, 7, kz1, kx1 - 1, 7, kz1, C.ArmoredSteel);
  }

  applyExteriorWeathering(grid, rng, 3, yTop, 0.04);
  grid.markAllDirty();

  const zy = 2 + Math.floor(hp / 2);
  const loadZones: Zone[] = [
    ...tcols.map(([x, z]): Zone => [x, zy, z]),
    [tcx, zy, tcz],
  ];
  const regions: LevelRegion[] = [
    makeRegion('main', 'target', 'Tower & Podium', [all.x0, 2, all.z0], [all.x1, yTop, all.z1]),
  ];
  return { grid, loadZones, playerSpawn: frontSpawn(depth), variant: 'podium', armor, regions };
}

export function buildHighriseArchetype(
  rng: SeededRng,
  _modules: Record<string, VoxBinModuleData>,
  options?: ArchetypeBuildOptions
): ArchetypeBuildResult {
  const variant: HighriseVariant = pickVariant(rng, VARIANTS, options);
  const armor = pickArmor(rng, options, 0.4);
  if (variant === 'carpark') return buildCarpark(rng, armor);
  if (variant === 'podium') return buildPodium(rng, armor);
  return buildOffice(rng, armor);
}
