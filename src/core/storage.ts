import type { SaveData, SaveSettings, SeedRecord } from './types';

export const STORAGE_KEY = 'undermine_save_v1';

const DEFAULT_SETTINGS: SaveSettings = {
  muted: false,
  rubbleKnockback: true,
};

function createDefaultSave(): SaveData {
  return {
    version: 1,
    records: {},
    settings: { ...DEFAULT_SETTINGS },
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

export function loadSaveData(): SaveData {
  const storage = getStorage();
  if (!storage) {
    return structuredClone(memoryFallback);
  }
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) return createDefaultSave();
    const parsed = JSON.parse(raw) as Partial<SaveData>;
    return {
      version: 1,
      records:
        parsed.records && typeof parsed.records === 'object' ? parsed.records : {},
      settings: {
        muted: Boolean(parsed.settings?.muted ?? DEFAULT_SETTINGS.muted),
        rubbleKnockback: Boolean(
          parsed.settings?.rubbleKnockback ?? DEFAULT_SETTINGS.rubbleKnockback
        ),
        disabledUpgrades: Array.isArray(parsed.settings?.disabledUpgrades)
          ? parsed.settings.disabledUpgrades.filter((v): v is string => typeof v === 'string')
          : [],
      },
    };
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

export function getSeedRecord(seedKey: string): SeedRecord | undefined {
  const data = loadSaveData();
  return data.records[seedKey];
}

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

export function getTotalStars(): number {
  const data = loadSaveData();
  let total = 0;
  for (const record of Object.values(data.records)) {
    total += record.stars ?? 0;
  }
  return total;
}
