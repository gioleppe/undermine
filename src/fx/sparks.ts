import * as THREE from 'three';

type Vec3Like = readonly [number, number, number] | THREE.Vector3;

interface SparkParticle {
  active: boolean;
  px: number;
  py: number;
  pz: number;
  vx: number;
  vy: number;
  vz: number;
  age: number;
  life: number;
  length: number;
  color: THREE.Color;
}

const SPARK_POOL_SIZE = 200;
const SPARK_GRAVITY = -12.0;

function readVec3(v: Vec3Like): [number, number, number] {
  if (v instanceof THREE.Vector3) {
    return [v.x, v.y, v.z];
  }
  return [v[0], v[1], v[2]];
}

export class SparkSystem {
  readonly group: THREE.Group;

  private readonly mesh: THREE.InstancedMesh;
  private readonly geometry: THREE.BoxGeometry;
  private readonly material: THREE.MeshBasicMaterial;
  private readonly sparks: SparkParticle[] = [];
  private cursor = 0;

  private readonly dummy = new THREE.Object3D();
  private readonly forward = new THREE.Vector3(0, 0, 1);
  private readonly velDir = new THREE.Vector3();
  private readonly quat = new THREE.Quaternion();
  private readonly tempColor = new THREE.Color();
  private readonly zeroMatrix = new THREE.Matrix4().makeScale(0, 0, 0);

  constructor() {
    this.group = new THREE.Group();
    this.group.name = 'SparkSystem';

    // Elongated metallic streak aligned along +Z
    this.geometry = new THREE.BoxGeometry(0.014, 0.014, 0.16);
    this.material = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });

    this.mesh = new THREE.InstancedMesh(
      this.geometry,
      this.material,
      SPARK_POOL_SIZE
    );
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;

    for (let i = 0; i < SPARK_POOL_SIZE; i++) {
      this.sparks.push({
        active: false,
        px: 0,
        py: -100,
        pz: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        age: 0,
        life: 0.25,
        length: 1,
        color: new THREE.Color(0xffc966),
      });
      this.mesh.setMatrixAt(i, this.zeroMatrix);
      this.mesh.setColorAt(i, this.tempColor.setHex(0xffc966));
    }

    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) {
      this.mesh.instanceColor.needsUpdate = true;
    }

    this.group.add(this.mesh);
  }

  spawnSparks(
    worldPos: Vec3Like,
    normal: Vec3Like,
    count: number,
    colorHex = 0xffc45c
  ): void {
    const [wx, wy, wz] = readVec3(worldPos);
    const [nx0, ny0, nz0] = readVec3(normal);
    const nLen = Math.hypot(nx0, ny0, nz0);
    const nx = nLen > 1e-5 ? nx0 / nLen : 0;
    const ny = nLen > 1e-5 ? ny0 / nLen : 1;
    const nz = nLen > 1e-5 ? nz0 / nLen : 0;

    const baseColor = new THREE.Color(colorHex);

    for (let i = 0; i < count; i++) {
      const idx = this.cursor;
      this.cursor = (this.cursor + 1) % SPARK_POOL_SIZE;
      const s = this.sparks[idx];

      s.active = true;
      s.px = wx + nx * 0.02 + (Math.random() - 0.5) * 0.04;
      s.py = wy + ny * 0.02 + (Math.random() - 0.5) * 0.04;
      s.pz = wz + nz * 0.02 + (Math.random() - 0.5) * 0.04;

      const speed = 3.2 + Math.random() * 5.8;
      const rx = (Math.random() - 0.5) * 1.6;
      const ry = (Math.random() - 0.5) * 1.6 + 0.35;
      const rz = (Math.random() - 0.5) * 1.6;

      let vx = nx * 1.15 + rx;
      let vy = ny * 1.15 + ry;
      let vz = nz * 1.15 + rz;
      const vLen = Math.hypot(vx, vy, vz) || 1;
      vx = (vx / vLen) * speed;
      vy = (vy / vLen) * speed;
      vz = (vz / vLen) * speed;

      s.vx = vx;
      s.vy = vy;
      s.vz = vz;
      s.age = 0;
      s.life = 0.14 + Math.random() * 0.22;
      s.length = 0.65 + Math.random() * 1.25;

      const bright = 0.85 + Math.random() * 0.5;
      s.color.copy(baseColor).multiplyScalar(bright);
      this.mesh.setColorAt(idx, s.color);
    }

    if (this.mesh.instanceColor) {
      this.mesh.instanceColor.needsUpdate = true;
    }
  }

  update(dt: number): void {
    const safeDt = Math.max(0, Math.min(dt, 0.05));
    if (safeDt === 0) return;

    let matrixDirty = false;
    let colorDirty = false;

    for (let i = 0; i < SPARK_POOL_SIZE; i++) {
      const s = this.sparks[i];
      if (!s.active) continue;

      matrixDirty = true;
      s.age += safeDt;
      if (s.age >= s.life) {
        s.active = false;
        this.mesh.setMatrixAt(i, this.zeroMatrix);
        continue;
      }

      s.vy += SPARK_GRAVITY * safeDt;
      s.vx *= Math.exp(-1.5 * safeDt);
      s.vz *= Math.exp(-1.5 * safeDt);

      s.px += s.vx * safeDt;
      s.py += s.vy * safeDt;
      s.pz += s.vz * safeDt;

      if (s.py < 0.02) {
        s.py = 0.02;
        s.vy = -s.vy * 0.45;
        s.vx *= 0.7;
        s.vz *= 0.7;
      }

      const speed = Math.hypot(s.vx, s.vy, s.vz);
      const t = s.age / s.life;
      const fade = Math.max(0, 1 - t);
      const stretch = s.length * (0.4 + Math.min(2.0, speed * 0.18)) * fade;
      const thickness = Math.max(0.25, fade);

      this.dummy.position.set(s.px, s.py, s.pz);
      if (speed > 1e-4) {
        this.velDir.set(s.vx / speed, s.vy / speed, s.vz / speed);
        this.quat.setFromUnitVectors(this.forward, this.velDir);
        this.dummy.quaternion.copy(this.quat);
      }
      this.dummy.scale.set(thickness, thickness, Math.max(0.15, stretch));
      this.dummy.updateMatrix();
      this.mesh.setMatrixAt(i, this.dummy.matrix);

      this.tempColor.copy(s.color).multiplyScalar(fade * fade);
      this.mesh.setColorAt(i, this.tempColor);
      colorDirty = true;
    }

    if (matrixDirty) {
      this.mesh.instanceMatrix.needsUpdate = true;
    }
    if (colorDirty && this.mesh.instanceColor) {
      this.mesh.instanceColor.needsUpdate = true;
    }
  }

  clear(): void {
    for (let i = 0; i < SPARK_POOL_SIZE; i++) {
      this.sparks[i].active = false;
      this.mesh.setMatrixAt(i, this.zeroMatrix);
    }
    this.cursor = 0;
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
  }
}
