import * as THREE from 'three';

const MAX_POINTS = 24000;

/**
 * Load Scanner x-ray: draws a set of voxel centres as points on top of everything
 * (depthTest off) so material hidden inside the structure — e.g. Armored Steel spines in
 * columns — can be located. Fades out over the scan duration.
 */
export class XRayOverlay {
  readonly group: THREE.Group;

  private readonly geometry: THREE.BufferGeometry;
  private readonly positions: Float32Array;
  private readonly material: THREE.PointsMaterial;
  private readonly points: THREE.Points;
  private remaining = 0;
  private duration = 1;

  constructor(color = 0x7dd3fc) {
    this.group = new THREE.Group();
    this.positions = new Float32Array(MAX_POINTS * 3);
    this.geometry = new THREE.BufferGeometry();
    this.geometry.setAttribute('position', new THREE.BufferAttribute(this.positions, 3));
    this.geometry.setDrawRange(0, 0);
    this.material = new THREE.PointsMaterial({
      color,
      size: 0.11,
      sizeAttenuation: true,
      transparent: true,
      opacity: 0,
      depthTest: false,
      depthWrite: false,
    });
    this.points = new THREE.Points(this.geometry, this.material);
    this.points.frustumCulled = false;
    this.points.renderOrder = 10;
    this.points.visible = false;
    this.group.add(this.points);
  }

  /** `coords` is a flat [x,y,z, x,y,z, …] list of world positions. Points beyond the cap are subsampled. */
  show(coords: number[], durationSec: number): void {
    const total = Math.floor(coords.length / 3);
    if (total === 0) {
      this.clear();
      return;
    }
    const stride = Math.max(1, Math.ceil(total / MAX_POINTS));
    let n = 0;
    for (let i = 0; i < total && n < MAX_POINTS; i += stride) {
      this.positions[n * 3] = coords[i * 3];
      this.positions[n * 3 + 1] = coords[i * 3 + 1];
      this.positions[n * 3 + 2] = coords[i * 3 + 2];
      n++;
    }
    const attr = this.geometry.getAttribute('position') as THREE.BufferAttribute;
    attr.needsUpdate = true;
    this.geometry.setDrawRange(0, n);
    this.duration = Math.max(0.1, durationSec);
    this.remaining = this.duration;
    this.material.opacity = 0.75;
    this.points.visible = true;
  }

  update(dt: number): void {
    if (this.remaining <= 0) return;
    this.remaining = Math.max(0, this.remaining - dt);
    const t = this.remaining / this.duration;
    // Hold, then fade over the last 40%.
    this.material.opacity = 0.75 * Math.min(1, t / 0.4);
    if (this.remaining === 0) this.clear();
  }

  clear(): void {
    this.remaining = 0;
    this.points.visible = false;
    this.geometry.setDrawRange(0, 0);
  }

  dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
  }
}
