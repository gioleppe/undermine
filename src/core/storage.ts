import type { MissionRecord, SaveData, SaveSettings, SeedRecord } from './types';

/** The key stays `_v1` so existing saves are found and migrated in place. */
export const STORAGE_KEY = 'undermine_save_v1';
export const SAVE_VERSION = 2;

/**
 * v1 upgrade thresholds (total stars over the old seed contracts). A v1 save keeps every
 * upgrade whose threshold its legacy star total had already reached.
 */
export const LEGACY_UPGRADE_STARS: Readonly<Record<string, number>> = {
  carbideBit: 4,
  seismicCharge: 9,
  structuralScanner: 14,
  c4Charges: 20,
  overdriveHammer: 27,
  shapedC4: 35,
  tectonicResonator: 44,
};

const DEFAULT_SETTINGS: SaveSettings = {
  muted: false,
  rubbleKnockback: true,
};

export function createDefaultSave(): SaveData {
  return {
    version: SAVE_VERSION,
    records: {},
    missions: {},
    upgrades: [],
    lastMissionId: null,
    settings: { ...DEFAULT_SETTINGS, disabledUpgrades: [] },
  };
}

let memoryFallback: SaveData = createDefaultSave();

function getStorage(): Storage | null {
  try {
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis) {
      const storage = globalThis.localStorage;
      if (storage && typeof storage.getItem === 'function') {
        return storage;
      }
    }
  } catch {
    // Unavailable in restricted contexts or headless Node
  }
  return null;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function num(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function numOrNull(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function sanitizeSeedRecords(v: unknown): Record<string, SeedRecord> {
  const out: Record<string, SeedRecord> = {};
  if (!isObject(v)) return out;
  for (const [key, rec] of Object.entries(v)) {
    if (!isObject(rec)) continue;
    out[key] = {
      stars: Math.max(0, Math.min(3, Math.round(num(rec.stars, 0)))),
      bestTime: numOrNull(rec.bestTime),
      fewestDrilled: numOrNull(rec.fewestDrilled),
      largestDrop: num(rec.largestDrop, 0),
    };
  }
  return out;
}

function sanitizeMissionRecords(v: unknown): Record<string, MissionRecord> {
  const out: Record<string, MissionRecord> = {};
  if (!isObject(v)) return out;
  for (const [key, rec] of Object.entries(v)) {
    if (!isObject(rec)) continue;
    const stars = Math.max(0, Math.min(3, Math.round(num(rec.stars, 0))));
    out[key] = {
      stars,
      clears: Math.max(stars > 0 ? 1 : 0, Math.round(num(rec.clears, stars > 0 ? 1 : 0))),
      bestTime: numOrNull(rec.bestTime),
      fewestDrilled: numOrNull(rec.fewestDrilled),
      fewestCharges: numOrNull(rec.fewestCharges),
      largestDrop: num(rec.largestDrop, 0),
    };
  }
  return out;
}

function sanitizeSettings(v: unknown): SaveSettings {
  const s = isObject(v) ? v : {};
  return {
    muted: Boolean(s.muted ?? DEFAULT_SETTINGS.muted),
    rubbleKnockback: Boolean(s.rubbleKnockback ?? DEFAULT_SETTINGS.rubbleKnockback),
    disabledUpgrades: Array.isArray(s.disabledUpgrades)
      ? s.disabledUpgrades.filter((x): x is string => typeof x === 'string')
      : [],
  };
}

/** Sum of stars over v1 seed-contract records (the old `getTotalStars()`). */
export function legacyStarTotal(records: Record<string, SeedRecord>): number {
  let total = 0;
  for (const r of Object.values(records)) total += r.stars ?? 0;
  return total;
}

/** Upgrades a v1 save keeps: every one whose old star threshold was already met. */
export function grandfatheredUpgrades(legacyStars: number): string[] {
  return Object.entries(LEGACY_UPGRADE_STARS)
    .filter(([, stars]) => legacyStars >= stars)
    .map(([id]) => id);
}

/**
 * Normalises any stored JSON into a v2 save. v1 saves (no `version`, or `version < 2`) keep
 * their free-play seed records and settings, get every upgrade they had already unlocked
 * (grandfathered from the legacy star total) and start the campaign fresh.
 */
export function migrateSave(raw: unknown): { data: SaveData; migrated: boolean } {
  if (!isObject(raw)) return { data: createDefaultSave(), migrated: false };
  const version = num(raw.version, 1);
  const records = sanitizeSeedRecords(raw.records);
  const settings = sanitizeSettings(raw.settings);

  if (version < 2) {
    const legacyStars = legacyStarTotal(records);
    return {
      data: {
        version: SAVE_VERSION,
        records,
        missions: {},
        upgrades: grandfatheredUpgrades(legacyStars),
        lastMissionId: null,
        legacyStars,
        settings,
      },
      migrated: true,
    };
  }

  const upgrades = Array.isArray(raw.upgrades)
    ? Array.from(new Set(raw.upgrades.filter((x): x is string => typeof x === 'string')))
    : [];
  const data: SaveData = {
    version: SAVE_VERSION,
    records,
    missions: sanitizeMissionRecords(raw.missions),
    upgrades,
    lastMissionId: typeof raw.lastMissionId === 'string' ? raw.lastMissionId : null,
    settings,
  };
  if (typeof raw.legacyStars === 'number') data.legacyStars = raw.legacyStars;
  return { data, migrated: false };
}

export function loadSaveData(): SaveData {
  const storage = getStorage();
  if (!storage) {
    return structuredClone(memoryFallback);
  }
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) return createDefaultSave();
    const { data, migrated } = migrateSave(JSON.parse(raw));
    if (migrated) {
      // Persist the migration once so the grandfathered upgrades are stored as granted.
      saveSaveData(data);
    }
    return data;
  } catch {
    return createDefaultSave();
  }
}

export function saveSaveData(data: SaveData): void {
  memoryFallback = structuredClone(data);
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(data));
  } catch {
    // Ignore quota or security errors
  }
}

// ─── Free play (seed records) ──────────────────────────────────────────────

export function getSeedRecord(seedKey: string): SeedRecord | undefined {
  const data = loadSaveData();
  return data.records[seedKey];
}

/** Free-play result. Never touches campaign progress. */
export function recordSeedResult(
  seedKey: string,
  result: {
    stars: number;
    time: number;
    drilled: number;
    largestDrop: number;
  }
): { record: SeedRecord; isNewBest: boolean } {
  const data = loadSaveData();
  const prev = data.records[seedKey];

  const isNewBest =
    !prev ||
    result.stars > prev.stars ||
    prev.bestTime === null ||
    result.time < prev.bestTime ||
    prev.fewestDrilled === null ||
    result.drilled < prev.fewestDrilled ||
    result.largestDrop > prev.largestDrop;

  const record: SeedRecord = {
    stars: Math.max(prev?.stars ?? 0, result.stars),
    bestTime:
      prev?.bestTime == null ? result.time : Math.min(prev.bestTime, result.time),
    fewestDrilled:
      prev?.fewestDrilled == null
        ? result.drilled
        : Math.min(prev.fewestDrilled, result.drilled),
    largestDrop: Math.max(prev?.largestDrop ?? 0, result.largestDrop),
  };

  data.records[seedKey] = record;
  saveSaveData(data);
  return { record, isNewBest };
}

// ─── Campaign (mission records, granted upgrades) ──────────────────────────

export function getMissionRecord(missionId: string): MissionRecord | undefined {
  return loadSaveData().missions[missionId];
}

export function getMissionRecords(): Record<string, MissionRecord> {
  return loadSaveData().missions;
}

export interface MissionRunResult {
  stars: number;
  time: number;
  drilled: number;
  charges: number;
  largestDrop: number;
}

/**
 * Records a mission clear. Every field keeps its best value, so a replay with fewer stars
 * (or a slower time…) never lowers the record.
 */
export function recordMissionResult(
  missionId: string,
  result: MissionRunResult
): { record: MissionRecord; previous: MissionRecord | undefined; isNewBest: boolean } {
  const data = loadSaveData();
  const prev = data.missions[missionId];
  const stars = Math.max(0, Math.min(3, Math.round(result.stars)));

  const isNewBest =
    !prev ||
    stars > prev.stars ||
    prev.bestTime === null ||
    result.time < prev.bestTime ||
    prev.fewestDrilled === null ||
    result.drilled < prev.fewestDrilled ||
    prev.fewestCharges === null ||
    result.charges < prev.fewestCharges ||
    result.largestDrop > prev.largestDrop;

  const record: MissionRecord = {
    stars: Math.max(prev?.stars ?? 0, stars),
    clears: (prev?.clears ?? 0) + 1,
    bestTime: prev?.bestTime == null ? result.time : Math.min(prev.bestTime, result.time),
    fewestDrilled:
      prev?.fewestDrilled == null ? result.drilled : Math.min(prev.fewestDrilled, result.drilled),
    fewestCharges:
      prev?.fewestCharges == null ? result.charges : Math.min(prev.fewestCharges, result.charges),
    largestDrop: Math.max(prev?.largestDrop ?? 0, result.largestDrop),
  };

  data.missions[missionId] = record;
  saveSaveData(data);
  return { record, previous: prev ? { ...prev } : undefined, isNewBest };
}

export function getGrantedUpgrades(): string[] {
  return loadSaveData().upgrades;
}

/** Grants an upgrade permanently. Returns true when it was not granted before. */
export function grantUpgrade(upgradeId: string): boolean {
  const data = loadSaveData();
  if (data.upgrades.includes(upgradeId)) return false;
  data.upgrades.push(upgradeId);
  saveSaveData(data);
  return true;
}

export function getLastMissionId(): string | null {
  return loadSaveData().lastMissionId;
}

export function setLastMissionId(missionId: string | null): void {
  const data = loadSaveData();
  if (data.lastMissionId === missionId) return;
  data.lastMissionId = missionId;
  saveSaveData(data);
}

// ─── Settings ──────────────────────────────────────────────────────────────

export function getSettings(): SaveSettings {
  return loadSaveData().settings;
}

export function updateSettings(partial: Partial<SaveSettings>): SaveSettings {
  const data = loadSaveData();
  data.settings = {
    ...data.settings,
    ...partial,
  };
  saveSaveData(data);
  return data.settings;
}

/** Total campaign stars (best stars per mission). Free-play seed records do not count. */
export function getTotalStars(): number {
  const data = loadSaveData();
  let total = 0;
  for (const record of Object.values(data.missions)) {
    total += record.stars ?? 0;
  }
  return total;
}
