import { ARCHETYPE_IDS, type ArchetypeId } from './types';

export interface ParsedSeedCode {
  archetype: ArchetypeId;
  seedNum: number;
  normalized: string;
}

/** FNV-1a 32-bit string hash returning an unsigned 32-bit integer. */
export function hashSeed(str: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/**
 * Deterministic mulberry32 PRNG.
 * Produces repeatable floats in [0, 1) from a 32-bit seed.
 */
export class SeededRng {
  private state: number;

  constructor(seed: number | string) {
    this.state = (typeof seed === 'string' ? hashSeed(seed) : seed) >>> 0;
  }

  /** Returns a float in [0, 1). */
  next(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** Returns a float in [min, max). */
  range(min: number, max: number): number {
    return min + this.next() * (max - min);
  }

  /** Returns an integer in [min, max] inclusive. */
  int(min: number, max: number): number {
    const lo = Math.ceil(min);
    const hi = Math.floor(max);
    if (hi <= lo) return lo;
    return lo + Math.floor(this.next() * (hi - lo + 1));
  }

  /** Picks a uniformly random element from a non-empty array. */
  pick<T>(arr: readonly T[]): T {
    if (arr.length === 0) {
      throw new Error('SeededRng.pick called with an empty array');
    }
    return arr[Math.floor(this.next() * arr.length)];
  }

  /** Returns true with probability p in [0, 1]. */
  chance(p: number): boolean {
    if (p <= 0) return false;
    if (p >= 1) return true;
    return this.next() < p;
  }
}

export function createRng(seed: number | string): SeededRng {
  return new SeededRng(seed);
}

export function formatSeedCode(archetype: ArchetypeId, seedNum: number): string {
  const cleanNum = Math.abs(Math.trunc(seedNum)) % 1000000;
  return `${archetype}-${String(cleanNum).padStart(4, '0')}`;
}

export function parseSeedCode(code: string): ParsedSeedCode {
  const trimmed = code.trim().toUpperCase();
  const match = trimmed.match(/^([A-Z]+)[-:\s_]?(\d+)$/);

  if (match) {
    const rawArch = match[1];
    const seedNum = Math.abs(parseInt(match[2], 10)) % 1000000;
    const archetype = ARCHETYPE_IDS.includes(rawArch as ArchetypeId)
      ? (rawArch as ArchetypeId)
      : 'ARCH';
    return {
      archetype,
      seedNum,
      normalized: formatSeedCode(archetype, seedNum),
    };
  }

  const fallbackArchetype = ARCHETYPE_IDS.find((id) => trimmed.startsWith(id)) ?? 'ARCH';
  const fallbackNum = trimmed.length > 0 ? hashSeed(trimmed) % 10000 : 4821;
  return {
    archetype: fallbackArchetype,
    seedNum: fallbackNum,
    normalized: formatSeedCode(fallbackArchetype, fallbackNum),
  };
}
