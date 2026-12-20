import type { ArchetypeId } from './types';
import { getSeedRecord, getSettings, getTotalStars } from './storage';

export type UpgradeId =
  | 'carbideBit'
  | 'seismicCharge'
  | 'structuralScanner'
  | 'c4Charges'
  | 'overdriveHammer'
  | 'shapedC4'
  | 'tectonicResonator';

export interface UpgradeDef {
  id: UpgradeId;
  name: string;
  requiredStars: number;
  summary: string;
}

export interface ContractDef {
  id: string;
  tier: 1 | 2 | 3 | 4 | 5 | 6;
  tierName: string;
  title: string;
  archetype: ArchetypeId;
  seedCode: string;
  unlockStars: number;
  requiredUpgrade?: UpgradeId;
  hint?: string;
}

export const UPGRADE_DEFS: readonly UpgradeDef[] = [
  {
    id: 'carbideBit',
    name: 'Carbide Bit',
    requiredStars: 4,
    summary: '+50% drill speed on Concrete & Rebar, scratches Armored Steel',
  },
  {
    id: 'seismicCharge',
    name: 'Seismic Charge',
    requiredStars: 9,
    summary: '+45% Burst radius & 32% faster cooldown',
  },
  {
    id: 'structuralScanner',
    name: 'Load Scanner',
    requiredStars: 14,
    summary: 'Press [Q] / SCAN to highlight weak sandstone & load paths',
  },
  {
    id: 'c4Charges',
    name: 'C4 Demolition Pack',
    requiredStars: 20,
    summary: '[G]/C4 plants remote charges (max 3), [X]/DET blasts through Armored Steel & Rebar',
  },
  {
    id: 'overdriveHammer',
    name: 'Overdrive Hammer',
    requiredStars: 27,
    summary: 'Sustained drilling ramps up to +65% bore power',
  },
  {
    id: 'shapedC4',
    name: 'Shaped C4 Charges',
    requiredStars: 35,
    summary: '+40% C4 blast radius, 4 max charges, faster recharge',
  },
  {
    id: 'tectonicResonator',
    name: 'Tectonic Resonator',
    requiredStars: 44,
    summary: 'Burst & C4 blasts trigger wider shockwaves & heavy structural fractures',
  },
];

export const CONTRACT_DEFS: readonly ContractDef[] = [
  // Tier 1 · Quarry Arches (0★)
  { id: 'c1', tier: 1, tierName: 'Tier 1 · Quarry Arches', title: 'Quarry Gate', archetype: 'ARCH', seedCode: 'ARCH-4821', unlockStars: 0 },
  { id: 'c2', tier: 1, tierName: 'Tier 1 · Quarry Arches', title: 'Twin Buttress', archetype: 'ARCH', seedCode: 'ARCH-1904', unlockStars: 0 },
  { id: 'c3', tier: 1, tierName: 'Tier 1 · Quarry Arches', title: 'Keystone Span', archetype: 'ARCH', seedCode: 'ARCH-7315', unlockStars: 0 },
  { id: 'c4', tier: 1, tierName: 'Tier 1 · Quarry Arches', title: 'High Aqueduct', archetype: 'ARCH', seedCode: 'ARCH-6142', unlockStars: 0 },

  // Tier 2 · Vaulted Pavilions (4★)
  { id: 'c5', tier: 2, tierName: 'Tier 2 · Vaulted Pavilions', title: 'Column Hall', archetype: 'PAVILION', seedCode: 'PAVILION-2048', unlockStars: 4 },
  { id: 'c6', tier: 2, tierName: 'Tier 2 · Vaulted Pavilions', title: 'Cantilever Court', archetype: 'PAVILION', seedCode: 'PAVILION-6190', unlockStars: 4 },
  { id: 'c7', tier: 2, tierName: 'Tier 2 · Vaulted Pavilions', title: 'Crown Terrace', archetype: 'PAVILION', seedCode: 'PAVILION-8412', unlockStars: 4 },
  { id: 'c8', tier: 2, tierName: 'Tier 2 · Vaulted Pavilions', title: 'Cloister Spire', archetype: 'PAVILION', seedCode: 'PAVILION-3711', unlockStars: 4 },

  // Tier 3 · Masonry Towers & Viaducts (10★)
  { id: 'c9', tier: 3, tierName: 'Tier 3 · Towers & Viaducts', title: 'Quarry Campanile', archetype: 'TOWER', seedCode: 'TOWER-1088', unlockStars: 10 },
  { id: 'c10', tier: 3, tierName: 'Tier 3 · Towers & Viaducts', title: 'Gorge Viaduct', archetype: 'BRIDGE', seedCode: 'BRIDGE-1142', unlockStars: 10 },
  { id: 'c11', tier: 3, tierName: 'Tier 3 · Towers & Viaducts', title: 'Stepped Silo', archetype: 'TOWER', seedCode: 'TOWER-4920', unlockStars: 10 },
  { id: 'c12', tier: 3, tierName: 'Tier 3 · Towers & Viaducts', title: 'Steel Truss', archetype: 'BRIDGE', seedCode: 'BRIDGE-4470', unlockStars: 10, requiredUpgrade: 'carbideBit', hint: 'Carbide Bit recommended for rebar piers' },

  // Tier 4 · Reinforced Bunkers (17★)
  { id: 'c13', tier: 4, tierName: 'Tier 4 · Reinforced Bunkers', title: 'Casemate Alpha', archetype: 'BUNKER', seedCode: 'BUNKER-3307', unlockStars: 17, requiredUpgrade: 'carbideBit' },
  { id: 'c14', tier: 4, tierName: 'Tier 4 · Reinforced Bunkers', title: 'Rebar Vault', archetype: 'BUNKER', seedCode: 'BUNKER-5519', unlockStars: 17, requiredUpgrade: 'seismicCharge' },
  { id: 'c15', tier: 4, tierName: 'Tier 4 · Reinforced Bunkers', title: 'Watchtower Redoubt', archetype: 'TOWER', seedCode: 'TOWER-7731', unlockStars: 17 },
  { id: 'c16', tier: 4, tierName: 'Tier 4 · Reinforced Bunkers', title: 'Citadel Core', archetype: 'BUNKER', seedCode: 'BUNKER-9084', unlockStars: 17, requiredUpgrade: 'seismicCharge' },

  // Tier 5 · Armored Fortresses (25★ — C4 Demolitions!)
  { id: 'c17', tier: 5, tierName: 'Tier 5 · Armored Fortresses', title: 'Iron Gatehouse', archetype: 'FORTRESS', seedCode: 'FORTRESS-2205', unlockStars: 25, requiredUpgrade: 'c4Charges', hint: 'Breach Armored Steel collars with C4' },
  { id: 'c18', tier: 5, tierName: 'Tier 5 · Armored Fortresses', title: 'Grand Overpass', archetype: 'BRIDGE', seedCode: 'BRIDGE-8899', unlockStars: 25, requiredUpgrade: 'c4Charges' },
  { id: 'c19', tier: 5, tierName: 'Tier 5 · Armored Fortresses', title: 'Bastion Keep', archetype: 'FORTRESS', seedCode: 'FORTRESS-6418', unlockStars: 25, requiredUpgrade: 'c4Charges' },
  { id: 'c20', tier: 5, tierName: 'Tier 5 · Armored Fortresses', title: 'Armored Spire', archetype: 'TOWER', seedCode: 'TOWER-9304', unlockStars: 25, requiredUpgrade: 'c4Charges' },

  // Tier 6 · Apex Megastructures (34★)
  { id: 'c21', tier: 6, tierName: 'Tier 6 · Apex Megastructures', title: 'Obsidian Citadel', archetype: 'FORTRESS', seedCode: 'FORTRESS-8840', unlockStars: 34, requiredUpgrade: 'shapedC4', hint: 'Heavy Armored Steel vaults — Shaped C4 shines' },
  { id: 'c22', tier: 6, tierName: 'Tier 6 · Apex Megastructures', title: 'Colossus Span', archetype: 'BRIDGE', seedCode: 'BRIDGE-9912', unlockStars: 34, requiredUpgrade: 'c4Charges' },
  { id: 'c23', tier: 6, tierName: 'Tier 6 · Apex Megastructures', title: 'Sovereign Monolith', archetype: 'TOWER', seedCode: 'TOWER-8192', unlockStars: 34, requiredUpgrade: 'shapedC4' },
  { id: 'c24', tier: 6, tierName: 'Tier 6 · Apex Megastructures', title: 'Doomsday Redoubt', archetype: 'FORTRESS', seedCode: 'FORTRESS-9991', unlockStars: 34, requiredUpgrade: 'shapedC4' },
];

export interface ActiveUpgrades {
  carbideBit: boolean;
  seismicCharge: boolean;
  structuralScanner: boolean;
  c4Charges: boolean;
  overdriveHammer: boolean;
  shapedC4: boolean;
  tectonicResonator: boolean;
}

export function getUpgradeDef(id: UpgradeId): UpgradeDef | undefined {
  return UPGRADE_DEFS.find((u) => u.id === id);
}

export function isUpgradeUnlocked(id: UpgradeId, totalStars = getTotalStars()): boolean {
  const def = UPGRADE_DEFS.find((u) => u.id === id);
  return def ? totalStars >= def.requiredStars : false;
}

export function isContractUnlocked(contract: ContractDef, totalStars = getTotalStars()): boolean {
  if (totalStars < contract.unlockStars) return false;
  if (contract.requiredUpgrade && !isUpgradeUnlocked(contract.requiredUpgrade, totalStars)) {
    return false;
  }
  return true;
}

export function getActiveUpgrades(totalStars = getTotalStars()): ActiveUpgrades {
  const disabled = new Set(getSettings().disabledUpgrades ?? []);
  return {
    carbideBit: isUpgradeUnlocked('carbideBit', totalStars) && !disabled.has('carbideBit'),
    seismicCharge: isUpgradeUnlocked('seismicCharge', totalStars) && !disabled.has('seismicCharge'),
    structuralScanner:
      isUpgradeUnlocked('structuralScanner', totalStars) && !disabled.has('structuralScanner'),
    c4Charges: isUpgradeUnlocked('c4Charges', totalStars) && !disabled.has('c4Charges'),
    overdriveHammer:
      isUpgradeUnlocked('overdriveHammer', totalStars) && !disabled.has('overdriveHammer'),
    shapedC4: isUpgradeUnlocked('shapedC4', totalStars) && !disabled.has('shapedC4'),
    tectonicResonator:
      isUpgradeUnlocked('tectonicResonator', totalStars) && !disabled.has('tectonicResonator'),
  };
}

export function getContractStars(contract: ContractDef): number {
  const key = `${contract.archetype}:${contract.seedCode}`;
  return getSeedRecord(key)?.stars ?? getSeedRecord(contract.seedCode)?.stars ?? 0;
}

export function getNextRecommendedContract(totalStars = getTotalStars()): ContractDef {
  for (const contract of CONTRACT_DEFS) {
    if (isContractUnlocked(contract, totalStars) && getContractStars(contract) === 0) {
      return contract;
    }
  }
  return CONTRACT_DEFS[CONTRACT_DEFS.length - 1];
}
