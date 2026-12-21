export enum VoxelMaterial {
  Air = 0,
  Bedrock = 1,
  Sandstone = 2,
  Concrete = 3,
  Stone = 4,
  Rebar = 5,
  Keystone = 6,
  ArmoredSteel = 7,
}

export interface MaterialSpec {
  id: VoxelMaterial;
  name: string;
  hp: number;
  density: number;
  hardness: number;
  colorHex: number;
  drillSpeedMultiplier: number;
  destructible: boolean;
  /** If true, Drill, Burst and debris crush deal no damage; only a C4 breach (armor-piercing carve) removes it. */
  blastResistant?: boolean;
  audioPitch: number;
  chipSprite: string;
  sparks: boolean;
}

export const MATERIALS: Record<VoxelMaterial, MaterialSpec> = {
  [VoxelMaterial.Air]: {
    id: VoxelMaterial.Air,
    name: 'Air',
    hp: 0,
    density: 0,
    hardness: 0,
    colorHex: 0x000000,
    drillSpeedMultiplier: 0,
    destructible: false,
    audioPitch: 1.0,
    chipSprite: '',
    sparks: false,
  },
  [VoxelMaterial.Bedrock]: {
    id: VoxelMaterial.Bedrock,
    name: 'Bedrock',
    hp: 255,
    density: 4.0,
    hardness: 1.0,
    colorHex: 0x2b2f36,
    drillSpeedMultiplier: 0,
    destructible: false,
    audioPitch: 0.65,
    chipSprite: 'chip_stone',
    sparks: true,
  },
  [VoxelMaterial.Sandstone]: {
    id: VoxelMaterial.Sandstone,
    name: 'Sandstone',
    hp: 30,
    density: 1.6,
    hardness: 0.28,
    colorHex: 0xd2a872,
    drillSpeedMultiplier: 1.7,
    destructible: true,
    audioPitch: 0.82,
    chipSprite: 'chip_sandstone',
    sparks: false,
  },
  [VoxelMaterial.Concrete]: {
    id: VoxelMaterial.Concrete,
    name: 'Concrete',
    hp: 65,
    density: 2.3,
    hardness: 0.55,
    colorHex: 0x8f949a,
    drillSpeedMultiplier: 1.0,
    destructible: true,
    audioPitch: 1.0,
    chipSprite: 'chip_concrete',
    sparks: false,
  },
  [VoxelMaterial.Stone]: {
    id: VoxelMaterial.Stone,
    name: 'Stone',
    hp: 110,
    density: 2.8,
    hardness: 0.78,
    colorHex: 0x5c6873,
    drillSpeedMultiplier: 0.62,
    destructible: true,
    audioPitch: 0.74,
    chipSprite: 'chip_stone',
    sparks: false,
  },
  [VoxelMaterial.Rebar]: {
    id: VoxelMaterial.Rebar,
    name: 'Rebar',
    hp: 185,
    density: 3.6,
    hardness: 0.96,
    colorHex: 0x6c4c3f,
    drillSpeedMultiplier: 0.34,
    destructible: true,
    audioPitch: 1.45,
    chipSprite: 'chip_rebar',
    sparks: true,
  },
  [VoxelMaterial.Keystone]: {
    id: VoxelMaterial.Keystone,
    name: 'Keystone',
    hp: 55,
    density: 2.4,
    hardness: 0.5,
    colorHex: 0xf59e0b,
    drillSpeedMultiplier: 1.05,
    destructible: true,
    audioPitch: 1.18,
    chipSprite: 'chip_concrete',
    sparks: false,
  },
  [VoxelMaterial.ArmoredSteel]: {
    id: VoxelMaterial.ArmoredSteel,
    name: 'Armored Steel',
    hp: 255,
    density: 4.5,
    hardness: 1.0,
    colorHex: 0x8fb4d6,
    drillSpeedMultiplier: 0,
    destructible: true,
    blastResistant: true,
    audioPitch: 1.7,
    chipSprite: 'chip_rebar',
    sparks: true,
  },
};

export function getMaterialSpec(material: VoxelMaterial): MaterialSpec {
  return MATERIALS[material] ?? MATERIALS[VoxelMaterial.Air];
}
