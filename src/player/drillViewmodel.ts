import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { VoxelMaterial, type DrillModelManifest } from '../core';

export interface DrillViewmodelState {
  drilling: boolean;
  hitting: boolean;
  hitMaterial: VoxelMaterial;
  burstFlash: number;
  moveSpeed: number;
  lookDeltaX: number;
  lookDeltaY: number;
}

const DEFAULT_MANIFEST: DrillModelManifest = {
  body: 'drill_body.glb',
  chuck: 'drill_chuck.glb',
  bit: 'drill_bit.glb',
  chuckOffset: [0, 0, -0.185],
  bitOffset: [0, 0, -0.258],
  tipOffset: [0, 0, -0.523],
};

export class DrillViewmodel {
  readonly root: THREE.Group;
  private readonly swayGroup: THREE.Group;
  private readonly drillGroup: THREE.Group;
  private readonly tipAnchor: THREE.Object3D;

  private bodyMesh: THREE.Object3D | null = null;
  private chuckMesh: THREE.Object3D | null = null;
  private bitMesh: THREE.Object3D | null = null;
  private readonly worklight: THREE.SpotLight;
  private readonly worklightTarget: THREE.Object3D;

  private manifest: DrillModelManifest = DEFAULT_MANIFEST;
  private loaded = false;

  private spinSpeed = 1.6;
  private hammerPhase = 0;
  private bobPhase = 0;
  private swayX = 0;
  private swayY = 0;
  private recoilZ = 0;
  private recoilPitch = 0;
  private burstGlow = 0;

  private state: DrillViewmodelState = {
    drilling: false,
    hitting: false,
    hitMaterial: VoxelMaterial.Air,
    burstFlash: 0,
    moveSpeed: 0,
    lookDeltaX: 0,
    lookDeltaY: 0,
  };

  private readonly basePos = new THREE.Vector3(0.24, -0.22, -0.44);
  private readonly baseRot = new THREE.Euler(0.03, -0.08, 0.0, 'YXZ');

  constructor(camera: THREE.PerspectiveCamera) {
    this.root = new THREE.Group();
    this.root.name = 'DrillViewmodelRoot';
    this.root.position.copy(this.basePos);
    this.root.rotation.copy(this.baseRot);
    this.root.scale.setScalar(0.88);

    this.swayGroup = new THREE.Group();
    this.drillGroup = new THREE.Group();
    this.tipAnchor = new THREE.Object3D();
    this.tipAnchor.position.set(...DEFAULT_MANIFEST.tipOffset);

    // Warm LED worklight mounted near the drill bezel illuminating bore holes
    this.worklight = new THREE.SpotLight(0xffe1b0, 3.2, 8.5, Math.PI * 0.28, 0.65, 1.6);
    this.worklight.position.set(0.0, 0.06, -0.22);
    this.worklightTarget = new THREE.Object3D();
    this.worklightTarget.position.set(0.0, 0.02, -2.8);
    this.worklight.target = this.worklightTarget;
    this.worklight.castShadow = false;

    this.drillGroup.add(this.tipAnchor);
    this.drillGroup.add(this.worklight);
    this.drillGroup.add(this.worklightTarget);

    this.swayGroup.add(this.drillGroup);
    this.root.add(this.swayGroup);
    camera.add(this.root);
  }

  get isLoaded(): boolean {
    return this.loaded;
  }

  async load(basePath = './models'): Promise<void> {
    const cleanBase = basePath.replace(/\/+$/, '');
    const res = await fetch(`${cleanBase}/manifest.json`);
    if (!res.ok) {
      throw new Error(`Failed to load drill manifest: ${res.status}`);
    }
    const manifest = (await res.json()) as DrillModelManifest;
    this.manifest = manifest;

    const loader = new GLTFLoader();
    const [bodyGltf, chuckGltf, bitGltf] = await Promise.all([
      loader.loadAsync(`${cleanBase}/${manifest.body}`),
      loader.loadAsync(`${cleanBase}/${manifest.chuck}`),
      loader.loadAsync(`${cleanBase}/${manifest.bit}`),
    ]);

    this.clearMeshes();

    this.bodyMesh = bodyGltf.scene;
    this.chuckMesh = chuckGltf.scene;
    this.bitMesh = bitGltf.scene;

    this.configureViewmodelObject(this.bodyMesh);
    this.configureViewmodelObject(this.chuckMesh);
    this.configureViewmodelObject(this.bitMesh);

    this.chuckMesh.position.set(...manifest.chuckOffset);
    this.bitMesh.position.set(...manifest.bitOffset);
    this.tipAnchor.position.set(...manifest.tipOffset);

    this.drillGroup.add(this.bodyMesh);
    this.drillGroup.add(this.chuckMesh);
    this.drillGroup.add(this.bitMesh);

    this.loaded = true;
  }

  private configureViewmodelObject(obj: THREE.Object3D): void {
    obj.traverse((child) => {
      if (child instanceof THREE.Mesh) {
        child.castShadow = false;
        child.receiveShadow = false;
        child.frustumCulled = false;
        child.renderOrder = 10;
      }
    });
  }

  setState(state: DrillViewmodelState): void {
    this.state = state;
    if (state.burstFlash > 0) {
      this.burstGlow = Math.max(this.burstGlow, state.burstFlash);
      this.recoilZ = Math.max(this.recoilZ, 0.085);
      this.recoilPitch = Math.max(this.recoilPitch, 0.14);
    }
  }

  getTipWorldPosition(out = new THREE.Vector3()): THREE.Vector3 {
    this.root.updateMatrixWorld(true);
    return this.tipAnchor.getWorldPosition(out);
  }

  update(dt: number): void {
    const safeDt = Math.max(0, Math.min(dt, 0.05));
    if (safeDt === 0) return;

    const { drilling, hitting, hitMaterial, moveSpeed, lookDeltaX, lookDeltaY } =
      this.state;

    // Spin speed: gentle idle, fast under load, surge on burst
    const matResistance =
      hitMaterial === VoxelMaterial.Rebar
        ? 0.72
        : hitMaterial === VoxelMaterial.Stone
          ? 0.85
          : 1.0;
    const targetSpin = drilling
      ? (hitting ? 28 : 22) * matResistance + this.burstGlow * 20
      : 1.4 + this.burstGlow * 14;
    this.spinSpeed += (targetSpin - this.spinSpeed) * (1 - Math.exp(-10 * safeDt));

    const spinDelta = this.spinSpeed * safeDt;
    if (this.chuckMesh) {
      this.chuckMesh.rotation.z -= spinDelta;
    }
    if (this.bitMesh) {
      this.bitMesh.rotation.z -= spinDelta * 1.15;
    }

    // Axial hammer reciprocation when hitting rock
    let hammerZ = 0;
    if (drilling && hitting) {
      this.hammerPhase += safeDt * 58;
      hammerZ = Math.sin(this.hammerPhase) * 0.014;
      this.recoilZ = Math.max(this.recoilZ, 0.012 + Math.abs(Math.sin(this.hammerPhase)) * 0.012);
    } else if (drilling) {
      this.hammerPhase += safeDt * 24;
      hammerZ = Math.sin(this.hammerPhase) * 0.004;
    }

    if (this.bitMesh) {
      this.bitMesh.position.z = this.manifest.bitOffset[2] + hammerZ;
    }
    this.tipAnchor.position.z = this.manifest.tipOffset[2] + hammerZ;

    // Weapon bob from movement
    const speedNorm = THREE.MathUtils.clamp(moveSpeed, 0, 1);
    this.bobPhase += safeDt * (1.8 + speedNorm * 8.5);
    const bobAmp = 0.004 + speedNorm * 0.018;
    const bobX = Math.sin(this.bobPhase) * bobAmp;
    const bobY = Math.abs(Math.cos(this.bobPhase)) * bobAmp * 0.8;

    // Look sway
    const targetSwayX = THREE.MathUtils.clamp(-lookDeltaX * 0.0012, -0.045, 0.045);
    const targetSwayY = THREE.MathUtils.clamp(lookDeltaY * 0.0012, -0.04, 0.04);
    const swayBlend = 1 - Math.exp(-12 * safeDt);
    this.swayX += (targetSwayX - this.swayX) * swayBlend;
    this.swayY += (targetSwayY - this.swayY) * swayBlend;

    // Recoil recovery
    this.recoilZ *= Math.exp(-11 * safeDt);
    this.recoilPitch *= Math.exp(-12 * safeDt);
    this.burstGlow = Math.max(0, this.burstGlow - safeDt * 3.8);

    // Subtle vibration while drilling
    const vibX = drilling && hitting ? (Math.random() - 0.5) * 0.005 : 0;
    const vibY = drilling && hitting ? (Math.random() - 0.5) * 0.005 : 0;

    this.swayGroup.position.set(
      this.swayX + bobX + vibX,
      this.swayY - bobY + vibY,
      this.recoilZ
    );
    this.swayGroup.rotation.set(
      this.recoilPitch + this.swayY * 0.5,
      this.swayX * 0.65,
      -this.swayX * 0.4
    );

    // Worklight flares gently on burst
    this.worklight.intensity = 3.2 + this.burstGlow * 6.5;
  }

  private clearMeshes(): void {
    const meshes = [this.bodyMesh, this.chuckMesh, this.bitMesh];
    for (const obj of meshes) {
      if (!obj) continue;
      this.drillGroup.remove(obj);
      obj.traverse((child) => {
        if (child instanceof THREE.Mesh) {
          child.geometry.dispose();
          if (Array.isArray(child.material)) {
            for (const m of child.material) m.dispose();
          } else {
            child.material.dispose();
          }
        }
      });
    }
    this.bodyMesh = null;
    this.chuckMesh = null;
    this.bitMesh = null;
  }

  dispose(): void {
    this.clearMeshes();
    this.root.parent?.remove(this.root);
  }
}
