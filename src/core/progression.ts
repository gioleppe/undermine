import type { ArchetypeId } from './types';
import { getSeedRecord, getSettings, getTotalStars } from './storage';

export type UpgradeId =
  | 'carbideBit'
  | 'seismicCharge'
  | 'structuralScanner'
  | 'overdriveHammer';

export interface UpgradeDef {
  id: UpgradeId;
  name: string;
  requiredStars: number;
  summary: string;
}

export interface ContractDef {
  id: string;
  tier: 1 | 2 | 3 | 4;
  tierName: string;
  title: string;
  archetype: ArchetypeId;
  seedCode: string;
  unlockStars: number;
}

export const UPGRADE_DEFS: readonly UpgradeDef[] = [
  {
    id: 'carbideBit',
    name: 'Carbide Bit',
    requiredStars: 3,
    summary: '+45% drill speed on Concrete & Rebar',
  },
  {
    id: 'seismicCharge',
    name: 'Seismic Charge',
    requiredStars: 6,
    summary: '+45% Burst radius & faster cooldown',
  },
  {
    id: 'structuralScanner',
    name: 'Load Scanner',
    requiredStars: 9,
    summary: 'Press [Q] / SCAN to highlight weak substrate',
  },
  {
    id: 'overdriveHammer',
    name: 'Overdrive Hammer',
    requiredStars: 12,
    summary: 'Sustained drilling ramps up to +60% power',
  },
];

export const CONTRACT_DEFS: readonly ContractDef[] = [
  { id: 'c1', tier: 1, tierName: 'Tier 1 · Quarry Arches', title: 'Quarry Gate', archetype: 'ARCH', seedCode: 'ARCH-4821', unlockStars: 0 },
  { id: 'c2', tier: 1, tierName: 'Tier 1 · Quarry Arches', title: 'Twin Buttress', archetype: 'ARCH', seedCode: 'ARCH-1904', unlockStars: 0 },
  { id: 'c3', tier: 1, tierName: 'Tier 1 · Quarry Arches', title: 'Keystone Span', archetype: 'ARCH', seedCode: 'ARCH-7315', unlockStars: 0 },

  { id: 'c4', tier: 2, tierName: 'Tier 2 · Vaulted Pavilions', title: 'Column Hall', archetype: 'PAVILION', seedCode: 'PAVILION-2048', unlockStars: 2 },
  { id: 'c5', tier: 2, tierName: 'Tier 2 · Vaulted Pavilions', title: 'Cantilever Court', archetype: 'PAVILION', seedCode: 'PAVILION-6190', unlockStars: 2 },
  { id: 'c6', tier: 2, tierName: 'Tier 2 · Vaulted Pavilions', title: 'Crown Terrace', archetype: 'PAVILION', seedCode: 'PAVILION-8412', unlockStars: 2 },

  { id: 'c7', tier: 3, tierName: 'Tier 3 · Reinforced Bunkers', title: 'Casemate Alpha', archetype: 'BUNKER', seedCode: 'BUNKER-3307', unlockStars: 5 },
  { id: 'c8', tier: 3, tierName: 'Tier 3 · Reinforced Bunkers', title: 'Rebar Vault', archetype: 'BUNKER', seedCode: 'BUNKER-5519', unlockStars: 5 },
  { id: 'c9', tier: 3, tierName: 'Tier 3 · Reinforced Bunkers', title: 'Citadel Core', archetype: 'BUNKER', seedCode: 'BUNKER-9084', unlockStars: 5 },

  { id: 'c10', tier: 4, tierName: 'Tier 4 · Canyon Bridges', title: 'Gorge Viaduct', archetype: 'BRIDGE', seedCode: 'BRIDGE-1142', unlockStars: 9 },
  { id: 'c11', tier: 4, tierName: 'Tier 4 · Canyon Bridges', title: 'Steel Truss', archetype: 'BRIDGE', seedCode: 'BRIDGE-4470', unlockStars: 9 },
  { id: 'c12', tier: 4, tierName: 'Tier 4 · Canyon Bridges', title: 'Grand Overpass', archetype: 'BRIDGE', seedCode: 'BRIDGE-8899', unlockStars: 9 },
];

export interface ActiveUpgrades {
  carbideBit: boolean;
  seismicCharge: boolean;
  structuralScanner: boolean;
  overdriveHammer: boolean;
}

export function isUpgradeUnlocked(id: UpgradeId, totalStars = getTotalStars()): boolean {
  const def = UPGRADE_DEFS.find((u) => u.id === id);
  return def ? totalStars >= def.requiredStars : false;
}

export function getActiveUpgrades(totalStars = getTotalStars()): ActiveUpgrades {
  const disabled = new Set(getSettings().disabledUpgrades ?? []);
  return {
    carbideBit: isUpgradeUnlocked('carbideBit', totalStars) && !disabled.has('carbideBit'),
    seismicCharge: isUpgradeUnlocked('seismicCharge', totalStars) && !disabled.has('seismicCharge'),
    structuralScanner:
      isUpgradeUnlocked('structuralScanner', totalStars) && !disabled.has('structuralScanner'),
    overdriveHammer:
      isUpgradeUnlocked('overdriveHammer', totalStars) && !disabled.has('overdriveHammer'),
  };
}

export function getContractStars(contract: ContractDef): number {
  const key = `${contract.archetype}:${contract.seedCode}`;
  return getSeedRecord(key)?.stars ?? getSeedRecord(contract.seedCode)?.stars ?? 0;
}

export function getNextRecommendedContract(totalStars = getTotalStars()): ContractDef {
  for (const contract of CONTRACT_DEFS) {
    if (totalStars >= contract.unlockStars && getContractStars(contract) === 0) {
      return contract;
    }
  }
  return CONTRACT_DEFS[CONTRACT_DEFS.length - 1];
}
