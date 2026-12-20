import {
  ARCHETYPE_IDS,
  MAX_SOLID_VOXELS,
  type VoxBinCatalog,
  type VoxBinModuleData,
} from '../core';
import { parseVoxBin } from '../voxel/voxbinLoader';
import { generateLevel } from './assembler';
import { validateLevel } from './validator';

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

  for (const archetype of ARCHETYPE_IDS) {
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
      `  ${archetype.padEnd(8)} | ${SEEDS_PER_ARCHETYPE} seeds | voxels min=${minVoxels} avg=${avgVoxels} max=${maxVoxels} | avg attempts=${avgAttempts}`
    );
  }

  console.log(`\nTotal tested: ${totalTested}, Failures: ${totalFailures}`);
  if (totalFailures > 0) {
    process.exit(1);
  }
  process.exit(0);
}

main();
