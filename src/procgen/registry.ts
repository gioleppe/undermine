import type { ArchetypeId } from '../core';
import type { ArchetypeBuilder } from './archetypes/common';
import { buildArchArchetype } from './archetypes/arch';
import { buildPavilionArchetype } from './archetypes/pavilion';
import { buildBunkerArchetype } from './archetypes/bunker';
import { buildBridgeArchetype } from './archetypes/bridge';
import { buildTowerArchetype } from './archetypes/tower';
import { buildFortressArchetype } from './archetypes/fortress';
import { buildWatertowerArchetype } from './archetypes/watertower';
import { buildChimneyArchetype } from './archetypes/chimney';
import { buildHighriseArchetype } from './archetypes/highrise';
import { buildDamArchetype } from './archetypes/dam';
import { buildVaultArchetype } from './archetypes/vault';
import { buildCoolerArchetype } from './archetypes/cooler';

/** Single source of truth mapping archetype ids to their builders. */
export const ARCHETYPE_BUILDERS: Record<ArchetypeId, ArchetypeBuilder> = {
  ARCH: buildArchArchetype,
  PAVILION: buildPavilionArchetype,
  BUNKER: buildBunkerArchetype,
  BRIDGE: buildBridgeArchetype,
  TOWER: buildTowerArchetype,
  FORTRESS: buildFortressArchetype,
  WATERTOWER: buildWatertowerArchetype,
  CHIMNEY: buildChimneyArchetype,
  HIGHRISE: buildHighriseArchetype,
  DAM: buildDamArchetype,
  VAULT: buildVaultArchetype,
  COOLER: buildCoolerArchetype,
};
