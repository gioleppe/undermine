import * as THREE from 'three';
import { CHUNK_SIZE, MATERIALS, VOXEL_SIZE, VoxelMaterial } from '../core';
import { chunkKey, parseChunkKey, VoxelGrid } from './voxelGrid';

const AO_CURVE = [0.42, 0.64, 0.82, 1.0] as const;
const CRACK_MULT = [1.0, 0.82, 0.64, 0.45] as const;

// Directional face shade multipliers: +X, -X, +Y, -Y, +Z, -Z
const FACE_SHADE = [0.92, 0.86, 1.0, 0.72, 0.89, 0.82] as const;

// Precomputed linear RGB table for each material (every VoxelMaterial, incl. Armored Steel)
const LINEAR_COLORS: Array<[number, number, number]> = [];
{
  const tmp = new THREE.Color();
  for (let m = 0; m <= VoxelMaterial.ArmoredSteel; m++) {
    tmp.setHex(MATERIALS[m as VoxelMaterial].colorHex);
    LINEAR_COLORS[m] = [tmp.r, tmp.g, tmp.b];
  }
}

const STRESS_COLOR = new THREE.Color(0xff8c1a);

/**
 * Armored Steel plate pattern (readability): steel faces are split into riveted plates —
 * a darker seam every PLATE voxels plus alternating plate tones — so steel never reads as
 * shadowed stone. Encoded in the greedy mask key, so it only costs extra quads on steel.
 * 0 = not steel / no pattern, 1 = seam, 2 = plate A, 3 = plate B.
 */
const STEEL_PLATE = 4;
const STEEL_PATTERN_MULT = [1.0, 0.62, 1.0, 0.9] as const;

function steelPattern(d: number, x: number, y: number, z: number): number {
  if (d === 1) {
    // Top / bottom faces: checker of plates, seams on both axes.
    if (x % STEEL_PLATE === 0 || z % STEEL_PLATE === 0) return 1;
    return (((x / STEEL_PLATE) | 0) + ((z / STEEL_PLATE) | 0)) & 1 ? 3 : 2;
  }
  // Side faces: horizontal seams (plate courses), plate tone alternates per course and column.
  const h = d === 0 ? z : x;
  if (y % STEEL_PLATE === 0) return 1;
  return (((y / STEEL_PLATE) | 0) + ((h / (STEEL_PLATE * 2)) | 0)) & 1 ? 3 : 2;
}
const STRESS_R = STRESS_COLOR.r;
const STRESS_G = STRESS_COLOR.g;
const STRESS_B = STRESS_COLOR.b;

interface GreedySampler {
  width: number;
  height: number;
  depth: number;
  getMat(x: number, y: number, z: number): VoxelMaterial;
  getCrackBucket(x: number, y: number, z: number, mat: VoxelMaterial): number;
  getStress(x: number, y: number, z: number): number;
}

function vertexAO(side1: boolean, side2: boolean, corner: boolean): number {
  if (side1 && side2) return 0;
  return 3 - ((side1 ? 1 : 0) + (side2 ? 1 : 0) + (corner ? 1 : 0));
}

function computeCellHash(x: number, y: number, z: number): number {
  // Subtle deterministic brightness variation per voxel coordinate
  let h = (x * 374761393 + y * 668265263 + z * 2147483647) | 0;
  h = ((h ^ (h >>> 13)) * 1274126177) | 0;
  return ((h ^ (h >>> 16)) >>> 0) % 100 / 100;
}

function packMaskKey(
  mat: number,
  crackBucket: number,
  ao00: number,
  ao10: number,
  ao11: number,
  ao01: number,
  stress: number,
  pattern: number
): number {
  return (
    mat |
    (crackBucket << 3) |
    (stress << 5) |
    (ao00 << 6) |
    (ao10 << 8) |
    (ao11 << 10) |
    (ao01 << 12) |
    (pattern << 14)
  );
}

function crackBucketFromHp(hp: number, maxHp: number): number {
  if (maxHp <= 0 || hp >= maxHp) return 0;
  const ratio = hp / maxHp;
  if (ratio >= 0.66) return 1;
  if (ratio >= 0.33) return 2;
  return 3;
}

function buildGreedyMesh(
  sampler: GreedySampler,
  minX: number,
  minY: number,
  minZ: number,
  maxX: number,
  maxY: number,
  maxZ: number,
  originX: number,
  originY: number,
  originZ: number
): THREE.BufferGeometry | null {
  const positions: number[] = [];
  const normals: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];

  const mins = [minX, minY, minZ];
  const maxs = [maxX, maxY, maxZ];
  const origins = [originX, originY, originZ];

  const pos = [0, 0, 0];
  const nPos = [0, 0, 0];
  const q = [0, 0, 0];
  const du = [0, 0, 0];
  const dv = [0, 0, 0];

  const isSolid = (x: number, y: number, z: number): boolean =>
    sampler.getMat(x, y, z) !== VoxelMaterial.Air;

  let vertexCount = 0;

  // Sweep all 3 axes (X=0, Y=1, Z=2) in both directions
  for (let d = 0; d < 3; d++) {
    const u = (d + 1) % 3;
    const v = (d + 2) % 3;

    const uMin = mins[u];
    const uLen = maxs[u] - mins[u];
    const vMin = mins[v];
    const vLen = maxs[v] - mins[v];

    if (uLen <= 0 || vLen <= 0) continue;

    const udx = u === 0 ? 1 : 0;
    const udy = u === 1 ? 1 : 0;
    const udz = u === 2 ? 1 : 0;
    const vdx = v === 0 ? 1 : 0;
    const vdy = v === 1 ? 1 : 0;
    const vdz = v === 2 ? 1 : 0;

    const mask = new Int32Array(uLen * vLen);

    for (let dir = 0; dir < 2; dir++) {
      // dir === 0: positive normal (+d); dir === 1: negative normal (-d)
      const isBack = dir === 1;
      const nSign = isBack ? -1 : 1;
      const faceIdx = d * 2 + dir;
      const faceShade = FACE_SHADE[faceIdx];

      const nx = d === 0 ? nSign : 0;
      const ny = d === 1 ? nSign : 0;
      const nz = d === 2 ? nSign : 0;

      for (let slice = mins[d]; slice < maxs[d]; slice++) {
        mask.fill(0);
        let anyVisible = false;

        pos[d] = slice;
        nPos[d] = slice + nSign;

        for (let j = 0; j < vLen; j++) {
          const cv = vMin + j;
          pos[v] = cv;
          nPos[v] = cv;
          for (let i = 0; i < uLen; i++) {
            const cu = uMin + i;
            pos[u] = cu;
            nPos[u] = cu;

            const px = pos[0];
            const py = pos[1];
            const pz = pos[2];
            const mat = sampler.getMat(px, py, pz);
            if (mat === VoxelMaterial.Air) continue;

            const npx = nPos[0];
            const npy = nPos[1];
            const npz = nPos[2];
            if (sampler.getMat(npx, npy, npz) !== VoxelMaterial.Air) {
              continue;
            }

            const crack = sampler.getCrackBucket(px, py, pz, mat);
            const stress = sampler.getStress(px, py, pz);

            // Sample AO occluders on the adjacent air plane (nPos) without heap allocations
            const s1Neg = isSolid(npx - udx, npy - udy, npz - udz);
            const s1Pos = isSolid(npx + udx, npy + udy, npz + udz);
            const s2Neg = isSolid(npx - vdx, npy - vdy, npz - vdz);
            const s2Pos = isSolid(npx + vdx, npy + vdy, npz + vdz);

            const c00 = isSolid(npx - udx - vdx, npy - udy - vdy, npz - udz - vdz);
            const c10 = isSolid(npx + udx - vdx, npy + udy - vdy, npz + udz - vdz);
            const c11 = isSolid(npx + udx + vdx, npy + udy + vdy, npz + udz + vdz);
            const c01 = isSolid(npx - udx + vdx, npy - udy + vdy, npz - udz + vdz);

            const ao00 = vertexAO(s1Neg, s2Neg, c00);
            const ao10 = vertexAO(s1Pos, s2Neg, c10);
            const ao11 = vertexAO(s1Pos, s2Pos, c11);
            const ao01 = vertexAO(s1Neg, s2Pos, c01);

            mask[i + j * uLen] = packMaskKey(
              mat,
              crack,
              ao00,
              ao10,
              ao11,
              ao01,
              stress,
              mat === VoxelMaterial.ArmoredSteel ? steelPattern(d, px, py, pz) : 0
            );
            anyVisible = true;
          }
        }

        if (!anyVisible) continue;

        // Greedy 2D rectangle merging
        for (let j = 0; j < vLen; j++) {
          for (let i = 0; i < uLen; ) {
            const key = mask[i + j * uLen];
            if (key === 0) {
              i++;
              continue;
            }

            // Expand width along u
            let w = 1;
            while (i + w < uLen && mask[i + w + j * uLen] === key) {
              w++;
            }

            // Expand height along v
            let h = 1;
            outer: while (j + h < vLen) {
              const rowOffset = (j + h) * uLen;
              for (let k = 0; k < w; k++) {
                if (mask[i + k + rowOffset] !== key) {
                  break outer;
                }
              }
              h++;
            }

            // Clear merged cells
            for (let l = 0; l < h; l++) {
              const rowOffset = (j + l) * uLen;
              for (let k = 0; k < w; k++) {
                mask[i + k + rowOffset] = 0;
              }
            }

            // Unpack key
            const mat = key & 0x7;
            const crackBucket = (key >> 3) & 0x3;
            const stressFlag = (key >> 5) & 0x1;
            const ao00 = (key >> 6) & 0x3;
            const ao10 = (key >> 8) & 0x3;
            const ao11 = (key >> 10) & 0x3;
            const ao01 = (key >> 12) & 0x3;
            const pattern = (key >> 14) & 0x3;

            q[d] = slice + (isBack ? 0 : 1);
            q[u] = uMin + i;
            q[v] = vMin + j;

            du[0] = 0;
            du[1] = 0;
            du[2] = 0;
            du[u] = w;

            dv[0] = 0;
            dv[1] = 0;
            dv[2] = 0;
            dv[v] = h;

            const p00x = origins[0] + q[0] * VOXEL_SIZE;
            const p00y = origins[1] + q[1] * VOXEL_SIZE;
            const p00z = origins[2] + q[2] * VOXEL_SIZE;

            const p10x = origins[0] + (q[0] + du[0]) * VOXEL_SIZE;
            const p10y = origins[1] + (q[1] + du[1]) * VOXEL_SIZE;
            const p10z = origins[2] + (q[2] + du[2]) * VOXEL_SIZE;

            const p11x = origins[0] + (q[0] + du[0] + dv[0]) * VOXEL_SIZE;
            const p11y = origins[1] + (q[1] + du[1] + dv[1]) * VOXEL_SIZE;
            const p11z = origins[2] + (q[2] + du[2] + dv[2]) * VOXEL_SIZE;

            const p01x = origins[0] + (q[0] + dv[0]) * VOXEL_SIZE;
            const p01y = origins[1] + (q[1] + dv[1]) * VOXEL_SIZE;
            const p01z = origins[2] + (q[2] + dv[2]) * VOXEL_SIZE;

            const baseColor = LINEAR_COLORS[mat] ?? LINEAR_COLORS[VoxelMaterial.Concrete];
            const crackMult = CRACK_MULT[crackBucket];
            const variation = 0.94 + computeCellHash(q[0], q[1], q[2]) * 0.12;
            const shade = faceShade * crackMult * variation * STEEL_PATTERN_MULT[pattern];

            let cr = baseColor[0] * shade;
            let cg = baseColor[1] * shade;
            let cb = baseColor[2] * shade;

            if (stressFlag === 1) {
              // Amber/orange telegraph flash tint
              cr = cr * 0.3 + STRESS_R * 0.7;
              cg = cg * 0.3 + STRESS_G * 0.7;
              cb = cb * 0.3 + STRESS_B * 0.7;
            }

            const m00 = AO_CURVE[ao00];
            const m10 = AO_CURVE[ao10];
            const m11 = AO_CURVE[ao11];
            const m01 = AO_CURVE[ao01];

            // Emit 4 vertices: 0=p00, 1=p10, 2=p11, 3=p01
            positions.push(
              p00x, p00y, p00z,
              p10x, p10y, p10z,
              p11x, p11y, p11z,
              p01x, p01y, p01z
            );
            normals.push(
              nx, ny, nz,
              nx, ny, nz,
              nx, ny, nz,
              nx, ny, nz
            );
            colors.push(
              cr * m00, cg * m00, cb * m00,
              cr * m10, cg * m10, cb * m10,
              cr * m11, cg * m11, cb * m11,
              cr * m01, cg * m01, cb * m01
            );

            // Flip quad diagonal when needed to avoid AO interpolation artifacts
            const flip = ao00 + ao11 > ao10 + ao01;
            const v0 = vertexCount;
            if (!isBack) {
              if (flip) {
                indices.push(v0, v0 + 1, v0 + 2, v0, v0 + 2, v0 + 3);
              } else {
                indices.push(v0 + 1, v0 + 2, v0 + 3, v0 + 1, v0 + 3, v0);
              }
            } else {
              if (flip) {
                indices.push(v0, v0 + 2, v0 + 1, v0, v0 + 3, v0 + 2);
              } else {
                indices.push(v0 + 1, v0 + 3, v0 + 2, v0 + 1, v0, v0 + 3);
              }
            }

            vertexCount += 4;
            i += w;
          }
        }
      }
    }
  }

  if (vertexCount === 0) return null;

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setIndex(indices);
  geometry.computeBoundingSphere();
  return geometry;
}

export class VoxelChunkMeshManager {
  readonly group: THREE.Group;
  readonly material: THREE.MeshStandardMaterial;
  private readonly meshes = new Map<string, THREE.Mesh>();

  constructor() {
    this.group = new THREE.Group();
    this.group.name = 'VoxelChunks';
    this.material = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.85,
      metalness: 0.1,
    });
  }

  private buildChunk(
    grid: VoxelGrid,
    cx: number,
    cy: number,
    cz: number
  ): void {
    const key = chunkKey(cx, cy, cz);
    const existing = this.meshes.get(key);

    const minX = cx * CHUNK_SIZE;
    const minY = cy * CHUNK_SIZE;
    const minZ = cz * CHUNK_SIZE;
    const maxX = Math.min(grid.width, minX + CHUNK_SIZE);
    const maxY = Math.min(grid.height, minY + CHUNK_SIZE);
    const maxZ = Math.min(grid.depth, minZ + CHUNK_SIZE);

    const sampler: GreedySampler = {
      width: grid.width,
      height: grid.height,
      depth: grid.depth,
      getMat: (x, y, z) => grid.get(x, y, z),
      getCrackBucket: (x, y, z, mat) => {
        if (!grid.inBounds(x, y, z)) return 0;
        const hp = grid.hp[grid.index(x, y, z)];
        return crackBucketFromHp(hp, MATERIALS[mat].hp);
      },
      getStress: (x, y, z) => {
        if (!grid.inBounds(x, y, z)) return 0;
        return grid.stressMask[grid.index(x, y, z)];
      },
    };

    const geometry = buildGreedyMesh(
      sampler,
      minX,
      minY,
      minZ,
      maxX,
      maxY,
      maxZ,
      grid.originX,
      grid.originY,
      grid.originZ
    );

    if (!geometry) {
      if (existing) {
        this.group.remove(existing);
        existing.geometry.dispose();
        this.meshes.delete(key);
      }
      return;
    }

    if (existing) {
      existing.geometry.dispose();
      existing.geometry = geometry;
    } else {
      const mesh = new THREE.Mesh(geometry, this.material);
      mesh.name = `chunk_${key}`;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.group.add(mesh);
      this.meshes.set(key, mesh);
    }
  }

  rebuildDirtyChunks(grid: VoxelGrid): number {
    if (grid.dirtyChunks.size === 0) return 0;

    let rebuilt = 0;
    for (const key of grid.dirtyChunks) {
      const [cx, cy, cz] = parseChunkKey(key);
      if (
        cx < 0 ||
        cx >= grid.chunksX ||
        cy < 0 ||
        cy >= grid.chunksY ||
        cz < 0 ||
        cz >= grid.chunksZ
      ) {
        continue;
      }
      this.buildChunk(grid, cx, cy, cz);
      rebuilt++;
    }

    grid.clearDirtyChunks();
    return rebuilt;
  }

  rebuildAll(grid: VoxelGrid): void {
    for (const mesh of this.meshes.values()) {
      this.group.remove(mesh);
      mesh.geometry.dispose();
    }
    this.meshes.clear();

    for (let cy = 0; cy < grid.chunksY; cy++) {
      for (let cz = 0; cz < grid.chunksZ; cz++) {
        for (let cx = 0; cx < grid.chunksX; cx++) {
          this.buildChunk(grid, cx, cy, cz);
        }
      }
    }

    grid.clearDirtyChunks();
  }

  dispose(): void {
    for (const mesh of this.meshes.values()) {
      this.group.remove(mesh);
      mesh.geometry.dispose();
    }
    this.meshes.clear();
    this.material.dispose();
  }
}

export function buildClusterGeometry(
  voxels: Array<{ x: number; y: number; z: number; material: VoxelMaterial }>,
  originOffset: [number, number, number] = [0, 0, 0]
): THREE.BufferGeometry {
  if (voxels.length === 0) {
    return new THREE.BufferGeometry();
  }

  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;

  for (let i = 0; i < voxels.length; i++) {
    const v = voxels[i];
    if (v.x < minX) minX = v.x;
    if (v.y < minY) minY = v.y;
    if (v.z < minZ) minZ = v.z;
    if (v.x > maxX) maxX = v.x;
    if (v.y > maxY) maxY = v.y;
    if (v.z > maxZ) maxZ = v.z;
  }

  const w = maxX - minX + 1;
  const h = maxY - minY + 1;
  const d = maxZ - minZ + 1;
  const layer = w * d;
  const data = new Uint8Array(w * h * d);

  for (let i = 0; i < voxels.length; i++) {
    const v = voxels[i];
    if (v.material === VoxelMaterial.Air) continue;
    const lx = v.x - minX;
    const ly = v.y - minY;
    const lz = v.z - minZ;
    data[lx + lz * w + ly * layer] = v.material;
  }

  const sampler: GreedySampler = {
    width: w,
    height: h,
    depth: d,
    getMat: (x, y, z) => {
      if (x < 0 || x >= w || y < 0 || y >= h || z < 0 || z >= d) {
        return VoxelMaterial.Air;
      }
      return data[x + z * w + y * layer] as VoxelMaterial;
    },
    getCrackBucket: () => 0,
    getStress: () => 0,
  };

  const geometry = buildGreedyMesh(
    sampler,
    0,
    0,
    0,
    w,
    h,
    d,
    originOffset[0] + minX * VOXEL_SIZE,
    originOffset[1] + minY * VOXEL_SIZE,
    originOffset[2] + minZ * VOXEL_SIZE
  );

  return geometry ?? new THREE.BufferGeometry();
}
