import { ARCHETYPE_IDS, formatSeedCode, type ArchetypeId } from '../core';

export function getSeedFromUrl(): string | null {
  if (typeof window === 'undefined' || !window.location) return null;
  try {
    const params = new URLSearchParams(window.location.search);
    const seed = params.get('seed');
    if (!seed) return null;
    const trimmed = seed.trim();
    return trimmed.length > 0 ? trimmed : null;
  } catch {
    return null;
  }
}

export function setSeedInUrl(seedCode: string): void {
  if (typeof window === 'undefined' || !window.location || !window.history) return;
  try {
    const url = new URL(window.location.href);
    url.searchParams.set('seed', seedCode);
    window.history.replaceState(null, '', url.toString());
  } catch {
    // Ignore history restrictions
  }
}

export function generateRandomSeedCode(archetype?: ArchetypeId): string {
  const chosen: ArchetypeId =
    archetype ?? ARCHETYPE_IDS[Math.floor(Math.random() * ARCHETYPE_IDS.length)];
  const seedNum = 1000 + Math.floor(Math.random() * 9000);
  return formatSeedCode(chosen, seedNum);
}
