import {
  ARCHETYPE_IDS,
  ARCHETYPE_VARIANTS,
  MAX_SOLID_VOXELS,
  VoxelMaterial,
  type ArchetypeId,
  type ArmorLevel,
  type VoxBinCatalog,
  type VoxBinModuleData,
} from '../core';
import { parseVoxBin } from '../voxel/voxbinLoader';
import { generateLevel } from './assembler';
import { validateLevel } from './validator';
import { simulateC4Plan, simulateDrillEverything } from './solvability';

interface MinimalNodeFs {
  readFileSync(p: string, encoding: 'utf8'): string;
  readFileSync(p: string): Uint8Array;
}

interface MinimalNodePath {
  resolve(...segments: string[]): string;
  join(...segments: string[]): string;
}

declare const process: {
  cwd(): string;
  exit(code: number): never;
  argv: string[];
};

const SEEDS_PER_ARCHETYPE = 50;

async function loadModules(): Promise<Record<string, VoxBinModuleData>> {
  const fsModule = 'node:fs';
  const pathModule = 'node:path';
  const fs = (await import(/* @vite-ignore */ fsModule)) as MinimalNodeFs;
  const path = (await import(/* @vite-ignore */ pathModule)) as MinimalNodePath;
  const voxelsDir = path.resolve(process.cwd(), 'public', 'voxels');
  const catalogPath = path.join(voxelsDir, 'catalog.json');
  const catalog = JSON.parse(fs.readFileSync(catalogPath, 'utf8')) as VoxBinCatalog;
  const modules: Record<string, VoxBinModuleData> = {};

  for (const [name, entry] of Object.entries(catalog.modules)) {
    const binPath = path.join(voxelsDir, entry.file);
    const buf = fs.readFileSync(binPath);
    const arrayBuffer = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
    modules[name] = parseVoxBin(arrayBuffer);
  }
  return modules;
}

function arraysEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

async function main(): Promise<void> {
  const modules = await loadModules();
  console.log(
    `Loaded ${Object.keys(modules).length} .voxbin modules. Validating ${SEEDS_PER_ARCHETYPE} seeds per archetype...`
  );

  let totalTested = 0;
  let totalFailures = 0;

  // Optional CLI filter: `npm run test:procgen -- WATERTOWER CHIMNEY`
  const filter = process.argv
    .slice(2)
    .map((a) => a.toUpperCase())
    .filter((a) => ARCHETYPE_IDS.includes(a as ArchetypeId)) as ArchetypeId[];
  const archetypes: readonly ArchetypeId[] = filter.length > 0 ? filter : ARCHETYPE_IDS;

  for (const archetype of archetypes) {
    let minVoxels = Infinity;
    let maxVoxels = 0;
    let sumVoxels = 0;
    let totalAttempts = 0;

    for (let i = 0; i < SEEDS_PER_ARCHETYPE; i++) {
      const seedNum = 1000 + i * 73;
      totalTested++;

      try {
        const level = generateLevel({ archetype, seedNum }, modules);
        const validation = validateLevel(level.grid, level.loadZones);

        if (!validation.valid) {
          console.error(
            `[FAIL] ${level.config.seedCode}: validation failed: ${validation.reasons.join('; ')}`
          );
          totalFailures++;
          continue;
        }

        if (level.metrics.totalSolidVoxels > MAX_SOLID_VOXELS) {
          console.error(
            `[FAIL] ${level.config.seedCode}: solid voxels ${level.metrics.totalSolidVoxels} > ${MAX_SOLID_VOXELS}`
          );
          totalFailures++;
          continue;
        }

        if (level.config.goals.length !== 3) {
          console.error(
            `[FAIL] ${level.config.seedCode}: expected 3 goals, got ${level.config.goals.length}`
          );
          totalFailures++;
          continue;
        }

        // Verify determinism on first 3 seeds of each archetype
        if (i < 3) {
          const repeat = generateLevel({ archetype, seedNum }, modules);
          if (!arraysEqual(level.grid.materials, repeat.grid.materials)) {
            console.error(
              `[FAIL] ${level.config.seedCode}: non-deterministic voxel grid`
            );
            totalFailures++;
            continue;
          }
          if (JSON.stringify(level.config.goals) !== JSON.stringify(repeat.config.goals)) {
            console.error(
              `[FAIL] ${level.config.seedCode}: non-deterministic goals`
            );
            totalFailures++;
            continue;
          }
        }

        minVoxels = Math.min(minVoxels, level.metrics.totalSolidVoxels);
        maxVoxels = Math.max(maxVoxels, level.metrics.totalSolidVoxels);
        sumVoxels += level.metrics.totalSolidVoxels;
        totalAttempts += level.attempts;
      } catch (err) {
        console.error(`[FAIL] ${archetype}-${seedNum}: ${(err as Error).message}`);
        totalFailures++;
      }
    }

    const avgVoxels = Math.round(sumVoxels / SEEDS_PER_ARCHETYPE);
    const avgAttempts = (totalAttempts / SEEDS_PER_ARCHETYPE).toFixed(2);
    console.log(
      `  ${archetype.padEnd(10)} | ${SEEDS_PER_ARCHETYPE} seeds | voxels min=${minVoxels} avg=${avgVoxels} max=${maxVoxels} | avg attempts=${avgAttempts}`
    );
  }

  // Blueprint matrix: every variant x armor level must be pinnable, valid and deterministic.
  const ARMOR_LEVELS: readonly ArmorLevel[] = ['none', 'light', 'heavy'];
  const MATRIX_SEEDS = [7, 4242, 90817];
  console.log('\nBlueprint matrix (variant x armor, pinned options)...');
  for (const archetype of archetypes) {
    let matrixFailures = 0;
    for (const variant of ARCHETYPE_VARIANTS[archetype]) {
      for (const armor of ARMOR_LEVELS) {
        for (const seedNum of MATRIX_SEEDS) {
          totalTested++;
          const tag = `${archetype}-${seedNum} [${variant}/${armor}]`;
          try {
            const level = generateLevel({ archetype, seedNum }, modules, { variant, armor });
            const validation = validateLevel(level.grid, level.loadZones);
            const steel = level.metrics.materialCounts[VoxelMaterial.ArmoredSteel];
            const problems: string[] = [];
            if (!validation.valid) problems.push(validation.reasons.join('; '));
            if (level.config.variant !== variant) problems.push(`variant reported as ${level.config.variant}`);
            if (level.config.armor !== armor) problems.push(`armor reported as ${level.config.armor}`);
            if (armor === 'none' && steel > 0) problems.push(`armor 'none' but ${steel} ArmoredSteel voxels`);
            if (armor !== 'none' && steel === 0) problems.push(`armor '${armor}' but no ArmoredSteel voxels`);
            const repeat = generateLevel({ archetype, seedNum }, modules, { variant, armor });
            if (!arraysEqual(level.grid.materials, repeat.grid.materials)) problems.push('non-deterministic');

            // Solvability (see solvability.ts): drill-only must work for none/light and must
            // NOT work for heavy, where a handful of C4 charges at the load zones must.
            const regions = level.config.regions;
            const pct = (v: number): string => `${Math.round(v * 100)}%`;
            const drill = simulateDrillEverything(level.grid, regions);
            if (armor === 'heavy') {
              if (drill.coresDroppedRatio >= 0.5 || drill.detachedRatio >= 0.5) {
                problems.push(
                  `heavy armor is bypassable with the drill (detached ${pct(drill.detachedRatio)}, cores ${pct(drill.coresDroppedRatio)})`
                );
              }
              const charges = Math.min(5, level.loadZones.length);
              const c4 = simulateC4Plan(level.grid, level.loadZones, charges, regions);
              if (c4.collapseRatio < 0.5 || c4.coresDroppedRatio < 0.85) {
                problems.push(
                  `not solvable with ${charges} C4 at load zones (collapse ${pct(c4.collapseRatio)}, cores ${pct(c4.coresDroppedRatio)})`
                );
              }
            } else if (drill.collapseRatio < 0.6 || drill.coresDroppedRatio < 0.85) {
              problems.push(
                `not solvable drill-only (collapse ${pct(drill.collapseRatio)}, cores ${pct(drill.coresDroppedRatio)})`
              );
            }
            if (level.metrics.coreVoxels === 0) problems.push('no Keystone core voxels');
            if (problems.length > 0) {
              console.error(`[FAIL] ${tag}: ${problems.join(' | ')}`);
              totalFailures++;
              matrixFailures++;
            }
          } catch (err) {
            console.error(`[FAIL] ${tag}: ${(err as Error).message}`);
            totalFailures++;
            matrixFailures++;
          }
        }
      }
    }
    console.log(`  ${archetype.padEnd(10)} | matrix failures=${matrixFailures}`);
  }

  console.log(`\nTotal tested: ${totalTested}, Failures: ${totalFailures}`);
  if (totalFailures > 0) {
    process.exit(1);
  }
  process.exit(0);
}

main();
