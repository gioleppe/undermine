import type { ArchetypeBuildOptions, SeededRng, VoxBinModuleData } from '../../core';
import type { ArchetypeBuildResult } from './common';

// STUB — replaced by the real HIGHRISE archetype builder.
export function buildHighriseArchetype(
  _rng: SeededRng,
  _modules: Record<string, VoxBinModuleData>,
  _options?: ArchetypeBuildOptions
): ArchetypeBuildResult {
  throw new Error('HIGHRISE archetype is not implemented yet');
}
