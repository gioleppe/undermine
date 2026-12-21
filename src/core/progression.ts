import { getGrantedUpgrades, loadSaveData } from './storage';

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
  summary: string;
}

/**
 * Tools. Since the campaign update they are granted by mission rewards (first clear of the
 * rewarding mission, see src/campaign/missions.ts) — never by a star total. v1 saves keep the
 * ones they had already unlocked (storage.ts `LEGACY_UPGRADE_STARS`).
 */
export const UPGRADE_DEFS: readonly UpgradeDef[] = [
  {
    id: 'carbideBit',
    name: 'Carbide Bit',
    summary: '+45% drill speed on Concrete & Rebar',
  },
  {
    id: 'structuralScanner',
    name: 'Load Scanner',
    summary: 'Press [Q] / SCAN to highlight weak sandstone, keystones & hidden Armored Steel',
  },
  {
    id: 'seismicCharge',
    name: 'Seismic Charge',
    summary: '+45% Burst radius & 32% faster cooldown',
  },
  {
    id: 'c4Charges',
    name: 'C4 Demolition Pack',
    summary:
      '[G]/C4 plants charges, [X]/DET fires them in order. Missions issue their own charges; this pack adds a recharging C4 supply in Free Play',
  },
  {
    id: 'overdriveHammer',
    name: 'Overdrive Hammer',
    summary: 'Sustained drilling ramps up to +65% bore power',
  },
  {
    id: 'shapedC4',
    name: 'Shaped C4 Charges',
    summary: '+30% C4 breach radius, +1 charge in every mission loadout, faster Free Play recharge',
  },
  {
    id: 'tectonicResonator',
    name: 'Tectonic Resonator',
    summary: 'Bigger, harder Burst & a wider C4 shock shell',
  },
];

export const UPGRADE_IDS: readonly UpgradeId[] = UPGRADE_DEFS.map((u) => u.id);

export interface ActiveUpgrades {
  carbideBit: boolean;
  seismicCharge: boolean;
  structuralScanner: boolean;
  c4Charges: boolean;
  overdriveHammer: boolean;
  shapedC4: boolean;
  tectonicResonator: boolean;
}

export function isUpgradeId(id: string): id is UpgradeId {
  return (UPGRADE_IDS as readonly string[]).includes(id);
}

export function getUpgradeDef(id: UpgradeId): UpgradeDef | undefined {
  return UPGRADE_DEFS.find((u) => u.id === id);
}

/** An upgrade is unlocked iff it was granted (mission reward cleared, or grandfathered). */
export function isUpgradeUnlocked(id: UpgradeId, granted: readonly string[] = getGrantedUpgrades()): boolean {
  return granted.includes(id);
}

/** Unlocked AND not switched off in the Upgrades tab. */
export function getActiveUpgrades(): ActiveUpgrades {
  const save = loadSaveData();
  const granted = save.upgrades;
  const disabled = new Set(save.settings.disabledUpgrades ?? []);
  const on = (id: UpgradeId): boolean => granted.includes(id) && !disabled.has(id);
  return {
    carbideBit: on('carbideBit'),
    seismicCharge: on('seismicCharge'),
    structuralScanner: on('structuralScanner'),
    c4Charges: on('c4Charges'),
    overdriveHammer: on('overdriveHammer'),
    shapedC4: on('shapedC4'),
    tectonicResonator: on('tectonicResonator'),
  };
}
