import type { ArchetypeBuildOptions, SeededRng, VoxBinModuleData } from '../../core';
import type { ArchetypeBuildResult } from './common';

// STUB — replaced by the real DAM archetype builder.
export function buildDamArchetype(
  _rng: SeededRng,
  _modules: Record<string, VoxBinModuleData>,
  _options?: ArchetypeBuildOptions
): ArchetypeBuildResult {
  throw new Error('DAM archetype is not implemented yet');
}
