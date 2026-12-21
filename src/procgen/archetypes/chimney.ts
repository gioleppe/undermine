import type { ArchetypeBuildOptions, SeededRng, VoxBinModuleData } from '../../core';
import type { ArchetypeBuildResult } from './common';

// STUB — replaced by the real CHIMNEY archetype builder.
export function buildChimneyArchetype(
  _rng: SeededRng,
  _modules: Record<string, VoxBinModuleData>,
  _options?: ArchetypeBuildOptions
): ArchetypeBuildResult {
  throw new Error('CHIMNEY archetype is not implemented yet');
}
