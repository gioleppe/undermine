import {
  ARCHETYPE_VARIANTS,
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
  type ArchetypeBuildResult,
} from './common';

/**
 * VAULT — armored shells, the C4 showcase.
 *
 * Every variant hides amber Keystone "cores" inside a protective shell that is lifted off the
 * ground by a small, countable set of supports (pedestals, piers, blast walls). Dropping the cores
 * means making those supports fail:
 *  - `none`  : no steel at all (plating becomes Stone / Rebar, same shapes).
 *  - `light` : the shell itself is armored, the supports are plain concrete → drill them.
 *  - `heavy` : every support carries a continuous ArmoredSteel spine from y = 2 up into the shell,
 *              sized from the carried mass so that all spines together hold the shell with the
 *              whole reach band drilled away, but roughly half of them cannot → C4.
 */

type VaultVariant = (typeof ARCHETYPE_VARIANTS.VAULT)[number];
const VARIANTS = ARCHETYPE_VARIANTS.VAULT;

/** Highest layer the brute-force drill sim removes; carried cores must sit above it. */
const DRILL_BAND_TOP = 22;
/** Spine sizing target: support ratio of all spines together vs the mass they carry. */
const SPINE_TARGET_RATIO = 0.12;
const STEEL_STRENGTH = MATERIALS[VoxelMaterial.ArmoredSteel].density * 40;

type Zone = [number, number, number];

interface Palette {
  main: VoxelMaterial;
  trim: VoxelMaterial;
  /** Armor plating (ArmoredSteel unless armor = none). */
  plate: VoxelMaterial;
  /** Thin armored details (bands, rims): ArmoredSteel or Rebar. */
  band: VoxelMaterial;
}

function makePalette(rng: SeededRng, armor: ArmorLevel, stoneChance: number): Palette {
  const main = rng.chance(stoneChance) ? VoxelMaterial.Stone : VoxelMaterial.Concrete;
  const trim = main === VoxelMaterial.Concrete ? VoxelMaterial.Stone : VoxelMaterial.Concrete;
  const steel = armor !== 'none';
  return {
    main,
    trim,
    plate: steel ? VoxelMaterial.ArmoredSteel : VoxelMaterial.Stone,
    band: steel ? VoxelMaterial.ArmoredSteel : VoxelMaterial.Rebar,
  };
}

/**
 * Mass the spines would carry with the whole reach band drilled away: every solid voxel above
 * the band plus the (drill-proof) steel inside it, within an XZ box.
 */
function massAboveBand(grid: VoxelGrid, x0: number, z0: number, x1: number, z1: number): number {
  let mass = 0;
  for (let y = 4; y < grid.height; y++) {
    for (let z = Math.max(0, z0); z <= Math.min(grid.depth - 1, z1); z++) {
      for (let x = Math.max(0, x0); x <= Math.min(grid.width - 1, x1); x++) {
        const m = grid.get(x, y, z);
        if (m === VoxelMaterial.Air || m === VoxelMaterial.Bedrock) continue;
        if (y > DRILL_BAND_TOP || m === VoxelMaterial.ArmoredSteel) mass += MATERIALS[m].density;
      }
    }
  }
  return mass;
}

const SPINE_SHAPES: ReadonlyArray<[number, number]> = [
  [2, 2],
  [3, 2],
  [4, 2],
  [3, 3],
  [4, 3],
  [5, 3],
  [4, 4],
];

/**
 * Smallest spine cross-section [sx, sz] for which `count` spines together still carry `mass`
 * at SPINE_TARGET_RATIO (comfortably above the 0.08 failure line), so that losing about half
 * of them drops the ratio below it.
 */
function spineSize(mass: number, count: number): [number, number] {
  for (const shape of SPINE_SHAPES) {
    const ratio = (shape[0] * shape[1] * count * STEEL_STRENGTH) / Math.max(1, mass);
    if (ratio >= SPINE_TARGET_RATIO) return shape;
  }
  return SPINE_SHAPES[SPINE_SHAPES.length - 1];
}

function fillSpine(
  grid: VoxelGrid,
  cx: number,
  cz: number,
  size: [number, number],
  yTop: number
): void {
  const x0 = cx - Math.floor((size[0] - 1) / 2);
  const z0 = cz - Math.floor((size[1] - 1) / 2);
  grid.fillBox(x0, 2, z0, x0 + size[0] - 1, yTop, z0 + size[1] - 1, VoxelMaterial.ArmoredSteel);
}

/** Replaces exposed Concrete/Stone with Sandstone only inside an XZ box (keeps supports honest). */
function weatherBox(
  grid: VoxelGrid,
  rng: SeededRng,
  x0: number,
  z0: number,
  x1: number,
  z1: number,
  y0: number,
  y1: number,
  chance: number
): void {
  for (let y = Math.max(2, y0); y <= Math.min(grid.height - 2, y1); y++) {
    for (let z = Math.max(1, z0); z <= Math.min(grid.depth - 2, z1); z++) {
      for (let x = Math.max(1, x0); x <= Math.min(grid.width - 2, x1); x++) {
        const m = grid.get(x, y, z);
        if (m !== VoxelMaterial.Concrete && m !== VoxelMaterial.Stone) continue;
        const exposed =
          grid.get(x - 1, y, z) === VoxelMaterial.Air ||
          grid.get(x + 1, y, z) === VoxelMaterial.Air ||
          grid.get(x, y, z - 1) === VoxelMaterial.Air ||
          grid.get(x, y, z + 1) === VoxelMaterial.Air ||
          grid.get(x, y + 1, z) === VoxelMaterial.Air;
        if (exposed && rng.chance(chance)) grid.set(x, y, z, VoxelMaterial.Sandstone);
      }
    }
  }
}

// ---------------------------------------------------------------------------------------------
// STRONGROOM — bank hall with a raised, armor-plated strongroom on six pedestals.
// ---------------------------------------------------------------------------------------------

function buildStrongroom(rng: SeededRng, armor: ArmorLevel): ArchetypeBuildResult {
  const pal = makePalette(rng, armor, 0.35);
  const bw = rng.int(26, 30); // strongroom width (x)
  const bd = rng.int(21, 24); // strongroom depth (z)
  const bh = rng.int(21, 24); // strongroom height
  const legH = rng.int(10, 12); // clearance under the strongroom
  const legSx = rng.int(9, 10); // pedestal size (x)
  const legSz = 8; // pedestal size (z)
  const ct = 2; // concrete behind the plating
  const hw = 2; // hall wall thickness
  const gx = rng.int(7, 9); // aisle beside the strongroom
  const gzb = rng.int(5, 7); // gap behind
  const gzf = rng.int(11, 14); // banking floor in front
  const hallTop = rng.int(19, 21);
  const pedimentH = rng.int(6, 8);

  const hallW = bw + 2 * gx + 2 * hw;
  const hallD = bd + gzb + gzf + 2 * hw;
  const by0 = 2 + legH;
  const by1 = by0 + bh - 1;
  const [width, height, depth] = clampGridSize(hallW + 24, by1 + 8, hallD + 26);
  const grid = createGroundedGrid(width, height, depth);

  const hx0 = Math.floor((width - hallW) / 2);
  const hx1 = hx0 + hallW - 1;
  const hz0 = 11;
  const hz1 = hz0 + hallD - 1;
  const bx0 = hx0 + hw + gx;
  const bx1 = bx0 + bw - 1;
  const bz0 = hz0 + hw + gzb;
  const bz1 = bz0 + bd - 1;
  const bcx = Math.floor((bx0 + bx1) / 2);

  // --- Bank hall -----------------------------------------------------------------------------
  // Side + back walls (the front is a colonnade).
  grid.fillBox(hx0, 2, hz0, hx1, hallTop, hz0 + hw - 1, pal.main);
  grid.fillBox(hx0, 2, hz0, hx0 + hw - 1, hallTop, hz1 - 3, pal.main);
  grid.fillBox(hx1 - hw + 1, 2, hz0, hx1, hallTop, hz1 - 3, pal.main);
  // Plinth course and back-wall pilasters.
  grid.fillBox(hx0 - 1, 2, hz0 - 1, hx1 + 1, 3, hz0 - 1, pal.trim);
  grid.fillBox(hx0 - 1, 2, hz0, hx0 - 1, 3, hz1 - 3, pal.trim);
  grid.fillBox(hx1 + 1, 2, hz0, hx1 + 1, 3, hz1 - 3, pal.trim);
  const pilPitch = rng.int(6, 8);
  for (let x = hx0 + 3; x <= hx1 - 4; x += pilPitch) {
    grid.fillBox(x, 2, hz0 - 1, x + 1, hallTop - 2, hz0 - 1, pal.trim);
  }
  // Tall side windows.
  const winPitch = rng.int(5, 7);
  const winTop = hallTop - rng.int(4, 5);
  for (let z = hz0 + 4; z <= hz1 - 8; z += winPitch) {
    grid.fillBox(hx0, 6, z, hx0 + hw - 1, winTop, z + 1, VoxelMaterial.Air);
    grid.fillBox(hx1 - hw + 1, 6, z, hx1, winTop, z + 1, VoxelMaterial.Air);
  }
  // Front colonnade on a stylobate step.
  grid.fillBox(hx0, 2, hz1 - 3, hx1, 2, hz1 + 1, pal.trim);
  // Tetrastyle or hexastyle portico: even count → central entrance bay, bays ≥ ~6 voxels clear.
  const cols = Math.floor((hallW - 3) / rng.int(10, 12)) + 1;
  const colCount = Math.max(4, cols % 2 === 0 ? cols : cols - 1);
  for (let i = 0; i < colCount; i++) {
    const x = hx0 + Math.round((i * (hallW - 3)) / (colCount - 1));
    grid.fillBox(x, 3, hz1 - 2, x + 2, hallTop - 3, hz1, pal.main);
    grid.fillBox(x - 1, hallTop - 3, hz1 - 3, x + 3, hallTop - 3, hz1 + 1, pal.trim); // capital
    grid.fillBox(x - 1, 3, hz1 - 3, x + 3, 3, hz1 + 1, pal.trim); // base
  }
  // Entablature, roof slab with a light well around the strongroom, cornice, parapet.
  grid.fillBox(hx0, hallTop - 2, hz1 - 3, hx1, hallTop, hz1 + 1, pal.trim);
  grid.fillBox(hx0, hallTop, hz0, hx1, hallTop, hz1, pal.main);
  for (let z = hz0 + 4; z <= hz1 - 5; z += 6) grid.fillBox(hx0, hallTop - 1, z, hx1, hallTop - 1, z + 1, pal.trim); // roof beams
  grid.fillBox(bx0 - 3, hallTop - 1, bz0 - 3, bx1 + 3, hallTop + 1, bz1 + 5, VoxelMaterial.Air);
  grid.fillBox(hx0 - 1, hallTop, hz0 - 1, hx1 + 1, hallTop, hz0 - 1, pal.trim); // cornice
  grid.fillBox(hx0 - 1, hallTop, hz0, hx0 - 1, hallTop, hz1 + 1, pal.trim);
  grid.fillBox(hx1 + 1, hallTop, hz0, hx1 + 1, hallTop, hz1 + 1, pal.trim);
  for (let x = hx0; x <= hx1; x++) {
    if ((x - hx0) % 3 === 2) continue;
    grid.set(x, hallTop + 1, hz0, pal.trim);
  }
  for (let z = hz0; z <= hz1 - 4; z++) {
    if ((z - hz0) % 3 === 2) continue;
    grid.set(hx0, hallTop + 1, z, pal.trim);
    grid.set(hx1, hallTop + 1, z, pal.trim);
  }
  // Stepped pediment over the portico.
  const pedHalf = Math.floor(hallW * rng.range(0.32, 0.4));
  const hcx = Math.floor((hx0 + hx1) / 2);
  for (let k = 0; k < pedimentH; k++) {
    const half = Math.round(pedHalf * (1 - k / pedimentH));
    if (half < 1) break;
    grid.fillBox(hcx - half, hallTop + 1 + k, hz1 - 1, hcx + half, hallTop + 1 + k, hz1, pal.trim);
  }

  // --- Strongroom on pedestals --------------------------------------------------------------
  // Four squat pedestals, inset from the corners so the armored box visibly overhangs them.
  const legs: Array<[number, number]> = [];
  for (const lz of [bz1 - legSz - 1, bz0 + 1]) {
    for (const lx of [bx0 + 1, bx1 - legSx - 1]) legs.push([lx, lz]); // front row first
  }
  for (const [lx, lz] of legs) {
    grid.fillBox(lx, 2, lz, lx + legSx - 1, by0 - 1, lz + legSz - 1, pal.main);
    grid.fillBox(lx - 1, 2, lz - 1, lx + legSx, 3, lz + legSz, pal.trim); // footing
    grid.fillBox(lx - 1, by0 - 2, lz - 1, lx + legSx, by0 - 1, lz + legSz, pal.trim); // bearing cap
  }

  // Armored box: plating skin + concrete lining, hollow chamber.
  grid.fillBox(bx0, by0, bz0, bx1, by1, bz1, pal.plate);
  grid.fillBox(bx0 + 1, by0 + 1, bz0 + 1, bx1 - 1, by1 - 1, bz1 - 1, pal.main);
  const t = 1 + ct;
  grid.fillBox(bx0 + t, by0 + t, bz0 + t, bx1 - t, by1 - t, bz1 - t, VoxelMaterial.Air);
  // Riveted straps (horizontal bands) around the box.
  for (const y of [by0 + Math.floor(bh / 3), by0 + Math.floor((2 * bh) / 3)]) {
    grid.fillBox(bx0 - 1, y, bz0 - 1, bx1 + 1, y, bz1 + 1, pal.band);
    grid.fillBox(bx0, y, bz0, bx1, y, bz1, pal.plate);
    grid.fillBox(bx0 + 1, y, bz0 + 1, bx1 - 1, y, bz1 - 1, pal.main);
    grid.fillBox(bx0 + t, y, bz0 + t, bx1 - t, y, bz1 - t, VoxelMaterial.Air);
  }
  // Round vault door on the +Z face: disc, rim, hinge block and a spoked handwheel.
  const doorR = Math.min(Math.floor(bw / 2) - 3, Math.floor(bh / 2) - 3, rng.int(7, 9));
  const dcy = by0 + Math.floor(bh / 2);
  for (let y = dcy - doorR - 1; y <= dcy + doorR + 1; y++) {
    for (let x = bcx - doorR - 1; x <= bcx + doorR + 1; x++) {
      const d = Math.hypot(x - bcx, y - dcy);
      if (d <= doorR + 0.5) grid.set(x, y, bz1 + 1, pal.band);
      if ((d > doorR - 1.2 && d <= doorR + 0.5) || d <= 1.5) grid.set(x, y, bz1 + 2, pal.band);
    }
  }
  grid.fillBox(bcx - doorR - 3, dcy - 3, bz1 + 1, bcx - doorR - 1, dcy + 3, bz1 + 2, pal.band);
  for (let k = -3; k <= 3; k++) {
    grid.set(bcx + k, dcy, bz1 + 3, pal.band);
    grid.set(bcx, dcy + k, bz1 + 3, pal.band);
  }

  // Bullion core on a plinth against the back wall, above the drill band.
  const coreY0 = Math.max(DRILL_BAND_TOP + 1, by0 + t + 4);
  const coreW = rng.int(6, 8);
  const coreD = 4;
  const czBack = bz0 + t;
  const kx0 = bcx - Math.floor(coreW / 2);
  const kx1 = kx0 + coreW - 1;
  grid.fillBox(kx0 - 1, by0 + t, czBack, kx1 + 1, coreY0 - 1, czBack + coreD, pal.trim);
  for (let k = 0; k < 4; k++) {
    const shrink = k >> 1; // stepped bullion stack
    grid.fillBox(kx0 + shrink, coreY0 + k, czBack, kx1 - shrink, coreY0 + k, czBack + coreD - 1, VoxelMaterial.Keystone);
  }

  applyExteriorWeathering(grid, rng, 4, hallTop + pedimentH, rng.range(0.03, 0.07));
  // Pedestals get a little patchy spalling too (they are the drill targets).
  for (const [lx, lz] of legs) {
    weatherBox(grid, rng, lx - 1, lz - 1, lx + legSx, lz + legSz, 4, by0 - 3, 0.1);
  }

  // Heavy: steel spines through every pedestal up into the floor plate.
  const zones: Zone[] = [];
  const zoneY = 2 + Math.floor(legH / 2);
  const spine = spineSize(massAboveBand(grid, bx0 - 2, bz0 - 2, bx1 + 4, bz1 + 4), legs.length);
  for (const [lx, lz] of legs) {
    const cx = lx + Math.floor(legSx / 2);
    const cz = lz + Math.floor(legSz / 2);
    if (armor === 'heavy') fillSpine(grid, cx, cz, spine, by0 + t);
    zones.push([cx, zoneY, cz]);
  }

  const regions: LevelRegion[] = [
    makeRegion('strongroom', 'target', 'Raised strongroom', [bx0, by0, bz0], [bx1, by1, bz1 + 3]),
  ];
  grid.markAllDirty();
  return { grid, loadZones: zones, playerSpawn: frontSpawn(depth), regions };
}

// ---------------------------------------------------------------------------------------------
// REACTOR — domed containment on an arcade of buttressed piers, core vessel hung from the
// polar-crane girders.
// ---------------------------------------------------------------------------------------------

function buildReactor(rng: SeededRng, armor: ArmorLevel): ArchetypeBuildResult {
  const pal = makePalette(rng, armor, 0.3);
  const R = rng.int(22, 26); // drum outer radius
  const wallT = 3;
  const Ri = R - wallT;
  const piers = 6;
  const pierArc = rng.int(13, 15); // tangential width of each pier (wall part)
  const butW = rng.int(7, 8); // buttress width
  const butOut = 4; // buttress projection
  const arcadeTop = rng.int(11, 13);
  const archRise = rng.int(2, 4);
  const ySpring = rng.int(36, 39);
  const domeRise = Math.round(R * rng.range(0.38, 0.5));
  const domeT = 2;
  const rv = rng.int(6, 7); // vessel radius
  const rotation = rng.chance(0.5) ? Math.PI / piers : 0; // 0 → opening centred on +Z

  const span = 2 * (R + butOut + 2);
  const [width, height, depth] = clampGridSize(span + 22, ySpring + domeRise + 12, span + 24);
  const grid = createGroundedGrid(width, height, depth);
  const cx = Math.floor(width / 2);
  const cz = Math.floor(depth / 2) - 2;

  // Pier angles: with rotation 0 the +Z axis (90°) falls between two piers.
  const pierAngles: number[] = [];
  for (let i = 0; i < piers; i++) pierAngles.push(rotation + (i * 2 * Math.PI) / piers);
  const angDist = (a: number, b: number): number => {
    let d = Math.abs(a - b) % (2 * Math.PI);
    if (d > Math.PI) d = 2 * Math.PI - d;
    return d;
  };
  const halfPierAng = pierArc / 2 / R;
  const openHalf = Math.PI / piers - halfPierAng;

  // Drum (with the arcade cut out of its base) + buttresses.
  for (let y = 2; y < ySpring; y++) {
    for (let z = cz - R - butOut - 1; z <= cz + R + butOut + 1; z++) {
      for (let x = cx - R - butOut - 1; x <= cx + R + butOut + 1; x++) {
        const dx = x - cx;
        const dz = z - cz;
        const r = Math.hypot(dx, dz);
        const ang = Math.atan2(dz, dx);
        let nearest = 0;
        let nearestD = Infinity;
        for (let i = 0; i < piers; i++) {
          const d = angDist(ang, pierAngles[i]);
          if (d < nearestD) {
            nearestD = d;
            nearest = i;
          }
        }
        let mat: VoxelMaterial | null = null;
        if (r >= Ri - 0.5 && r <= R + 0.5) {
          mat = pal.main;
          if (nearestD > halfPierAng && y <= arcadeTop + archRise) {
            const u = Math.min(1, (nearestD - halfPierAng) / Math.max(0.01, openHalf));
            const head = arcadeTop + Math.round(archRise * Math.sqrt(Math.max(0, 1 - (1 - u) * (1 - u))));
            if (y <= head) mat = null;
          }
        }
        // Buttress: radial rib on the pier axis, stepping in above the arcade.
        const th = pierAngles[nearest];
        const rad = dx * Math.cos(th) + dz * Math.sin(th);
        const tan = -dx * Math.sin(th) + dz * Math.cos(th);
        const out = y <= arcadeTop + archRise + 2 ? butOut : Math.max(1, butOut - 2);
        const bw = y <= arcadeTop + archRise + 2 ? butW : butW - 2;
        if (rad >= Ri && rad <= R + out && Math.abs(tan) <= bw / 2) mat = mat ?? pal.trim;
        if (mat !== null) grid.set(x, y, z, mat);
      }
    }
  }
  // Ring beam over the arcade, cornice at the springing line.
  fillCylinderRing(grid, cx, cz, arcadeTop + archRise + 1, arcadeTop + archRise + 2, R + 1, Ri, pal.trim);
  fillCylinderRing(grid, cx, cz, ySpring - 2, ySpring - 1, R + 1.5, Ri, pal.trim);

  // Shallow spherical dome.
  const Rs = (R * R + domeRise * domeRise) / (2 * domeRise);
  const sy = ySpring + domeRise - Rs;
  for (let y = ySpring; y <= ySpring + domeRise; y++) {
    for (let z = cz - R - 1; z <= cz + R + 1; z++) {
      for (let x = cx - R - 1; x <= cx + R + 1; x++) {
        const d = Math.hypot(x - cx, y - sy, z - cz);
        if (d <= Rs + 0.5 && d >= Rs - domeT - 0.5 && Math.hypot(x - cx, z - cz) <= R + 0.5) {
          grid.set(x, y, z, pal.main);
        }
      }
    }
  }
  // Crown vent lantern.
  const crownY = ySpring + domeRise;
  fillCylinderRing(grid, cx, cz, crownY - 1, crownY + 3, 3.2, 1.6, pal.trim);
  fillCylinderRing(grid, cx, cz, crownY + 4, crownY + 4, 4.2, 0, pal.trim);

  // Inner steel liner band (heavy) / trim band.
  const linerY = arcadeTop + archRise + 4;
  fillCylinderRing(grid, cx, cz, linerY, linerY + 2, Ri + 0.4, Ri - 1, armor === 'heavy' ? VoxelMaterial.ArmoredSteel : pal.trim);

  // Equipment hatch on +Z: round opening above the front arcade with a protruding collar.
  const hatchR = rng.int(4, 5);
  const hatchY = arcadeTop + archRise + 3 + hatchR;
  for (let y = hatchY - hatchR - 3; y <= hatchY + hatchR + 3; y++) {
    for (let x = cx - hatchR - 3; x <= cx + hatchR + 3; x++) {
      const d = Math.hypot(x - cx, y - hatchY);
      const dx = x - cx;
      const zIn = cz + Math.floor(Math.sqrt(Math.max(0, Ri * Ri - dx * dx))) - 1;
      const zOut = cz + Math.ceil(Math.sqrt(Math.max(0, R * R - dx * dx)));
      if (d < hatchR) {
        grid.fillBox(x, y, zIn, x, y, zOut + 4, VoxelMaterial.Air);
      } else if (d <= hatchR + 2) {
        grid.fillBox(x, y, zOut - 1, x, y, zOut + 3, pal.band);
      }
    }
  }

  // Polar-crane ring girder + cross girders, vessel hung from their crossing.
  const girderY = ySpring - 6;
  fillCylinderRing(grid, cx, cz, girderY, girderY + 2, Ri + 0.5, Ri - 3, pal.trim);
  grid.fillBox(cx - Ri + 1, girderY, cz - 1, cx + Ri - 1, girderY + 2, cz + 1, pal.trim);
  grid.fillBox(cx - 1, girderY, cz - Ri + 1, cx + 1, girderY + 2, cz + Ri - 1, pal.trim);
  const vTop = girderY - 3;
  grid.fillBox(cx - 1, vTop, cz - 1, cx + 1, girderY - 1, cz + 1, pal.band);
  const vh = rng.int(11, 13);
  const vBot = vTop - vh + 1;
  const vesselMat = armor === 'none' ? VoxelMaterial.Stone : VoxelMaterial.ArmoredSteel;
  fillCylinderRing(grid, cx, cz, vBot, vTop, rv, rv - 2, vesselMat);
  fillCylinderRing(grid, cx, cz, vTop - 1, vTop, rv, 0, vesselMat);
  fillCylinderRing(grid, cx, cz, vBot, vBot + 1, rv - 1, 0, vesselMat);
  fillCylinderRing(grid, cx, cz, vBot - 1, vBot - 1, rv - 3, 0, vesselMat);
  // Nozzle ring.
  fillCylinderRing(grid, cx, cz, vTop - 3, vTop - 3, rv + 1, rv - 1, pal.band);
  // Amber core filling the vessel above the drill band.
  const coreY0 = Math.max(DRILL_BAND_TOP + 1, vBot + 2);
  const coreLayers = Math.min(rv <= 6 ? 3 : 2, vTop - 1 - coreY0);
  fillCylinderRing(grid, cx, cz, coreY0, coreY0 + coreLayers - 1, rv - 1.6, 0, VoxelMaterial.Keystone);

  applyExteriorWeathering(grid, rng, arcadeTop + 4, ySpring + domeRise, rng.range(0.03, 0.06));
  weatherBox(grid, rng, 0, 0, width - 1, depth - 1, 2, arcadeTop, 0.06);

  // Load zones / heavy spines in every pier.
  const zones: Zone[] = [];
  const spine = spineSize(massAboveBand(grid, 0, 0, width - 1, depth - 1), piers);
  const radMid = R - 1; // inside the wall, just behind the buttress face
  // Order: front piers first so the C4 budget goes where the player starts.
  const order = pierAngles
    .map((a, i) => ({ a, i }))
    .sort((p, q) => Math.sin(q.a) - Math.sin(p.a));
  for (const { a } of order) {
    const px = Math.round(cx + Math.cos(a) * radMid);
    const pz = Math.round(cz + Math.sin(a) * radMid);
    if (armor === 'heavy') fillSpine(grid, px, pz, spine, arcadeTop + archRise + 12);
    zones.push([px, 2 + Math.floor(arcadeTop / 2), pz]);
  }

  const regions: LevelRegion[] = [
    makeRegion('core_vessel', 'target', 'Reactor core vessel', [cx - rv, vBot - 1, cz - rv], [cx + rv, girderY + 2, cz + rv]),
  ];
  grid.markAllDirty();
  return { grid, loadZones: zones, playerSpawn: frontSpawn(depth), regions };
}

// ---------------------------------------------------------------------------------------------
// MAGAZINE — three barrel-vaulted cells under one thick roof slab, carried by four blast walls.
// ---------------------------------------------------------------------------------------------

function buildMagazine(rng: SeededRng, armor: ArmorLevel): ArchetypeBuildResult {
  const pal = makePalette(rng, armor, 0.4);
  const cells = 3;
  const cw = rng.int(14, 17); // cell clear width
  const wt = rng.int(5, 6); // blast wall thickness
  const D = rng.int(13, 15); // wall / cell depth (one C4 sphere spans it)
  const yS = rng.int(19, 20); // vault springing line
  const rise = rng.int(10, 11); // vault rise
  const crownT = 3;
  const slabT = 3;
  const overF = rng.int(2, 4); // roof canopy over the doors
  const fin = rng.int(0, 4); // free-standing blast traverses in front of the walls

  const W = cells * cw + (cells + 1) * wt;
  const roofTop = yS + rise + crownT + slabT - 1;
  const [width, height, depth] = clampGridSize(W + 24, roofTop + 12, D + Math.max(overF, fin + 2) + 30);
  const grid = createGroundedGrid(width, height, depth);
  const x0 = Math.floor((width - W) / 2);
  const x1 = x0 + W - 1;
  const z0 = 11;
  const z1 = z0 + D - 1;

  const wallX: number[] = [];
  for (let i = 0; i <= cells; i++) wallX.push(x0 + i * (cw + wt));
  const cellX0 = (i: number): number => wallX[i] + wt;
  const cellX1 = (i: number): number => wallX[i + 1] - 1;

  // Blast walls; optional low free-standing traverses (stepped) in front of each wall end.
  for (const wx of wallX) {
    grid.fillBox(wx, 2, z0, wx + wt - 1, yS - 1, z1, pal.main);
    if (fin > 1) {
      grid.fillBox(wx, 2, z1 + 2, wx + wt - 1, 7, z1 + 1 + fin, pal.trim);
      grid.fillBox(wx, 8, z1 + 2, wx + wt - 1, 9, z1 + fin, pal.trim);
    }
    grid.fillBox(wx, 2, z0 - 1, wx + wt - 1, 3, z0 - 1, pal.trim); // rear footing
  }
  // Vault mass + roof slab, then carve the elliptical intrados of each cell.
  grid.fillBox(x0, yS, z0, x1, roofTop - slabT, z1, pal.main);
  grid.fillBox(x0 - 1, roofTop - slabT + 1, z0 - 1, x1 + 1, roofTop, z1 + overF, pal.trim);
  const a = cw / 2;
  for (let i = 0; i < cells; i++) {
    const xc = (cellX0(i) + cellX1(i)) / 2;
    for (let y = yS; y <= yS + rise; y++) {
      for (let x = cellX0(i); x <= cellX1(i); x++) {
        const u = (x - xc) / a;
        const v = (y - yS + 0.5) / rise;
        if (u * u + v * v < 1) grid.fillBox(x, y, z0, x, y, z1, VoxelMaterial.Air);
      }
    }
  }
  // Roof edge upstand.
  for (let x = x0 - 1; x <= x1 + 1; x++) {
    if ((x - x0) % 4 !== 3) grid.set(x, roofTop + 1, z1 + overF, pal.trim);
  }

  // Per-cell fittings.
  const lintelMat = pal.band;
  const rackY = Math.max(DRILL_BAND_TOP + 1, yS + 3);
  for (let i = 0; i < cells; i++) {
    const cx0 = cellX0(i);
    const cx1 = cellX1(i);
    const xc = Math.floor((cx0 + cx1) / 2);
    // Hanging rear blast curtain: closes the vault end, clear of the floor and the walls.
    for (let y = 4; y <= yS + rise; y++) {
      for (let x = cx0 + 1; x <= cx1 - 1; x++) {
        if (grid.get(x, y, z0) !== VoxelMaterial.Air) continue;
        grid.fillBox(x, y, z0, x, y, z0 + 1, y >= yS ? pal.main : pal.trim);
      }
    }
    // Door frame: armored lintel + partly lowered shutter.
    grid.fillBox(cx0, yS - 3, z1 - 1, cx1, yS - 1, z1 + 1, lintelMat);
    const shutter = rng.int(0, 3);
    if (shutter > 0) grid.fillBox(cx0 + 1, yS - 3 - shutter, z1, cx1 - 1, yS - 4, z1, lintelMat);
    // Raised rack at the back of the cell, hung from the vault crown.
    const rackZ0 = z0 + 2;
    const rackZ1 = rackZ0 + rng.int(4, 5);
    grid.fillBox(cx0, rackY, rackZ0, cx1, rackY + 1, rackZ1, pal.trim);
    for (const hx of [cx0 + 2, cx1 - 2]) {
      for (let y = rackY + 2; y <= yS + rise; y++) {
        if (grid.get(hx, y, rackZ1) !== VoxelMaterial.Air) break;
        grid.set(hx, y, rackZ1, pal.band);
      }
    }
    // Amber crates stacked on the rack (stack narrows with the vault).
    const halfAt = (y: number): number => {
      const v = (y - yS + 0.5) / rise;
      return a * Math.sqrt(Math.max(0, 1 - v * v)) - 0.6;
    };
    const stackH = 3;
    for (let k = 0; k < stackH; k++) {
      const y = rackY + 2 + k;
      const half = Math.min(3, Math.floor(halfAt(y)) - 1);
      if (half < 1) break;
      grid.fillBox(xc - half + 1, y, rackZ0 + 1, xc + half, y, rackZ0 + 3, VoxelMaterial.Keystone);
    }
    // Ventilation stack on the roof.
    if (rng.chance(0.7)) {
      const vz = Math.floor((z0 + z1) / 2) + rng.int(-2, 2);
      grid.fillBox(xc - 1, roofTop + 1, vz - 1, xc + 1, roofTop + 4, vz + 1, pal.main);
      grid.fillBox(xc - 2, roofTop + 5, vz - 2, xc + 2, roofTop + 5, vz + 2, pal.trim);
    }
  }

  applyExteriorWeathering(grid, rng, yS, roofTop, rng.range(0.03, 0.07));
  weatherBox(grid, rng, x0, z0, x1, z1 + fin + 1, 3, yS - 4, 0.05);

  // Spines through every blast wall (heavy); load zones at wall centres.
  const zones: Zone[] = [];
  const spine = spineSize(massAboveBand(grid, x0 - 2, z0 - 2, x1 + 2, z1 + overF + 2), wallX.length);
  const zoneZ = Math.floor((z0 + z1) / 2);
  // Interior blast walls first (they carry two cells each), then the end walls.
  const order = [1, 2, 0, 3];
  for (const wi of order) {
    const wcx = wallX[wi] + Math.floor(wt / 2);
    if (armor === 'heavy') fillSpine(grid, wcx, zoneZ, spine, yS + rise);
    zones.push([wcx, 8, zoneZ]);
  }

  const regions: LevelRegion[] = [
    makeRegion('magazine_cells', 'target', 'Magazine cells', [cellX0(0), 2, z0], [cellX1(cells - 1), yS + rise, z1]),
  ];
  grid.markAllDirty();
  return { grid, loadZones: zones, playerSpawn: frontSpawn(depth), regions };
}

export function buildVaultArchetype(
  rng: SeededRng,
  _modules: Record<string, VoxBinModuleData>,
  options?: ArchetypeBuildOptions
): ArchetypeBuildResult {
  const variant: VaultVariant = pickVariant(rng, VARIANTS, options);
  const armor = pickArmor(rng, options, 1);
  let built: ArchetypeBuildResult;
  switch (variant) {
    case 'strongroom':
      built = buildStrongroom(rng, armor);
      break;
    case 'reactor':
      built = buildReactor(rng, armor);
      break;
    case 'magazine':
    default:
      built = buildMagazine(rng, armor);
      break;
  }
  return { ...built, variant, armor };
}
