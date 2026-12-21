import {
  ARCHETYPE_VARIANTS,
  VoxelMaterial,
  type ArchetypeBuildOptions,
  type SeededRng,
  type VoxBinModuleData,
} from '../../core';
import type { VoxelGrid } from '../../voxel/voxelGrid';

import {
  clampGridSize,
  createGroundedGrid,
  frontSpawn,
  pickArmor,
  pickVariant,
  stampIfAvailable,
  type ArchetypeBuildResult,
} from './common';
export type { ArchetypeBuildResult } from './common';
import {
  HEAVY_REACH_Y,
  massAbove,
  steelSpineSide,
  addSteelSpine,
  structureTargetRegion,
} from './armor';

function applyStrataAndWeathering(
  grid: VoxelGrid,
  rng: SeededRng,
  primaryMat: VoxelMaterial,
  bandStartY: number,
  bandHeight: number
): void {
  const bandEndY = Math.min(grid.height - 2, bandStartY + bandHeight);
  for (let y = bandStartY; y <= bandEndY; y++) {
    for (let z = 0; z < grid.depth; z++) {
      for (let x = 0; x < grid.width; x++) {
        const m = grid.get(x, y, z) as VoxelMaterial;
        if (m === primaryMat || m === VoxelMaterial.Concrete || m === VoxelMaterial.Stone) {
          if (rng.chance(0.72)) {
            grid.set(x, y, z, VoxelMaterial.Sandstone);
          }
        }
      }
    }
  }

  // Subtle exterior skin material weathering only (preserves structural integrity)
  for (let y = 3; y < grid.height - 1; y++) {
    for (let z = 1; z < grid.depth - 1; z++) {
      for (let x = 1; x < grid.width - 1; x++) {
        const m = grid.get(x, y, z) as VoxelMaterial;
        if (m !== VoxelMaterial.Concrete && m !== VoxelMaterial.Stone) continue;
        const isExposed =
          grid.get(x - 1, y, z) === VoxelMaterial.Air ||
          grid.get(x + 1, y, z) === VoxelMaterial.Air ||
          grid.get(x, y, z - 1) === VoxelMaterial.Air ||
          grid.get(x, y, z + 1) === VoxelMaterial.Air;
        if (!isExposed) continue;
        const r = rng.next();
        if (r < 0.08) {
          grid.set(x, y, z, VoxelMaterial.Sandstone);
        } else if (r < 0.13 && primaryMat === VoxelMaterial.Concrete) {
          grid.set(x, y, z, VoxelMaterial.Stone);
        }
      }
    }
  }
}

/**
 * ARCH — keystones and piers.
 * - single:  one arch on two piers.
 * - paired:  two arches sharing a central pier.
 * - stacked: a second, narrower arch tier on top.
 *
 * Armor: light = Armored Steel collars on the pier seats (drill around them);
 * heavy = two steel spines per pier running from the bedrock into the crown beam,
 * the outer buttresses are dropped (they would be an unarmored load path).
 */
export function buildArchArchetype(
  rng: SeededRng,
  modules: Record<string, VoxBinModuleData>,
  options?: ArchetypeBuildOptions
): ArchetypeBuildResult {
  const layout = pickVariant(rng, ARCHETYPE_VARIANTS.ARCH, options);
  const armor = pickArmor(rng, options, 0.4);
  const heavy = armor === 'heavy';
  const roofStyle = rng.pick(['flat', 'stepped', 'pyramid'] as const);
  const useFluted = rng.chance(0.5);
  const useButtress = rng.chance(0.75) && !heavy;
  const mainMat = rng.chance(0.65) ? VoxelMaterial.Concrete : VoxelMaterial.Stone;
  const trimMat = mainMat === VoxelMaterial.Concrete ? VoxelMaterial.Stone : VoxelMaterial.Concrete;
  const pillarName = useFluted ? 'pillar_fluted' : 'pillar_square';

  const padX = useButtress ? 16 : 10;
  const padZ = 10;
  const bayWidth = rng.int(24, 30); // outer-to-outer roughly 28..34
  const pierW = 10;
  const pierD = rng.pick([10, 12] as const);
  // Heavy arches sit high so the crown is well above the drill reach band.
  const lowerPierTopY = heavy ? rng.int(20, 22) : rng.int(16, 22);

  const spansX = layout === 'paired' ? 2 : 1;
  const totalArchW = spansX === 2 ? bayWidth * 2 - pierW + 10 : bayWidth + 4;
  const upperExtraH = layout === 'stacked' ? rng.int(16, 20) : 0;

  const [width, height, depth] = clampGridSize(
    totalArchW + padX * 2,
    lowerPierTopY + 18 + upperExtraH + 14,
    pierD + padZ * 2 + 6
  );

  const grid = createGroundedGrid(width, height, depth);

  const baseZ = Math.floor((depth - pierD) / 2);
  const startX = Math.floor((width - totalArchW) / 2);
  const loadZones: Array<[number, number, number]> = [];

  // Build piers for each bay
  const pierXs: number[] = [];
  if (spansX === 1) {
    pierXs.push(startX);
    pierXs.push(startX + totalArchW - pierW);
  } else {
    pierXs.push(startX);
    pierXs.push(startX + Math.floor((totalArchW - pierW) / 2));
    pierXs.push(startX + totalArchW - pierW);
  }

  for (const px of pierXs) {
    // Grounding plinth collar on top of bedrock
    grid.fillBox(px, 2, baseZ, px + pierW - 1, 4, baseZ + pierD - 1, trimMat);
    stampIfAvailable(grid, modules, pillarName, px, 2, baseZ, {
      materialOverride: mainMat,
    });
    // Ensure solid core through lower pier height up to arch seating
    grid.fillBox(px + 1, 2, baseZ + 1, px + pierW - 2, lowerPierTopY, baseZ + pierD - 2, mainMat);
    // Cap collar at arch seating
    grid.fillBox(px, lowerPierTopY - 2, baseZ, px + pierW - 1, lowerPierTopY, baseZ + pierD - 1, trimMat);
    if (!heavy) {
      loadZones.push([px + Math.floor(pierW / 2), Math.min(6, lowerPierTopY - 1), baseZ + Math.floor(pierD / 2)]);
    }
  }

  // Optional outer buttresses
  if (useButtress) {
    const leftButtX = Math.max(2, pierXs[0] - 11);
    stampIfAvailable(grid, modules, 'buttress', leftButtX, 2, baseZ + 1, {
      rotationY: 2,
      materialOverride: trimMat,
    });
    grid.fillBox(leftButtX + 2, 2, baseZ + 2, pierXs[0] + 1, 8, baseZ + pierD - 3, trimMat);

    const rightPierEnd = pierXs[pierXs.length - 1] + pierW;
    const rightButtX = Math.min(width - 15, rightPierEnd - 3);
    stampIfAvailable(grid, modules, 'buttress', rightButtX, 2, baseZ + 1, {
      rotationY: 0,
      materialOverride: trimMat,
    });
    grid.fillBox(rightPierEnd - 2, 2, baseZ + 2, rightButtX + 9, 8, baseZ + pierD - 3, trimMat);
  }

  // Stamp arch spans across every bay
  const archBaseY = lowerPierTopY - 3;
  for (let i = 0; i < spansX; i++) {
    const leftX = pierXs[i];
    const rightX = pierXs[i + 1] + pierW - 1;
    const spanCenterX = Math.floor((leftX + rightX) / 2);
    const archX = Math.max(1, Math.min(width - 29, spanCenterX - 14));
    stampIfAvailable(grid, modules, 'arch_span', archX, archBaseY, baseZ, {
      materialOverride: mainMat,
    });
    // Reinforce arch shoulders into pier tops
    grid.fillBox(leftX, archBaseY, baseZ + 1, leftX + pierW - 1, archBaseY + 6, baseZ + pierD - 2, mainMat);
    grid.fillBox(rightX - pierW + 1, archBaseY, baseZ + 1, rightX, archBaseY + 6, baseZ + pierD - 2, mainMat);
  }

  // Crown beam lintel across the arch assembly
  const crownY = archBaseY + 15;
  for (let i = 0; i < spansX; i++) {
    const leftX = pierXs[i];
    const rightX = pierXs[i + 1] + pierW - 1;
    const midX = Math.floor((leftX + rightX) / 2);
    const beamX = Math.max(1, Math.min(width - 29, midX - 14));
    stampIfAvailable(grid, modules, 'beam_lintel', beamX, crownY, baseZ + 1, {
      materialOverride: trimMat,
    });
  }
  grid.fillBox(
    pierXs[0],
    crownY,
    baseZ + 1,
    pierXs[pierXs.length - 1] + pierW - 1,
    Math.min(height - 3, crownY + 4),
    baseZ + pierD - 2,
    mainMat
  );

  // Stacked second arch tier if selected
  let keystoneCenterX = Math.floor(width / 2);
  let keystoneBaseY = crownY + 3;

  if (layout === 'stacked') {
    const upperPierBaseY = crownY + 4;
    const upperPierH = Math.max(10, Math.min(16, height - upperPierBaseY - 18));
    const uLeftX = pierXs[0] + 1;
    const uRightX = pierXs[pierXs.length - 1] + 1;
    const uW = 8;

    grid.fillBox(uLeftX, upperPierBaseY, baseZ + 1, uLeftX + uW - 1, upperPierBaseY + upperPierH, baseZ + pierD - 2, mainMat);
    grid.fillBox(uRightX, upperPierBaseY, baseZ + 1, uRightX + uW - 1, upperPierBaseY + upperPierH, baseZ + pierD - 2, mainMat);

    const uArchY = Math.min(height - 20, upperPierBaseY + upperPierH - 3);
    const uArchX = Math.max(1, Math.min(width - 29, Math.floor((uLeftX + uRightX + uW) / 2) - 14));
    stampIfAvailable(grid, modules, 'arch_span', uArchX, uArchY, baseZ, {
      materialOverride: trimMat,
    });
    const uCrownY = Math.min(height - 10, uArchY + 15);
    grid.fillBox(uLeftX, uCrownY, baseZ + 1, uRightX + uW - 1, Math.min(height - 4, uCrownY + 3), baseZ + pierD - 2, mainMat);
    keystoneBaseY = Math.min(height - 11, uCrownY + 2);
  } else if (spansX === 2) {
    keystoneCenterX = pierXs[1] + Math.floor(pierW / 2);
  }

  // Highlighted Keystone / Core cap seated solidly at the apex
  const ksX = Math.max(1, Math.min(width - 11, keystoneCenterX - 5));
  const ksY = Math.min(height - 11, keystoneBaseY - 2);
  stampIfAvailable(grid, modules, 'keystone_cap', ksX, ksY, baseZ, {
    materialOverride: VoxelMaterial.Keystone,
  });
  // Guarantee a small solid core block right at apex even if module is trimmed
  grid.fillBox(
    ksX + 2,
    Math.max(crownY + 1, ksY),
    baseZ + 2,
    Math.min(width - 2, ksX + 7),
    Math.min(height - 2, ksY + 5),
    Math.min(depth - 2, baseZ + 7),
    VoxelMaterial.Keystone
  );

  // Interior sandstone strata seam near pier bases for satisfying undermining
  const strataY = rng.int(5, 8);
  applyStrataAndWeathering(grid, rng, mainMat, strataY, rng.int(2, 3));

  // Optional subtle rebar reinforcement in central pier for paired arches
  if (spansX === 2 && rng.chance(0.5)) {
    const cx = pierXs[1] + 4;
    const cz = baseZ + 4;
    for (let y = 3; y < lowerPierTopY - 1; y++) {
      grid.set(cx, y, cz, VoxelMaterial.Rebar);
    }
  }

  // Roof / crown style variations around apex
  if (roofStyle === 'stepped' && ksY + 6 < height - 1) {
    grid.fillBox(
      Math.max(1, pierXs[0] + 2),
      crownY + 3,
      baseZ + 1,
      Math.min(width - 2, pierXs[pierXs.length - 1] + pierW - 3),
      Math.min(height - 2, crownY + 4),
      baseZ + pierD - 2,
      trimMat
    );
  } else if (roofStyle === 'pyramid' && keystoneBaseY + 8 < height) {
    let py = keystoneBaseY + 4;
    let half = 6;
    while (half >= 2 && py < height - 2) {
      grid.fillBox(
        Math.max(1, keystoneCenterX - half),
        py,
        Math.max(1, baseZ + 5 - Math.min(4, half)),
        Math.min(width - 2, keystoneCenterX + half),
        py,
        Math.min(depth - 2, baseZ + 5 + Math.min(4, half)),
        trimMat
      );
      half -= 2;
      py++;
    }
  }

  if (armor !== 'none') {
    // Armored Steel collar rings on the pier seats (light and heavy).
    for (const px of pierXs) {
      grid.fillBox(px, lowerPierTopY - 1, baseZ, px + pierW - 1, lowerPierTopY, baseZ + pierD - 1, VoxelMaterial.ArmoredSteel);
    }
  }

  if (heavy) {
    // Two spines per pier (front / back), bedrock to crown beam. Sized so the steel
    // alone carries everything above the drill reach band.
    const spineCount = pierXs.length * 2;
    const side = steelSpineSide(massAbove(grid, HEAVY_REACH_Y + 1), spineCount, 1.45, 2, 3);
    const spineTop = Math.min(height - 3, crownY + 2);
    const zFront = baseZ + 2;
    const zBack = baseZ + pierD - 2 - side;
    const outer: Array<[number, number, number]> = [];
    const inner: Array<[number, number, number]> = [];
    pierXs.forEach((px, i) => {
      const sx = px + Math.floor((pierW - side) / 2);
      addSteelSpine(grid, sx, zFront, side, 2, spineTop);
      addSteelSpine(grid, sx, zBack, side, 2, spineTop);
      const cx = sx + Math.floor(side / 2);
      const zones: Array<[number, number, number]> = [
        [cx, 6, zFront + Math.floor(side / 2)],
        [cx, 6, zBack + Math.floor(side / 2)],
      ];
      if (i === 0 || i === pierXs.length - 1) outer.push(...zones);
      else inner.push(...zones);
    });
    loadZones.push(...outer, ...inner);
  }

  grid.markAllDirty();

  return {
    grid,
    loadZones,
    playerSpawn: frontSpawn(depth, 4.0),
    variant: layout,
    armor,
    regions: [structureTargetRegion(grid, 'Arch')],
  };
}
