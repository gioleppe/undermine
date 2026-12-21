import {
  CHUNK_SIZE,
  MATERIALS,
  VOXEL_SIZE,
  VoxelMaterial,
  voxelIndex,
  type VoxBinModuleData,
} from '../core';

export interface VoxelDamageResult {
  broken: boolean;
  material: VoxelMaterial;
  remainingHp: number;
  maxHp: number;
}

export interface StampModuleOptions {
  rotationY?: 0 | 1 | 2 | 3;
  materialOverride?: VoxelMaterial;
  replaceAirOnly?: boolean;
}

export interface CarveSphereOptions {
  /** Every destructible voxel in the sphere breaks outright (Bedrock is never damaged). */
  instantBreak?: boolean;
  /**
   * Armored Steel is immune to every carve unless this flag is set (only C4 sets it).
   * When `coreRadiusM` is given, the flag only applies inside the core (breach) radius.
   */
  armorPiercing?: boolean;
  /**
   * Blast mode (C4): voxels within this radius of the centre break outright (Armored Steel
   * too when `armorPiercing`); voxels between it and `radiusM` take `damageAmount` scaled by a
   * linear falloff from 1 at the core edge down to `shellMinFactor` at `radiusM`.
   */
  coreRadiusM?: number;
  /** Damage factor at the outer edge of the shock shell (default 0.15). */
  shellMinFactor?: number;
}

export interface CarveSphereHit {
  x: number;
  y: number;
  z: number;
  material: VoxelMaterial;
  broken: boolean;
  hp: number;
  maxHp: number;
  worldPos: [number, number, number];
}

export function chunkKey(cx: number, cy: number, cz: number): string {
  return `${cx},${cy},${cz}`;
}

export function parseChunkKey(key: string): [number, number, number] {
  const parts = key.split(',');
  return [Number(parts[0]), Number(parts[1]), Number(parts[2])];
}

export class VoxelGrid {
  readonly width: number;
  readonly height: number;
  readonly depth: number;

  readonly originX: number;
  readonly originY: number;
  readonly originZ: number;

  readonly materials: Uint8Array;
  readonly hp: Uint8Array;
  readonly stressMask: Uint8Array;
  readonly dirtyChunks: Set<string>;

  readonly chunksX: number;
  readonly chunksY: number;
  readonly chunksZ: number;
  private readonly layerSize: number;

  constructor(width: number, height: number, depth: number) {
    this.width = width;
    this.height = height;
    this.depth = depth;

    this.originX = -(width * VOXEL_SIZE) / 2;
    this.originY = 0;
    this.originZ = -(depth * VOXEL_SIZE) / 2;

    const total = width * height * depth;
    this.layerSize = width * depth;
    this.materials = new Uint8Array(total);
    this.hp = new Uint8Array(total);
    this.stressMask = new Uint8Array(total);
    this.dirtyChunks = new Set<string>();

    this.chunksX = Math.ceil(width / CHUNK_SIZE);
    this.chunksY = Math.ceil(height / CHUNK_SIZE);
    this.chunksZ = Math.ceil(depth / CHUNK_SIZE);
  }

  inBounds(x: number, y: number, z: number): boolean {
    return (
      x >= 0 &&
      x < this.width &&
      y >= 0 &&
      y < this.height &&
      z >= 0 &&
      z < this.depth
    );
  }

  index(x: number, y: number, z: number): number {
    return voxelIndex(x, y, z, this.width, this.depth);
  }

  coordsFromIndex(idx: number): [number, number, number] {
    const y = Math.floor(idx / this.layerSize);
    const rem = idx - y * this.layerSize;
    const z = Math.floor(rem / this.width);
    const x = rem - z * this.width;
    return [x, y, z];
  }

  get(x: number, y: number, z: number): VoxelMaterial {
    if (!this.inBounds(x, y, z)) return VoxelMaterial.Air;
    return this.materials[this.index(x, y, z)] as VoxelMaterial;
  }

  getHp(x: number, y: number, z: number): number {
    if (!this.inBounds(x, y, z)) return 0;
    return this.hp[this.index(x, y, z)];
  }

  set(
    x: number,
    y: number,
    z: number,
    mat: VoxelMaterial,
    customHp?: number
  ): void {
    if (!this.inBounds(x, y, z)) return;
    const idx = this.index(x, y, z);
    this.materials[idx] = mat;
    if (mat === VoxelMaterial.Air) {
      this.hp[idx] = 0;
      this.stressMask[idx] = 0;
    } else if (customHp !== undefined) {
      this.hp[idx] = Math.max(0, Math.min(255, Math.round(customHp)));
    } else {
      this.hp[idx] = MATERIALS[mat].hp;
    }
    this.markVoxelDirty(x, y, z);
  }

  setRaw(idx: number, mat: VoxelMaterial): void {
    this.materials[idx] = mat;
    this.hp[idx] = mat === VoxelMaterial.Air ? 0 : MATERIALS[mat].hp;
    if (mat === VoxelMaterial.Air) {
      this.stressMask[idx] = 0;
    }
  }

  markChunkDirty(cx: number, cy: number, cz: number): void {
    if (
      cx < 0 ||
      cx >= this.chunksX ||
      cy < 0 ||
      cy >= this.chunksY ||
      cz < 0 ||
      cz >= this.chunksZ
    ) {
      return;
    }
    this.dirtyChunks.add(chunkKey(cx, cy, cz));
  }

  private markVoxelDirty(x: number, y: number, z: number): void {
    const cx = Math.floor(x / CHUNK_SIZE);
    const cy = Math.floor(y / CHUNK_SIZE);
    const cz = Math.floor(z / CHUNK_SIZE);
    this.markChunkDirty(cx, cy, cz);

    const lx = x - cx * CHUNK_SIZE;
    const ly = y - cy * CHUNK_SIZE;
    const lz = z - cz * CHUNK_SIZE;

    if (lx === 0) this.markChunkDirty(cx - 1, cy, cz);
    else if (lx === CHUNK_SIZE - 1) this.markChunkDirty(cx + 1, cy, cz);

    if (ly === 0) this.markChunkDirty(cx, cy - 1, cz);
    else if (ly === CHUNK_SIZE - 1) this.markChunkDirty(cx, cy + 1, cz);

    if (lz === 0) this.markChunkDirty(cx, cy, cz - 1);
    else if (lz === CHUNK_SIZE - 1) this.markChunkDirty(cx, cy, cz + 1);
  }

  markAllDirty(): void {
    for (let cy = 0; cy < this.chunksY; cy++) {
      for (let cz = 0; cz < this.chunksZ; cz++) {
        for (let cx = 0; cx < this.chunksX; cx++) {
          this.dirtyChunks.add(chunkKey(cx, cy, cz));
        }
      }
    }
  }

  clearDirtyChunks(): void {
    this.dirtyChunks.clear();
  }

  damage(x: number, y: number, z: number, amount: number): VoxelDamageResult {
    if (!this.inBounds(x, y, z)) {
      return {
        broken: false,
        material: VoxelMaterial.Air,
        remainingHp: 0,
        maxHp: 0,
      };
    }

    const idx = this.index(x, y, z);
    const mat = this.materials[idx] as VoxelMaterial;
    if (mat === VoxelMaterial.Air) {
      return {
        broken: false,
        material: VoxelMaterial.Air,
        remainingHp: 0,
        maxHp: 0,
      };
    }

    const spec = MATERIALS[mat];
    const maxHp = spec.hp;

    if (mat === VoxelMaterial.Bedrock || !spec.destructible) {
      return {
        broken: false,
        material: mat,
        remainingHp: this.hp[idx],
        maxHp,
      };
    }

    const nextHp = this.hp[idx] - amount;
    if (nextHp <= 0) {
      this.materials[idx] = VoxelMaterial.Air;
      this.hp[idx] = 0;
      this.stressMask[idx] = 0;
      this.markVoxelDirty(x, y, z);
      return {
        broken: true,
        material: mat,
        remainingHp: 0,
        maxHp,
      };
    }

    const storedHp = Math.max(1, Math.min(255, Math.round(nextHp)));
    if (storedHp !== this.hp[idx]) {
      this.hp[idx] = storedHp;
      this.markVoxelDirty(x, y, z);
    }

    return {
      broken: false,
      material: mat,
      remainingHp: this.hp[idx],
      maxHp,
    };
  }

  voxelToWorld(x: number, y: number, z: number): [number, number, number] {
    return [
      this.originX + (x + 0.5) * VOXEL_SIZE,
      this.originY + (y + 0.5) * VOXEL_SIZE,
      this.originZ + (z + 0.5) * VOXEL_SIZE,
    ];
  }

  worldToVoxel(wx: number, wy: number, wz: number): [number, number, number] {
    return [
      Math.floor((wx - this.originX) / VOXEL_SIZE),
      Math.floor((wy - this.originY) / VOXEL_SIZE),
      Math.floor((wz - this.originZ) / VOXEL_SIZE),
    ];
  }

  countSolid(): number {
    let count = 0;
    const mats = this.materials;
    for (let i = 0; i < mats.length; i++) {
      if (mats[i] !== VoxelMaterial.Air) count++;
    }
    return count;
  }

  countByMaterial(): Record<VoxelMaterial, number> {
    const counts: Record<VoxelMaterial, number> = {
      [VoxelMaterial.Air]: 0,
      [VoxelMaterial.Bedrock]: 0,
      [VoxelMaterial.Sandstone]: 0,
      [VoxelMaterial.Concrete]: 0,
      [VoxelMaterial.Stone]: 0,
      [VoxelMaterial.Rebar]: 0,
      [VoxelMaterial.Keystone]: 0,
      [VoxelMaterial.ArmoredSteel]: 0,
    };
    const mats = this.materials;
    for (let i = 0; i < mats.length; i++) {
      const m = mats[i] as VoxelMaterial;
      counts[m] = (counts[m] ?? 0) + 1;
    }
    return counts;
  }

  stampModule(
    mod: VoxBinModuleData,
    ox: number,
    oy: number,
    oz: number,
    options?: StampModuleOptions
  ): number {
    const { width: mw, height: mh, depth: md } = mod.header;
    const data = mod.voxels;
    const rot = (options?.rotationY ?? 0) & 3;
    const override = options?.materialOverride;
    const replaceAirOnly = options?.replaceAirOnly ?? false;

    let stamped = 0;
    for (let ly = 0; ly < mh; ly++) {
      for (let lz = 0; lz < md; lz++) {
        for (let lx = 0; lx < mw; lx++) {
          const srcIdx = lx + lz * mw + ly * mw * md;
          const rawMat = data[srcIdx] as VoxelMaterial;
          if (rawMat === VoxelMaterial.Air) continue;

          let rx = lx;
          let rz = lz;
          if (rot === 1) {
            rx = md - 1 - lz;
            rz = lx;
          } else if (rot === 2) {
            rx = mw - 1 - lx;
            rz = md - 1 - lz;
          } else if (rot === 3) {
            rx = lz;
            rz = mw - 1 - lx;
          }

          const gx = ox + rx;
          const gy = oy + ly;
          const gz = oz + rz;
          if (!this.inBounds(gx, gy, gz)) continue;
          if (replaceAirOnly && this.get(gx, gy, gz) !== VoxelMaterial.Air) {
            continue;
          }

          this.set(gx, gy, gz, override ?? rawMat);
          stamped++;
        }
      }
    }

    return stamped;
  }

  fillBox(
    x0: number,
    y0: number,
    z0: number,
    x1: number,
    y1: number,
    z1: number,
    mat: VoxelMaterial
  ): void {
    const minX = Math.max(0, Math.min(x0, x1));
    const maxX = Math.min(this.width - 1, Math.max(x0, x1));
    const minY = Math.max(0, Math.min(y0, y1));
    const maxY = Math.min(this.height - 1, Math.max(y0, y1));
    const minZ = Math.max(0, Math.min(z0, z1));
    const maxZ = Math.min(this.depth - 1, Math.max(z0, z1));

    for (let y = minY; y <= maxY; y++) {
      for (let z = minZ; z <= maxZ; z++) {
        for (let x = minX; x <= maxX; x++) {
          this.set(x, y, z, mat);
        }
      }
    }
  }

  carveSphere(
    wx: number,
    wy: number,
    wz: number,
    radiusM: number,
    damageAmount: number,
    options?: CarveSphereOptions
  ): CarveSphereHit[] {
    const hits: CarveSphereHit[] = [];
    if (radiusM <= 0) return hits;

    const rVoxels = Math.ceil(radiusM / VOXEL_SIZE);
    const [cx, cy, cz] = this.worldToVoxel(wx, wy, wz);
    const minX = Math.max(0, cx - rVoxels);
    const maxX = Math.min(this.width - 1, cx + rVoxels);
    const minY = Math.max(0, cy - rVoxels);
    const maxY = Math.min(this.height - 1, cy + rVoxels);
    const minZ = Math.max(0, cz - rVoxels);
    const maxZ = Math.min(this.depth - 1, cz + rVoxels);
    const rSq = radiusM * radiusM;
    const instantBreak = options?.instantBreak ?? false;
    const armorPiercing = options?.armorPiercing ?? false;
    const coreRadius = options?.coreRadiusM;
    const blastMode = coreRadius !== undefined && coreRadius > 0;
    const coreR = blastMode ? Math.min(coreRadius, radiusM) : 0;
    const coreSq = coreR * coreR;
    const shellSpan = Math.max(1e-4, radiusM - coreR);
    const shellMin = Math.max(0, Math.min(1, options?.shellMinFactor ?? 0.15));

    for (let y = minY; y <= maxY; y++) {
      const py = this.originY + (y + 0.5) * VOXEL_SIZE;
      const dy = py - wy;
      const dySq = dy * dy;
      if (dySq > rSq) continue;

      for (let z = minZ; z <= maxZ; z++) {
        const pz = this.originZ + (z + 0.5) * VOXEL_SIZE;
        const dz = pz - wz;
        const dyzSq = dySq + dz * dz;
        if (dyzSq > rSq) continue;

        for (let x = minX; x <= maxX; x++) {
          const px = this.originX + (x + 0.5) * VOXEL_SIZE;
          const dx = px - wx;
          const dSq = dx * dx + dyzSq;
          if (dSq > rSq) continue;

          const mat = this.get(x, y, z);
          if (mat === VoxelMaterial.Air) continue;

          let amount = damageAmount;
          let breakNow = instantBreak;
          let pierce = armorPiercing;
          if (blastMode) {
            if (dSq <= coreSq) {
              breakNow = true;
            } else {
              pierce = false;
              const t = (Math.sqrt(dSq) - coreR) / shellSpan;
              amount = damageAmount * (1 - (1 - shellMin) * Math.min(1, Math.max(0, t)));
            }
          }

          if (mat === VoxelMaterial.ArmoredSteel && !pierce) {
            // Drill-proof / burst-proof: report the contact (for spark feedback) but deal no damage.
            const steelIdx = this.index(x, y, z);
            hits.push({
              x,
              y,
              z,
              material: mat,
              broken: false,
              hp: this.hp[steelIdx],
              maxHp: MATERIALS[mat].hp,
              worldPos: [px, py, pz],
            });
            continue;
          }

          if (breakNow && mat !== VoxelMaterial.Bedrock) {
            amount = 255;
          }
          const res = this.damage(x, y, z, amount);
          hits.push({
            x,
            y,
            z,
            material: res.material,
            broken: res.broken,
            hp: res.remainingHp,
            maxHp: res.maxHp,
            worldPos: [px, py, pz],
          });
        }
      }
    }

    return hits;
  }

  highlightStressVoxels(indices: number[], active: boolean): void {
    const val = active ? 1 : 0;
    const len = this.materials.length;
    for (let i = 0; i < indices.length; i++) {
      const idx = indices[i];
      if (idx < 0 || idx >= len) continue;
      if (this.stressMask[idx] === val) continue;
      this.stressMask[idx] = val;
      const [x, y, z] = this.coordsFromIndex(idx);
      this.markVoxelDirty(x, y, z);
    }
  }
}
