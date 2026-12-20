import * as THREE from 'three';
import { getMaterialSpec, type VoxelMaterial } from '../core';

type Vec3Like = readonly [number, number, number] | THREE.Vector3;

interface ChipParticle {
  active: boolean;
  px: number;
  py: number;
  pz: number;
  vx: number;
  vy: number;
  vz: number;
  rx: number;
  ry: number;
  rz: number;
  avx: number;
  avy: number;
  avz: number;
  scale: number;
  age: number;
  life: number;
  color: THREE.Color;
}

interface DustParticle {
  active: boolean;
  px: number;
  py: number;
  pz: number;
  vx: number;
  vy: number;
  vz: number;
  baseScale: number;
  age: number;
  life: number;
  color: THREE.Color;
}

const CHIP_POOL_SIZE = 600;
const DUST_POOL_SIZE = 250;
const GRAVITY = -14.5;
const FLOOR_Y = 0.03;

function readVec3(v: Vec3Like): [number, number, number] {
  if (v instanceof THREE.Vector3) {
    return [v.x, v.y, v.z];
  }
  return [v[0], v[1], v[2]];
}

export class ParticleSystem {
  readonly group: THREE.Group;

  private readonly chipMesh: THREE.InstancedMesh;
  private readonly chipGeom: THREE.BoxGeometry;
  private readonly chipMat: THREE.MeshStandardMaterial;
  private readonly chips: ChipParticle[] = [];
  private chipCursor = 0;

  private readonly dustMesh: THREE.InstancedMesh;
  private readonly dustGeom: THREE.IcosahedronGeometry;
  private readonly dustMat: THREE.MeshBasicMaterial;
  private readonly dusts: DustParticle[] = [];
  private dustCursor = 0;

  private readonly dummy = new THREE.Object3D();
  private readonly tempColor = new THREE.Color();
  private readonly zeroMatrix = new THREE.Matrix4().makeScale(0, 0, 0);

  constructor() {
    this.group = new THREE.Group();
    this.group.name = 'ParticleSystem';

    // Voxel debris chips
    this.chipGeom = new THREE.BoxGeometry(0.085, 0.085, 0.085);
    this.chipMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.88,
      metalness: 0.08,
    });
    this.chipMesh = new THREE.InstancedMesh(
      this.chipGeom,
      this.chipMat,
      CHIP_POOL_SIZE
    );
    this.chipMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.chipMesh.castShadow = false;
    this.chipMesh.receiveShadow = true;
    this.chipMesh.frustumCulled = false;

    for (let i = 0; i < CHIP_POOL_SIZE; i++) {
      this.chips.push({
        active: false,
        px: 0,
        py: -100,
        pz: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        rx: 0,
        ry: 0,
        rz: 0,
        avx: 0,
        avy: 0,
        avz: 0,
        scale: 1,
        age: 0,
        life: 1,
        color: new THREE.Color(0xffffff),
      });
      this.chipMesh.setMatrixAt(i, this.zeroMatrix);
      this.chipMesh.setColorAt(i, this.tempColor.setHex(0x888888));
    }
    this.chipMesh.instanceMatrix.needsUpdate = true;
    if (this.chipMesh.instanceColor) {
      this.chipMesh.instanceColor.needsUpdate = true;
    }

    // Soft rising dust puffs
    this.dustGeom = new THREE.IcosahedronGeometry(0.22, 1);
    this.dustMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.34,
      depthWrite: false,
    });
    this.dustMesh = new THREE.InstancedMesh(
      this.dustGeom,
      this.dustMat,
      DUST_POOL_SIZE
    );
    this.dustMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.dustMesh.frustumCulled = false;

    for (let i = 0; i < DUST_POOL_SIZE; i++) {
      this.dusts.push({
        active: false,
        px: 0,
        py: -100,
        pz: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        baseScale: 1,
        age: 0,
        life: 1,
        color: new THREE.Color(0xd2c4b0),
      });
      this.dustMesh.setMatrixAt(i, this.zeroMatrix);
      this.dustMesh.setColorAt(i, this.tempColor.setHex(0xd2c4b0));
    }
    this.dustMesh.instanceMatrix.needsUpdate = true;
    if (this.dustMesh.instanceColor) {
      this.dustMesh.instanceColor.needsUpdate = true;
    }

    this.group.add(this.chipMesh);
    this.group.add(this.dustMesh);
  }

  spawnVoxelChips(
    worldPos: Vec3Like,
    material: VoxelMaterial,
    count: number,
    speedScale = 1
  ): void {
    const [wx, wy, wz] = readVec3(worldPos);
    const spec = getMaterialSpec(material);
    const baseColor = new THREE.Color(spec.colorHex);

    for (let i = 0; i < count; i++) {
      const idx = this.chipCursor;
      this.chipCursor = (this.chipCursor + 1) % CHIP_POOL_SIZE;
      const p = this.chips[idx];

      p.active = true;
      p.px = wx + (Math.random() - 0.5) * 0.14;
      p.py = wy + (Math.random() - 0.5) * 0.14;
      p.pz = wz + (Math.random() - 0.5) * 0.14;

      const theta = Math.random() * Math.PI * 2;
      const horiz = (0.7 + Math.random() * 2.4) * speedScale;
      p.vx = Math.cos(theta) * horiz;
      p.vy = (1.2 + Math.random() * 3.2) * speedScale;
      p.vz = Math.sin(theta) * horiz;

      p.rx = Math.random() * Math.PI * 2;
      p.ry = Math.random() * Math.PI * 2;
      p.rz = Math.random() * Math.PI * 2;
      p.avx = (Math.random() - 0.5) * 14;
      p.avy = (Math.random() - 0.5) * 14;
      p.avz = (Math.random() - 0.5) * 14;

      p.scale = 0.55 + Math.random() * 0.95;
      p.age = 0;
      p.life = 0.65 + Math.random() * 0.9;

      const shade = 0.8 + Math.random() * 0.35;
      p.color.copy(baseColor).multiplyScalar(shade);
      this.chipMesh.setColorAt(idx, p.color);
    }

    if (this.chipMesh.instanceColor) {
      this.chipMesh.instanceColor.needsUpdate = true;
    }
  }

  spawnDustPuff(
    worldPos: Vec3Like,
    colorHex: number,
    count: number,
    scale = 1
  ): void {
    const [wx, wy, wz] = readVec3(worldPos);
    const baseColor = new THREE.Color(colorHex);

    for (let i = 0; i < count; i++) {
      const idx = this.dustCursor;
      this.dustCursor = (this.dustCursor + 1) % DUST_POOL_SIZE;
      const p = this.dusts[idx];

      p.active = true;
      p.px = wx + (Math.random() - 0.5) * 0.25 * scale;
      p.py = wy + (Math.random() - 0.5) * 0.2 * scale;
      p.pz = wz + (Math.random() - 0.5) * 0.25 * scale;

      const theta = Math.random() * Math.PI * 2;
      const horiz = (0.25 + Math.random() * 0.85) * scale;
      p.vx = Math.cos(theta) * horiz;
      p.vy = (0.55 + Math.random() * 1.15) * scale;
      p.vz = Math.sin(theta) * horiz;

      p.baseScale = (0.65 + Math.random() * 0.7) * scale;
      p.age = 0;
      p.life = 0.7 + Math.random() * 0.95;

      const shade = 0.88 + Math.random() * 0.22;
      p.color.copy(baseColor).multiplyScalar(shade);
      this.dustMesh.setColorAt(idx, p.color);
    }

    if (this.dustMesh.instanceColor) {
      this.dustMesh.instanceColor.needsUpdate = true;
    }
  }

  spawnCollapseDust(worldPos: Vec3Like, count: number): void {
    this.spawnDustPuff(worldPos, 0xcabca6, count, 1.85);
  }

  update(dt: number): void {
    const safeDt = Math.max(0, Math.min(dt, 0.05));
    if (safeDt === 0) return;

    let chipsDirty = false;
    for (let i = 0; i < CHIP_POOL_SIZE; i++) {
      const p = this.chips[i];
      if (!p.active) continue;

      chipsDirty = true;
      p.age += safeDt;
      if (p.age >= p.life) {
        p.active = false;
        this.chipMesh.setMatrixAt(i, this.zeroMatrix);
        continue;
      }

      p.vy += GRAVITY * safeDt;
      p.px += p.vx * safeDt;
      p.py += p.vy * safeDt;
      p.pz += p.vz * safeDt;

      if (p.py < FLOOR_Y) {
        p.py = FLOOR_Y;
        if (Math.abs(p.vy) > 0.6) {
          p.vy = -p.vy * 0.36;
          p.vx *= 0.68;
          p.vz *= 0.68;
          p.avx *= 0.7;
          p.avy *= 0.7;
          p.avz *= 0.7;
        } else {
          p.vy = 0;
          p.vx *= 0.82;
          p.vz *= 0.82;
          p.avx *= 0.82;
          p.avy *= 0.82;
          p.avz *= 0.82;
        }
      }

      p.rx += p.avx * safeDt;
      p.ry += p.avy * safeDt;
      p.rz += p.avz * safeDt;

      const t = p.age / p.life;
      const fadeScale = t < 0.7 ? 1 : Math.max(0, 1 - (t - 0.7) / 0.3);
      const s = p.scale * fadeScale;

      this.dummy.position.set(p.px, p.py, p.pz);
      this.dummy.rotation.set(p.rx, p.ry, p.rz);
      this.dummy.scale.set(s, s, s);
      this.dummy.updateMatrix();
      this.chipMesh.setMatrixAt(i, this.dummy.matrix);
    }

    if (chipsDirty) {
      this.chipMesh.instanceMatrix.needsUpdate = true;
    }

    let dustDirty = false;
    let dustColorDirty = false;
    for (let i = 0; i < DUST_POOL_SIZE; i++) {
      const p = this.dusts[i];
      if (!p.active) continue;

      dustDirty = true;
      p.age += safeDt;
      if (p.age >= p.life) {
        p.active = false;
        this.dustMesh.setMatrixAt(i, this.zeroMatrix);
        continue;
      }

      // Soft drag so dust drifts gently upward and expands
      const drag = Math.exp(-2.2 * safeDt);
      p.vx *= drag;
      p.vz *= drag;
      p.vy *= Math.exp(-0.9 * safeDt);

      p.px += p.vx * safeDt;
      p.py += p.vy * safeDt;
      p.pz += p.vz * safeDt;

      const t = p.age / p.life;
      const fade = Math.max(0, 1 - t);
      const s = p.baseScale * (0.65 + t * 1.65) * (0.35 + fade * 0.65);

      this.dummy.position.set(p.px, p.py, p.pz);
      this.dummy.rotation.set(t * 0.8, t * 1.1, 0);
      this.dummy.scale.set(s, s, s);
      this.dummy.updateMatrix();
      this.dustMesh.setMatrixAt(i, this.dummy.matrix);

      // Subtle darkening/fade tint near end of life
      this.tempColor.copy(p.color).multiplyScalar(0.35 + 0.65 * fade);
      this.dustMesh.setColorAt(i, this.tempColor);
      dustColorDirty = true;
    }

    if (dustDirty) {
      this.dustMesh.instanceMatrix.needsUpdate = true;
    }
    if (dustColorDirty && this.dustMesh.instanceColor) {
      this.dustMesh.instanceColor.needsUpdate = true;
    }
  }

  clear(): void {
    for (let i = 0; i < CHIP_POOL_SIZE; i++) {
      this.chips[i].active = false;
      this.chipMesh.setMatrixAt(i, this.zeroMatrix);
    }
    for (let i = 0; i < DUST_POOL_SIZE; i++) {
      this.dusts[i].active = false;
      this.dustMesh.setMatrixAt(i, this.zeroMatrix);
    }
    this.chipCursor = 0;
    this.dustCursor = 0;
    this.chipMesh.instanceMatrix.needsUpdate = true;
    this.dustMesh.instanceMatrix.needsUpdate = true;
  }

  dispose(): void {
    this.chipGeom.dispose();
    this.chipMat.dispose();
    this.dustGeom.dispose();
    this.dustMat.dispose();
  }
}
