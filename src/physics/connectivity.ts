import {
  MATERIALS,
  SUPPORT_RATIO_MIN,
  VoxelMaterial,
} from '../core';
import type { VoxelGrid } from '../voxel/voxelGrid';

export interface DetachedClusterData {
  indices: Int32Array;
  materials: Uint8Array;
  voxelCount: number;
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
  centerVoxel: [number, number, number];
  mass: number;
  coreVoxelCount: number;
  dominantMaterial: VoxelMaterial;
}

export interface ConnectivityResult {
  groundedMask: Uint8Array;
  detachedClusters: DetachedClusterData[];
  totalSolid: number;
  groundedCount: number;
}

export interface StressFailureCandidate {
  neckVoxels: number[];
  supportedVoxelCount: number;
  supportRatio: number;
  worldCenter: [number, number, number];
}

export interface StructuralStressResult {
  minSupportRatio: number;
  failures: StressFailureCandidate[];
}

/**
 * Calibrated compressive strength factor per material relative to its density.
 *
 * With `SUPPORT_RATIO_MIN = 0.08`, a concrete cross-section (`density * 8.0`)
 * satisfies:
 *   supportRatio = sum(neckStrength) / sum(supportedMass)
 *                = 8.0 * (neckVoxelCount / supportedVoxelCount)   [uniform concrete]
 *
 * Calibration check:
 * - Intact pavilion (4 piers × 16 = 64 neck voxels, ~4100 supported concrete): 0.125 (> 0.08)
 * - Undercut to 32 neck voxels (half support removed): 0.065 (< 0.08 -> telegraph & fracture)
 * - Intact arch/bridge (2–4 piers, ~50–64 neck voxels, ~2000–3400 upper): 0.15–0.25 (> 0.08)
 * - Intact bunker perimeter walls (~420 neck, ~8400 upper): 0.40 (> 0.08)
 * - Sandstone is weaker (6.0×) so soft strata undercut cleanly.
 * - Rebar is much stronger (15.0×) encouraging bypass drilling.
 * - Armored Steel (40.0×) is drill-proof; a steel spine carries ~10 concrete voxels per voxel
 *   and only shears when overloaded (i.e. after enough sibling spines were blasted with C4).
 */
const MATERIAL_STRENGTH_FACTOR = new Float32Array([
  0.0,  // Air
  20.0, // Bedrock
  6.0,  // Sandstone
  8.0,  // Concrete
  9.6,  // Stone
  15.0, // Rebar
  8.0,  // Keystone
  40.0, // ArmoredSteel (~10x a concrete voxel: a 2x2 steel spine carries a whole pier's load)
]);

const MIN_SUPPORTED_VOXELS_FOR_STRESS = 18;
const MAX_NECK_VOXELS_FULL_FRACTURE = 48;
const MIN_FAILURE_SEPARATION_M = 0.6;
const NUM_MATERIALS = 8;

// Reusable module-level scratch buffers to eliminate per-call allocations.
let scratchCapacity = 0;
let scratchQueue = new Int32Array(0);
let scratchVisited = new Uint8Array(0);
let scratchCluster = new Int32Array(0);
let scratchDsuParent = new Int32Array(0);
let scratchDsuRank = new Uint8Array(0);
let scratchCompMass = new Float32Array(0);
let scratchCompCount = new Int32Array(0);
let scratchCompNeckMass = new Float32Array(0);
let scratchCompNeckStrength = new Float32Array(0);
let scratchCompNeckCount = new Int32Array(0);
let scratchCompTouched = new Uint8Array(0);
let scratchMaterialDensities = new Float32Array(NUM_MATERIALS);
let scratchMaterialStrengths = new Float32Array(NUM_MATERIALS);
let scratchTablesReady = false;

function initMaterialTables(): void {
  if (scratchTablesReady) return;
  for (let m = 0; m < NUM_MATERIALS; m++) {
    const density = MATERIALS[m as VoxelMaterial]?.density ?? 0;
    scratchMaterialDensities[m] = density;
    scratchMaterialStrengths[m] = density * (MATERIAL_STRENGTH_FACTOR[m] ?? 10.0);
  }
  scratchTablesReady = true;
}

function ensureScratchCapacity(size: number): void {
  if (size <= scratchCapacity) return;
  scratchCapacity = size;
  scratchQueue = new Int32Array(size);
  scratchVisited = new Uint8Array(size);
  scratchCluster = new Int32Array(size);
  scratchDsuParent = new Int32Array(size);
  scratchDsuRank = new Uint8Array(size);
  scratchCompMass = new Float32Array(size);
  scratchCompCount = new Int32Array(size);
  scratchCompNeckMass = new Float32Array(size);
  scratchCompNeckStrength = new Float32Array(size);
  scratchCompNeckCount = new Int32Array(size);
  scratchCompTouched = new Uint8Array(size);
}

/**
 * Pure typed-array 6-neighbor connectivity solver.
 * Seeded from all Bedrock voxels and any solid voxel at y === 0.
 * Zero Three.js or Rapier dependencies for headless Node validation.
 */
export function findConnectivity(grid: VoxelGrid): ConnectivityResult {
  initMaterialTables();

  const w = grid.width;
  const h = grid.height;
  const d = grid.depth;
  const materials = grid.materials;
  const strideZ = w;
  const strideY = w * d;
  const totalCells = strideY * h;

  ensureScratchCapacity(totalCells);

  const groundedMask = new Uint8Array(totalCells);
  const queue = scratchQueue;
  let head = 0;
  let tail = 0;
  let totalSolid = 0;

  // Seed BFS from all Bedrock voxels and all solid voxels on y === 0.
  for (let i = 0; i < totalCells; i++) {
    const mat = materials[i];
    if (mat === VoxelMaterial.Air) continue;
    totalSolid++;
    if (mat === VoxelMaterial.Bedrock || i < strideY) {
      groundedMask[i] = 1;
      queue[tail++] = i;
    }
  }

  // Grounded flood-fill (6-neighbor).
  while (head < tail) {
    const idx = queue[head++];
    const y = (idx / strideY) | 0;
    const rem = idx - y * strideY;
    const z = (rem / strideZ) | 0;
    const x = rem - z * strideZ;

    if (x > 0) {
      const ni = idx - 1;
      if (groundedMask[ni] === 0 && materials[ni] !== VoxelMaterial.Air) {
        groundedMask[ni] = 1;
        queue[tail++] = ni;
      }
    }
    if (x + 1 < w) {
      const ni = idx + 1;
      if (groundedMask[ni] === 0 && materials[ni] !== VoxelMaterial.Air) {
        groundedMask[ni] = 1;
        queue[tail++] = ni;
      }
    }
    if (z > 0) {
      const ni = idx - strideZ;
      if (groundedMask[ni] === 0 && materials[ni] !== VoxelMaterial.Air) {
        groundedMask[ni] = 1;
        queue[tail++] = ni;
      }
    }
    if (z + 1 < d) {
      const ni = idx + strideZ;
      if (groundedMask[ni] === 0 && materials[ni] !== VoxelMaterial.Air) {
        groundedMask[ni] = 1;
        queue[tail++] = ni;
      }
    }
    if (y > 0) {
      const ni = idx - strideY;
      if (groundedMask[ni] === 0 && materials[ni] !== VoxelMaterial.Air) {
        groundedMask[ni] = 1;
        queue[tail++] = ni;
      }
    }
    if (y + 1 < h) {
      const ni = idx + strideY;
      if (groundedMask[ni] === 0 && materials[ni] !== VoxelMaterial.Air) {
        groundedMask[ni] = 1;
        queue[tail++] = ni;
      }
    }
  }

  const groundedCount = tail;
  if (groundedCount === totalSolid) {
    return {
      groundedMask,
      detachedClusters: [],
      totalSolid,
      groundedCount,
    };
  }

  // Collect all disconnected solid components.
  const visited = scratchVisited;
  visited.fill(0, 0, totalCells);
  const clusterBuf = scratchCluster;
  const matCounts = new Int32Array(NUM_MATERIALS);
  const detachedClusters: DetachedClusterData[] = [];

  for (let start = 0; start < totalCells; start++) {
    const startMat = materials[start];
    if (
      startMat === VoxelMaterial.Air ||
      groundedMask[start] !== 0 ||
      visited[start] !== 0
    ) {
      continue;
    }

    visited[start] = 1;
    let cHead = 0;
    let cTail = 0;
    clusterBuf[cTail++] = start;

    let minX = w;
    let minY = h;
    let minZ = d;
    let maxX = -1;
    let maxY = -1;
    let maxZ = -1;
    let sumX = 0;
    let sumY = 0;
    let sumZ = 0;
    let mass = 0;
    let coreVoxelCount = 0;
    matCounts.fill(0);

    while (cHead < cTail) {
      const idx = clusterBuf[cHead++];
      const mat = materials[idx];
      const y = (idx / strideY) | 0;
      const rem = idx - y * strideY;
      const z = (rem / strideZ) | 0;
      const x = rem - z * strideZ;

      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (z < minZ) minZ = z;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
      if (z > maxZ) maxZ = z;

      sumX += x;
      sumY += y;
      sumZ += z;
      mass += scratchMaterialDensities[mat] ?? 1.0;
      if (mat < NUM_MATERIALS) {
        matCounts[mat]++;
      }
      if (mat === VoxelMaterial.Keystone) {
        coreVoxelCount++;
      }

      if (x > 0) {
        const ni = idx - 1;
        if (visited[ni] === 0 && groundedMask[ni] === 0 && materials[ni] !== VoxelMaterial.Air) {
          visited[ni] = 1;
          clusterBuf[cTail++] = ni;
        }
      }
      if (x + 1 < w) {
        const ni = idx + 1;
        if (visited[ni] === 0 && groundedMask[ni] === 0 && materials[ni] !== VoxelMaterial.Air) {
          visited[ni] = 1;
          clusterBuf[cTail++] = ni;
        }
      }
      if (z > 0) {
        const ni = idx - strideZ;
        if (visited[ni] === 0 && groundedMask[ni] === 0 && materials[ni] !== VoxelMaterial.Air) {
          visited[ni] = 1;
          clusterBuf[cTail++] = ni;
        }
      }
      if (z + 1 < d) {
        const ni = idx + strideZ;
        if (visited[ni] === 0 && groundedMask[ni] === 0 && materials[ni] !== VoxelMaterial.Air) {
          visited[ni] = 1;
          clusterBuf[cTail++] = ni;
        }
      }
      if (y > 0) {
        const ni = idx - strideY;
        if (visited[ni] === 0 && groundedMask[ni] === 0 && materials[ni] !== VoxelMaterial.Air) {
          visited[ni] = 1;
          clusterBuf[cTail++] = ni;
        }
      }
      if (y + 1 < h) {
        const ni = idx + strideY;
        if (visited[ni] === 0 && groundedMask[ni] === 0 && materials[ni] !== VoxelMaterial.Air) {
          visited[ni] = 1;
          clusterBuf[cTail++] = ni;
        }
      }
    }

    const indices = new Int32Array(cTail);
    const clusterMaterials = new Uint8Array(cTail);
    for (let k = 0; k < cTail; k++) {
      const vi = clusterBuf[k];
      indices[k] = vi;
      clusterMaterials[k] = materials[vi];
    }

    let dominantMaterial = VoxelMaterial.Concrete;
    let bestCount = -1;
    for (let m = 2; m < NUM_MATERIALS; m++) {
      if (matCounts[m] > bestCount) {
        bestCount = matCounts[m];
        dominantMaterial = m as VoxelMaterial;
      }
    }
    if (bestCount <= 0 && matCounts[VoxelMaterial.Bedrock] > 0) {
      dominantMaterial = VoxelMaterial.Bedrock;
    }

    detachedClusters.push({
      indices,
      materials: clusterMaterials,
      voxelCount: cTail,
      minX,
      minY,
      minZ,
      maxX,
      maxY,
      maxZ,
      centerVoxel: [sumX / cTail, sumY / cTail, sumZ / cTail],
      mass,
      coreVoxelCount,
      dominantMaterial,
    });
  }

  return {
    groundedMask,
    detachedClusters,
    totalSolid,
    groundedCount,
  };
}

function dsuFind(parent: Int32Array, x: number): number {
  let root = x;
  while (parent[root] !== root) {
    root = parent[root];
  }
  let curr = x;
  while (curr !== root) {
    const next = parent[curr];
    parent[curr] = root;
    curr = next;
  }
  return root;
}

function dsuUnion(
  parent: Int32Array,
  rank: Uint8Array,
  compMass: Float32Array,
  compCount: Int32Array,
  a: number,
  b: number
): void {
  let ra = dsuFind(parent, a);
  let rb = dsuFind(parent, b);
  if (ra === rb) return;

  if (rank[ra] < rank[rb]) {
    const tmp = ra;
    ra = rb;
    rb = tmp;
  }
  parent[rb] = ra;
  compMass[ra] += compMass[rb];
  compCount[ra] += compCount[rb];
  if (rank[ra] === rank[rb]) {
    rank[ra]++;
  }
}

interface RawFailureRecord {
  y: number;
  root: number;
  supportRatio: number;
  supportedVoxelCount: number;
  neckVoxels: number[];
  worldCenter: [number, number, number];
}

/**
 * Selects the weakest 2D connected neck slice component(s) to fracture
 * when a large multi-pier neck exceeds `MAX_NECK_VOXELS_FULL_FRACTURE`.
 */
function selectWeakestNeckVoxels(
  neckVoxels: number[],
  grid: VoxelGrid
): number[] {
  const destructible: number[] = [];
  for (let i = 0; i < neckVoxels.length; i++) {
    const idx = neckVoxels[i];
    const mat = grid.materials[idx];
    if (mat !== VoxelMaterial.Air && mat !== VoxelMaterial.Bedrock) {
      destructible.push(idx);
    }
  }
  if (destructible.length <= MAX_NECK_VOXELS_FULL_FRACTURE) {
    return destructible;
  }

  const w = grid.width;
  const d = grid.depth;
  const strideZ = w;
  const strideY = w * d;

  const neckSet = new Set<number>(destructible);
  const visited = new Set<number>();
  const components: Array<{ voxels: number[]; strength: number }> = [];

  for (let i = 0; i < destructible.length; i++) {
    const start = destructible[i];
    if (visited.has(start)) continue;
    visited.add(start);

    const compVoxels: number[] = [];
    let strength = 0;
    const stack: number[] = [start];

    while (stack.length > 0) {
      const idx = stack.pop()!;
      compVoxels.push(idx);
      strength += scratchMaterialStrengths[grid.materials[idx]] ?? 10.0;

      const y = (idx / strideY) | 0;
      const rem = idx - y * strideY;
      const z = (rem / strideZ) | 0;
      const x = rem - z * strideZ;

      if (x > 0) {
        const ni = idx - 1;
        if (neckSet.has(ni) && !visited.has(ni)) {
          visited.add(ni);
          stack.push(ni);
        }
      }
      if (x + 1 < w) {
        const ni = idx + 1;
        if (neckSet.has(ni) && !visited.has(ni)) {
          visited.add(ni);
          stack.push(ni);
        }
      }
      if (z > 0) {
        const ni = idx - strideZ;
        if (neckSet.has(ni) && !visited.has(ni)) {
          visited.add(ni);
          stack.push(ni);
        }
      }
      if (z + 1 < d) {
        const ni = idx + strideZ;
        if (neckSet.has(ni) && !visited.has(ni)) {
          visited.add(ni);
          stack.push(ni);
        }
      }
    }

    components.push({ voxels: compVoxels, strength });
  }

  components.sort((a, b) => a.strength - b.strength);

  // Pick weakest component(s) up to cap so the telegraph targets the undercut pier/neck.
  const selected: number[] = [];
  for (const comp of components) {
    if (selected.length === 0 || selected.length + comp.voxels.length <= MAX_NECK_VOXELS_FULL_FRACTURE) {
      for (let i = 0; i < comp.voxels.length; i++) {
        selected.push(comp.voxels[i]);
      }
    }
    if (selected.length >= MAX_NECK_VOXELS_FULL_FRACTURE) break;
  }

  return selected;
}

/**
 * Analyzes structural stress across all grounded layers above bedrock (y >= 2)
 * using an exact top-down Union-Find (DSU) pass.
 *
 * For each horizontal layer y, every DSU root corresponds to an exact 3D connected
 * component in the subgraph { y' >= y }. The neck cross-section supporting that
 * component at layer y is its intersection with layer y.
 *
 * `supportRatio = neckCrossSectionStrength / supportedWeightedMass`.
 */
export function analyzeStructuralStress(
  grid: VoxelGrid,
  supportRatioMin: number = SUPPORT_RATIO_MIN
): StructuralStressResult {
  initMaterialTables();

  const w = grid.width;
  const h = grid.height;
  const d = grid.depth;
  const materials = grid.materials;
  const strideZ = w;
  const strideY = w * d;
  const totalCells = strideY * h;

  ensureScratchCapacity(totalCells);

  const connectivity = findConnectivity(grid);
  const groundedMask = connectivity.groundedMask;

  // Find highest grounded layer.
  let maxY = -1;
  for (let y = h - 1; y >= 2; y--) {
    const base = y * strideY;
    const end = base + strideY;
    for (let i = base; i < end; i++) {
      if (groundedMask[i] !== 0) {
        maxY = y;
        break;
      }
    }
    if (maxY >= 0) break;
  }

  if (maxY < 2) {
    return { minSupportRatio: Infinity, failures: [] };
  }

  const parent = scratchDsuParent;
  const rank = scratchDsuRank;
  const compMass = scratchCompMass;
  const compCount = scratchCompCount;
  const compNeckMass = scratchCompNeckMass;
  const compNeckStrength = scratchCompNeckStrength;
  const compNeckCount = scratchCompNeckCount;
  const compTouched = scratchCompTouched;

  // Initialize only the active slice range.
  const startCell = 2 * strideY;
  const endCell = (maxY + 1) * strideY;
  parent.fill(-1, startCell, endCell);
  rank.fill(0, startCell, endCell);
  compMass.fill(0, startCell, endCell);
  compCount.fill(0, startCell, endCell);
  compNeckMass.fill(0, startCell, endCell);
  compNeckStrength.fill(0, startCell, endCell);
  compNeckCount.fill(0, startCell, endCell);
  compTouched.fill(0, startCell, endCell);

  let minSupportRatio = Infinity;
  const rawFailures: RawFailureRecord[] = [];
  const touchedRoots: number[] = [];
  const layerIndices: number[] = [];

  for (let y = maxY; y >= 2; y--) {
    const layerBase = y * strideY;
    layerIndices.length = 0;

    // 1. Register grounded voxels in layer y.
    for (let z = 0; z < d; z++) {
      const rowBase = layerBase + z * strideZ;
      for (let x = 0; x < w; x++) {
        const idx = rowBase + x;
        if (groundedMask[idx] === 0) continue;
        const mat = materials[idx];
        parent[idx] = idx;
        rank[idx] = 0;
        compMass[idx] = scratchMaterialDensities[mat] ?? 1.0;
        compCount[idx] = 1;
        layerIndices.push(idx);
      }
    }

    if (layerIndices.length === 0) continue;

    // 2. Union horizontally within layer y and vertically with layer y + 1.
    for (let i = 0; i < layerIndices.length; i++) {
      const idx = layerIndices[i];
      const rem = idx - layerBase;
      const z = (rem / strideZ) | 0;
      const x = rem - z * strideZ;

      if (x > 0 && parent[idx - 1] !== -1) {
        dsuUnion(parent, rank, compMass, compCount, idx, idx - 1);
      }
      if (z > 0 && parent[idx - strideZ] !== -1) {
        dsuUnion(parent, rank, compMass, compCount, idx, idx - strideZ);
      }
      if (y < maxY && parent[idx + strideY] !== -1) {
        dsuUnion(parent, rank, compMass, compCount, idx, idx + strideY);
      }
    }

    // 3. Accumulate neck cross-section strength per upper 3D component root.
    touchedRoots.length = 0;
    for (let i = 0; i < layerIndices.length; i++) {
      const idx = layerIndices[i];
      const root = dsuFind(parent, idx);
      const mat = materials[idx];

      if (compTouched[root] === 0) {
        compTouched[root] = 1;
        compNeckMass[root] = 0;
        compNeckStrength[root] = 0;
        compNeckCount[root] = 0;
        touchedRoots.push(root);
      }

      compNeckMass[root] += scratchMaterialDensities[mat] ?? 1.0;
      compNeckStrength[root] += scratchMaterialStrengths[mat] ?? 10.0;
      compNeckCount[root] += 1;
    }

    // 4. Evaluate supportRatio for each component supported at layer y.
    const failingRoots = new Set<number>();
    const rootRatios = new Map<number, { ratio: number; supportedCount: number }>();

    for (let i = 0; i < touchedRoots.length; i++) {
      const root = touchedRoots[i];
      const supportedCount = compCount[root] - compNeckCount[root];
      const supportedMass = compMass[root] - compNeckMass[root];

      if (supportedCount >= MIN_SUPPORTED_VOXELS_FOR_STRESS && supportedMass > 0) {
        const ratio = compNeckStrength[root] / supportedMass;
        if (ratio < minSupportRatio) {
          minSupportRatio = ratio;
        }
        if (ratio < supportRatioMin) {
          failingRoots.add(root);
          rootRatios.set(root, { ratio, supportedCount });
        }
      }

      compTouched[root] = 0;
    }

    if (failingRoots.size > 0) {
      const neckGroups = new Map<number, number[]>();
      for (let i = 0; i < layerIndices.length; i++) {
        const idx = layerIndices[i];
        const root = dsuFind(parent, idx);
        if (!failingRoots.has(root)) continue;
        let list = neckGroups.get(root);
        if (!list) {
          list = [];
          neckGroups.set(root, list);
        }
        list.push(idx);
      }

      for (const [root, neckVoxels] of neckGroups.entries()) {
        const info = rootRatios.get(root)!;
        const selected = selectWeakestNeckVoxels(neckVoxels, grid);
        if (selected.length === 0) continue;

        let sumX = 0;
        let sumY = 0;
        let sumZ = 0;
        for (let k = 0; k < selected.length; k++) {
          const vi = selected[k];
          const vy = (vi / strideY) | 0;
          const vrem = vi - vy * strideY;
          const vz = (vrem / strideZ) | 0;
          const vx = vrem - vz * strideZ;
          sumX += vx;
          sumY += vy;
          sumZ += vz;
        }

        const worldCenter = grid.voxelToWorld(
          sumX / selected.length,
          sumY / selected.length,
          sumZ / selected.length
        );

        rawFailures.push({
          y,
          root,
          supportRatio: info.ratio,
          supportedVoxelCount: info.supportedCount,
          neckVoxels: selected,
          worldCenter,
        });
      }
    }
  }

  if (rawFailures.length === 0) {
    return { minSupportRatio, failures: [] };
  }

  // Sort weakest first and deduplicate overlapping vertical slices of the same column/neck.
  rawFailures.sort((a, b) => a.supportRatio - b.supportRatio);

  const minSepSq = MIN_FAILURE_SEPARATION_M * MIN_FAILURE_SEPARATION_M;
  const failures: StressFailureCandidate[] = [];

  for (let i = 0; i < rawFailures.length; i++) {
    const cand = rawFailures[i];
    let overlaps = false;
    for (let j = 0; j < failures.length; j++) {
      const existing = failures[j];
      const dx = cand.worldCenter[0] - existing.worldCenter[0];
      const dy = cand.worldCenter[1] - existing.worldCenter[1];
      const dz = cand.worldCenter[2] - existing.worldCenter[2];
      if (dx * dx + dy * dy + dz * dz < minSepSq) {
        overlaps = true;
        break;
      }
    }
    if (!overlaps) {
      failures.push({
        neckVoxels: cand.neckVoxels,
        supportedVoxelCount: cand.supportedVoxelCount,
        supportRatio: cand.supportRatio,
        worldCenter: cand.worldCenter,
      });
    }
  }

  return { minSupportRatio, failures };
}
