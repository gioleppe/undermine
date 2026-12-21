import type { ArchetypeBuildOptions, SeededRng, VoxBinModuleData } from '../../core';
import type { ArchetypeBuildResult } from './common';

// STUB — replaced by the real COOLER archetype builder.
export function buildCoolerArchetype(
  _rng: SeededRng,
  _modules: Record<string, VoxBinModuleData>,
  _options?: ArchetypeBuildOptions
): ArchetypeBuildResult {
  throw new Error('COOLER archetype is not implemented yet');
}
