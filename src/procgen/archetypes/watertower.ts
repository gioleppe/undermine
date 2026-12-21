import type { ArchetypeBuildOptions, SeededRng, VoxBinModuleData } from '../../core';
import type { ArchetypeBuildResult } from './common';

// STUB — replaced by the real WATERTOWER archetype builder.
export function buildWatertowerArchetype(
  _rng: SeededRng,
  _modules: Record<string, VoxBinModuleData>,
  _options?: ArchetypeBuildOptions
): ArchetypeBuildResult {
  throw new Error('WATERTOWER archetype is not implemented yet');
}
