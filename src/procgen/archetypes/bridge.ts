import {
  ARCHETYPE_VARIANTS,
  VoxelMaterial,
  type ArchetypeBuildOptions,
  type SeededRng,
  type VoxBinModuleData,
} from '../../core';
import {
  applyExteriorWeathering,
  clampGridSize,
  createGroundedGrid,
  frontSpawn,
  pickArmor,
  pickVariant,
  stampIfAvailable,
  type ArchetypeBuildResult,
} from './common';
import { HEAVY_REACH_Y, addCenteredSpine, massAbove, steelSpineSide, structureTargetRegion } from './armor';

/**
 * BRIDGE — pier-by-pier chain reactions.
 * - viaduct:   plain roadway on 2–3 arched spans.
 * - fortified: crenellated parapets and bartizan turrets over the end piers.
 * - aqueduct:  three spans with a second, lighter arcade carrying a water channel.
 *
 * Armor: light = an Armored Steel collar ring around every pier (drill below it);
 * heavy = a steel spine in every pier from the bedrock into the deck, one load zone
 * per pier; the end-pier spurs are dropped (they would be unarmored load paths).
 */
export function buildBridgeArchetype(
  rng: SeededRng,
  modules: Record<string, VoxBinModuleData>,
  options?: ArchetypeBuildOptions
): ArchetypeBuildResult {
  const bridgeVariant = pickVariant(rng, ARCHETYPE_VARIANTS.BRIDGE, options);
  const armor = pickArmor(rng, options, 0.4);
  const heavy = armor === 'heavy';
  const aqueduct = bridgeVariant === 'aqueduct';
  const fortified = bridgeVariant === 'fortified';
  const spanCount = aqueduct ? 3 : rng.pick([2, 3] as const);
  const crenelatedParapet = fortified || rng.chance(0.4);
  const pierW = 16;
  const pierD = 12;
  const pierSpacing = spanCount === 3 ? rng.int(22, 24) : rng.int(26, 30);
  // Heavy decks ride above the drill reach band so the spines really carry them.
  const pierH = heavy ? rng.int(22, 25) : rng.int(20, 25);
  const deckW = spanCount * pierSpacing + pierW;
  const padX = 4;
  const deckZ = 14;
  const padZ = 10;
  const upperH = aqueduct ? 12 : fortified ? 10 : 0;

  const [width, height, depth] = clampGridSize(deckW + padX * 2, pierH + 22 + upperH, deckZ + padZ * 2 + 4);
  const grid = createGroundedGrid(width, height, depth);

  const startX = Math.floor((width - deckW) / 2);
  const pierZ = Math.floor((depth - pierD) / 2);
  const deckZ0 = Math.floor((depth - deckZ) / 2);
  const deckZ1 = deckZ0 + deckZ - 1;

  const loadZones: Array<[number, number, number]> = [];
  const pierXs: number[] = [];

  for (let i = 0; i <= spanCount; i++) {
    const px = startX + i * pierSpacing;
    pierXs.push(px);

    // Solid grounding pedestal collar on bedrock
    grid.fillBox(px, 2, pierZ, px + pierW - 1, 4, pierZ + pierD - 1, VoxelMaterial.Stone);
    stampIfAvailable(grid, modules, 'quarry_pier', px, 2, pierZ, { materialOverride: VoxelMaterial.Stone });
    // Trim top if shorter than module's 28 voxels
    if (pierH < 28) {
      grid.fillBox(px, 2 + pierH, pierZ, px + pierW - 1, 30, pierZ + pierD - 1, VoxelMaterial.Air);
    }
    // Solid pier core for structural integrity
    grid.fillBox(px + 2, 2, pierZ + 2, px + pierW - 3, 2 + pierH, pierZ + pierD - 3, VoxelMaterial.Stone);

    // Weak sandstone strata seam near pier base (strategic undermine target)
    const seamY = rng.int(5, 8);
    for (let y = seamY; y <= seamY + 2; y++) {
      for (let vz = pierZ; vz < pierZ + pierD; vz++) {
        for (let vx = px; vx < px + pierW; vx++) {
          if (grid.get(vx, y, vz) !== VoxelMaterial.Air && rng.chance(0.75)) {
            grid.set(vx, y, vz, VoxelMaterial.Sandstone);
          }
        }
      }
    }

    // Armored Steel mid-pier collar ring (light and heavy)
    if (armor !== 'none') {
      const collarY = Math.max(10, Math.min(pierH - 4, seamY + 5));
      grid.fillBox(px, collarY, pierZ, px + pierW - 1, collarY + 1, pierZ + pierD - 1, VoxelMaterial.ArmoredSteel);
    }

    // Optional pier base buttress spurs on the end piers
    if (!aqueduct && (i === 0 || i === spanCount) && rng.chance(0.65) && !heavy) {
      grid.fillBox(px + 3, 2, pierZ - 2, px + pierW - 4, 8, pierZ, VoxelMaterial.Stone);
      grid.fillBox(px + 3, 2, pierZ + pierD - 1, px + pierW - 4, 8, pierZ + pierD + 1, VoxelMaterial.Stone);
    }

    loadZones.push([px + Math.floor(pierW / 2), 6, pierZ + Math.floor(pierD / 2)]);
  }

  // Span arches & lintel girders between consecutive piers
  const archY = Math.max(8, pierH - 10);
  const deckY = pierH + 2;

  for (let i = 0; i < spanCount; i++) {
    const leftX = pierXs[i];
    const rightX = pierXs[i + 1] + pierW - 1;
    const midX = Math.floor((leftX + rightX) / 2);
    const archX = Math.max(1, Math.min(width - 29, midX - 14));

    stampIfAvailable(grid, modules, 'arch_span', archX, archY, pierZ + 1, {
      materialOverride: rng.chance(0.6) ? VoxelMaterial.Concrete : VoxelMaterial.Stone,
    });
    // Girder beam supporting roadway
    stampIfAvailable(grid, modules, 'beam_lintel', archX, deckY - 3, pierZ + 2, {
      materialOverride: VoxelMaterial.Concrete,
    });
  }

  // Continuous ribbed roadway deck across all spans
  for (let rx = startX; rx < startX + deckW; rx += 22) {
    const sx = Math.max(1, Math.min(width - 25, rx));
    const sz = Math.max(1, Math.min(depth - 25, Math.floor((depth - 24) / 2)));
    stampIfAvailable(grid, modules, 'slab_ribbed', sx, deckY, sz, { materialOverride: VoxelMaterial.Concrete });
  }
  // Crop slab overhang to bridge roadway width/depth
  grid.fillBox(0, deckY, 0, width - 1, height - 1, deckZ0 - 1, VoxelMaterial.Air);
  grid.fillBox(0, deckY, deckZ1 + 1, width - 1, height - 1, depth - 1, VoxelMaterial.Air);
  grid.fillBox(0, deckY, 0, startX - 1, height - 1, depth - 1, VoxelMaterial.Air);
  grid.fillBox(startX + deckW, deckY, 0, width - 1, height - 1, depth - 1, VoxelMaterial.Air);

  // Solid roadway bed + parapet curbs (crenelated on fortified variants)
  const deckX1 = startX + deckW - 1;
  grid.fillBox(startX, deckY, deckZ0, deckX1, deckY + 2, deckZ1, VoxelMaterial.Concrete);
  grid.fillBox(startX, deckY + 3, deckZ0, deckX1, deckY + 4, deckZ0 + 1, VoxelMaterial.Stone);
  grid.fillBox(startX, deckY + 3, deckZ1 - 1, deckX1, deckY + 4, deckZ1, VoxelMaterial.Stone);
  if (crenelatedParapet && deckY + 5 < height - 1) {
    for (let x = startX; x < startX + deckW; x += 4) {
      grid.fillBox(x, deckY + 5, deckZ0, Math.min(deckX1, x + 1), deckY + 5, deckZ0 + 1, VoxelMaterial.Stone);
      grid.fillBox(x, deckY + 5, deckZ1 - 1, Math.min(deckX1, x + 1), deckY + 5, deckZ1, VoxelMaterial.Stone);
    }
  }

  const midPier = pierXs[Math.floor(pierXs.length / 2)];
  const ksZ = Math.floor((deckZ0 + deckZ1) / 2) - 4;
  const ksX = Math.max(startX + 1, Math.min(startX + deckW - 10, midPier + 3));

  if (aqueduct) {
    // Upper arcade: slender piers every ~12 voxels, a solid conduit beam and an open channel.
    const arcY0 = deckY + 3;
    const arcTop = Math.min(height - 6, arcY0 + 6);
    const cz0 = deckZ0 + 2;
    const cz1 = deckZ1 - 2;
    const bays = Math.max(3, Math.round(deckW / 12));
    const bayW = deckW / bays;
    for (let b = 0; b <= bays; b++) {
      const x = Math.min(deckX1 - 3, Math.round(startX + b * bayW) - (b === bays ? 3 : 0));
      grid.fillBox(x, arcY0, cz0, x + 3, arcTop, cz1, VoxelMaterial.Stone);
    }
    // Rounded arch soffits: thicken the beam toward the piers
    for (let b = 0; b < bays; b++) {
      const a = Math.round(startX + b * bayW) + 4;
      const c = Math.round(startX + (b + 1) * bayW) - 1;
      grid.fillBox(a, arcTop - 1, cz0, a + 1, arcTop, cz1, VoxelMaterial.Stone);
      grid.fillBox(c - 1, arcTop - 1, cz0, c, arcTop, cz1, VoxelMaterial.Stone);
    }
    grid.fillBox(startX, arcTop + 1, cz0, deckX1, arcTop + 3, cz1, VoxelMaterial.Concrete);
    // Channel walls (water conduit)
    grid.fillBox(startX, arcTop + 4, cz0, deckX1, arcTop + 5, cz0 + 1, VoxelMaterial.Stone);
    grid.fillBox(startX, arcTop + 4, cz1 - 1, deckX1, arcTop + 5, cz1, VoxelMaterial.Stone);
    // Keystone sluice blocks on the conduit
    grid.fillBox(ksX, arcTop + 4, ksZ + 1, ksX + 7, Math.min(height - 2, arcTop + 7), ksZ + 6, VoxelMaterial.Keystone);
  } else {
    // Keystone marker over the middle pier
    grid.fillBox(ksX, deckY + 3, ksZ, ksX + 7, Math.min(height - 2, deckY + 7), ksZ + 7, VoxelMaterial.Keystone);
  }

  if (fortified) {
    // Bartizan turrets over both end piers
    for (const px of [pierXs[0], pierXs[pierXs.length - 1]]) {
      const tx0 = px + 3;
      const tx1 = px + pierW - 4;
      const ty1 = Math.min(height - 4, deckY + 3 + upperH - 2);
      for (const [z0, z1] of [
        [deckZ0, deckZ0 + 3],
        [deckZ1 - 3, deckZ1],
      ]) {
        grid.fillBox(tx0, deckY + 3, z0, tx1, ty1, z1, VoxelMaterial.Stone);
        grid.fillBox(tx0 + 2, deckY + 3, z0 + 1, tx1 - 2, ty1 - 1, z1 - 1, VoxelMaterial.Air);
        grid.fillBox(tx0 - 1, ty1, z0 - 1, tx1 + 1, ty1 + 1, z1 + 1, VoxelMaterial.Concrete);
        for (let x = tx0 - 1; x <= tx1 + 1; x += 2) grid.set(x, ty1 + 2, z0 - 1, VoxelMaterial.Concrete);
        for (let x = tx0 - 1; x <= tx1 + 1; x += 2) grid.set(x, ty1 + 2, z1 + 1, VoxelMaterial.Concrete);
      }
    }
  }

  if (heavy) {
    // One spine per pier, bedrock to the roadway bed, sized to carry the whole deck.
    const side = steelSpineSide(massAbove(grid, HEAVY_REACH_Y + 1), pierXs.length, 1.45, 2, 4);
    for (const px of pierXs) {
      addCenteredSpine(grid, { x0: px, z0: pierZ, x1: px + pierW - 1, z1: pierZ + pierD - 1 }, side, 2, deckY + 1);
    }
  }

  applyExteriorWeathering(grid, rng, 3, deckY + 4, 0.05);
  grid.markAllDirty();

  return {
    grid,
    loadZones,
    playerSpawn: frontSpawn(depth, 4.5),
    variant: bridgeVariant,
    armor,
    regions: [structureTargetRegion(grid, 'Bridge')],
  };
}
