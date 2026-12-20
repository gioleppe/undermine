import * as THREE from 'three';
import { VOXEL_SIZE, VoxelMaterial } from '../core';
import type { VoxelGrid } from '../voxel';
import type { CameraShake, CameraShakeOutput } from '../fx/cameraShake';

export interface FpsControllerOptions {
  eyeHeight?: number;
  radius?: number;
  playerHeight?: number;
  walkSpeed?: number;
  sprintSpeed?: number;
  jumpVelocity?: number;
  gravity?: number;
  perimeterBound?: number;
  stepUpHeight?: number;
  mouseSensitivity?: number;
  shake?: CameraShake | null;
}

const DEFAULT_EYE_HEIGHT = 1.65;
const DEFAULT_RADIUS = 0.35;
const DEFAULT_PLAYER_HEIGHT = 1.8;
const DEFAULT_WALK_SPEED = 5.0;
const DEFAULT_SPRINT_SPEED = 8.0;
const DEFAULT_JUMP_VELOCITY = 5.6;
const DEFAULT_GRAVITY = -15.5;
const DEFAULT_PERIMETER_BOUND = 35.0;
const DEFAULT_STEP_UP_HEIGHT = 0.35;
const DEFAULT_MOUSE_SENSITIVITY = 0.0022;
const PITCH_LIMIT = 1.48;

export class FpsController {
  readonly camera: THREE.PerspectiveCamera;
  private domElement: HTMLElement | null;
  private shake: CameraShake | null;

  readonly eyeHeight: number;
  readonly radius: number;
  readonly playerHeight: number;
  readonly walkSpeed: number;
  readonly sprintSpeed: number;
  readonly jumpVelocity: number;
  readonly gravity: number;
  readonly perimeterBound: number;
  readonly stepUpHeight: number;
  mouseSensitivity: number;

  private readonly position = new THREE.Vector3(0, 0, 12);
  private readonly velocity = new THREE.Vector3();
  private readonly forward = new THREE.Vector3();
  private readonly right = new THREE.Vector3();
  private readonly wishDir = new THREE.Vector3();
  private readonly euler = new THREE.Euler(0, 0, 0, 'YXZ');

  private yaw = 0;
  private pitch = 0;
  private pendingLookX = 0;
  private pendingLookY = 0;
  private lastLookDeltaX = 0;
  private lastLookDeltaY = 0;

  private readonly keys = new Set<string>();
  private jumpQueued = false;
  private virtualMoveX = 0;
  private virtualMoveZ = 0;
  private virtualSprint = false;
  private touchActive = false;

  private _isLocked = false;
  private _isMoving = false;
  private _isSprinting = false;
  private _isGrounded = true;
  private _moveSpeedRatio = 0;

  private readonly handleMouseMoveBound: (e: MouseEvent) => void;
  private readonly handleKeyDownBound: (e: KeyboardEvent) => void;
  private readonly handleKeyUpBound: (e: KeyboardEvent) => void;
  private readonly handlePointerLockChangeBound: () => void;
  private readonly handleBlurBound: () => void;

  constructor(
    camera: THREE.PerspectiveCamera,
    domElement?: HTMLElement | null,
    options?: FpsControllerOptions
  ) {
    this.camera = camera;
    this.domElement = domElement ?? null;
    this.shake = options?.shake ?? null;

    this.eyeHeight = options?.eyeHeight ?? DEFAULT_EYE_HEIGHT;
    this.radius = options?.radius ?? DEFAULT_RADIUS;
    this.playerHeight = options?.playerHeight ?? DEFAULT_PLAYER_HEIGHT;
    this.walkSpeed = options?.walkSpeed ?? DEFAULT_WALK_SPEED;
    this.sprintSpeed = options?.sprintSpeed ?? DEFAULT_SPRINT_SPEED;
    this.jumpVelocity = options?.jumpVelocity ?? DEFAULT_JUMP_VELOCITY;
    this.gravity = options?.gravity ?? DEFAULT_GRAVITY;
    this.perimeterBound = options?.perimeterBound ?? DEFAULT_PERIMETER_BOUND;
    this.stepUpHeight = options?.stepUpHeight ?? DEFAULT_STEP_UP_HEIGHT;
    this.mouseSensitivity = options?.mouseSensitivity ?? DEFAULT_MOUSE_SENSITIVITY;

    this.handleMouseMoveBound = this.onMouseMove.bind(this);
    this.handleKeyDownBound = this.onKeyDown.bind(this);
    this.handleKeyUpBound = this.onKeyUp.bind(this);
    this.handlePointerLockChangeBound = this.onPointerLockChange.bind(this);
    this.handleBlurBound = this.onBlur.bind(this);

    window.addEventListener('mousemove', this.handleMouseMoveBound);
    window.addEventListener('keydown', this.handleKeyDownBound);
    window.addEventListener('keyup', this.handleKeyUpBound);
    document.addEventListener('pointerlockchange', this.handlePointerLockChangeBound);
    window.addEventListener('blur', this.handleBlurBound);

    this.applyCameraTransform(0, 0, 0);
  }

  get isLocked(): boolean {
    return this._isLocked;
  }

  get isMoving(): boolean {
    return this._isMoving;
  }

  get isSprinting(): boolean {
    return this._isSprinting;
  }

  get isGrounded(): boolean {
    return this._isGrounded;
  }

  get moveSpeedRatio(): number {
    return this._moveSpeedRatio;
  }

  get lookDeltaX(): number {
    return this.lastLookDeltaX;
  }

  get lookDeltaY(): number {
    return this.lastLookDeltaY;
  }

  setCameraShake(shake: CameraShake | null): void {
    this.shake = shake;
  }

  setTouchActive(active: boolean): void {
    this.touchActive = active;
  }

  setVirtualMove(moveX: number, moveZ: number, sprint: boolean): void {
    this.virtualMoveX = THREE.MathUtils.clamp(moveX, -1, 1);
    this.virtualMoveZ = THREE.MathUtils.clamp(moveZ, -1, 1);
    this.virtualSprint = sprint;
  }

  queueJump(): void {
    this.jumpQueued = true;
  }

  addTouchLookDelta(dx: number, dy: number): void {
    this.pendingLookX += dx;
    this.pendingLookY += dy;
  }

  requestPointerLock(el?: HTMLElement): void {
    const target = el ?? this.domElement;
    if (!target) return;
    this.domElement = target;
    try {
      const result = target.requestPointerLock?.() as unknown as Promise<void> | undefined;
      if (result && typeof result.catch === 'function') {
        result.catch(() => {
          // Ignore browser pointer-lock rejections when triggered without gesture
        });
      }
    } catch {
      // Ignore pointer lock errors in restricted contexts
    }
  }

  exitPointerLock(): void {
    if (document.pointerLockElement) {
      document.exitPointerLock?.();
    }
  }

  setPosition(
    pos: [number, number, number],
    lookAtTarget?: [number, number, number]
  ): void {
    this.position.set(pos[0], Math.max(0, pos[1]), pos[2]);
    this.velocity.set(0, 0, 0);
    this._isGrounded = this.position.y <= 0.01;
    this._isMoving = false;
    this._isSprinting = false;
    this._moveSpeedRatio = 0;
    this.pendingLookX = 0;
    this.pendingLookY = 0;
    this.lastLookDeltaX = 0;
    this.lastLookDeltaY = 0;

    if (lookAtTarget) {
      const eyeY = this.position.y + this.eyeHeight;
      const dx = lookAtTarget[0] - this.position.x;
      const dy = lookAtTarget[1] - eyeY;
      const dz = lookAtTarget[2] - this.position.z;
      const horiz = Math.hypot(dx, dz);
      this.yaw = Math.atan2(-dx, -dz);
      this.pitch = THREE.MathUtils.clamp(
        Math.atan2(dy, Math.max(1e-5, horiz)),
        -PITCH_LIMIT,
        PITCH_LIMIT
      );
    }

    this.applyCameraTransform(0, 0, 0);
  }

  applyKnockback(impulse: [number, number, number]): void {
    this.velocity.x += impulse[0];
    this.velocity.y += impulse[1];
    this.velocity.z += impulse[2];
    if (impulse[1] > 0.5) {
      this._isGrounded = false;
    }
  }

  getPosition(out = new THREE.Vector3()): THREE.Vector3 {
    return out.copy(this.position);
  }

  getEyePosition(out = new THREE.Vector3()): THREE.Vector3 {
    return out.set(
      this.position.x,
      this.position.y + this.eyeHeight,
      this.position.z
    );
  }

  getLookDirection(out = new THREE.Vector3()): THREE.Vector3 {
    this.euler.set(this.pitch, this.yaw, 0, 'YXZ');
    return out.set(0, 0, -1).applyEuler(this.euler).normalize();
  }

  update(
    dt: number,
    grid: VoxelGrid | null,
    enabled: boolean,
    externalShake?: Partial<CameraShakeOutput>
  ): void {
    const safeDt = Math.max(0, Math.min(dt, 0.05));

    // Consume look delta accumulated since last frame
    if (enabled && (this._isLocked || this.touchActive)) {
      this.lastLookDeltaX = this.pendingLookX;
      this.lastLookDeltaY = this.pendingLookY;
      this.yaw -= this.pendingLookX * this.mouseSensitivity;
      this.pitch = THREE.MathUtils.clamp(
        this.pitch - this.pendingLookY * this.mouseSensitivity,
        -PITCH_LIMIT,
        PITCH_LIMIT
      );
    } else {
      this.lastLookDeltaX = 0;
      this.lastLookDeltaY = 0;
    }
    this.pendingLookX = 0;
    this.pendingLookY = 0;

    if (enabled && safeDt > 0) {
      const kbF = (this.keys.has('KeyW') ? 1 : 0) - (this.keys.has('KeyS') ? 1 : 0);
      const kbR = (this.keys.has('KeyD') ? 1 : 0) - (this.keys.has('KeyA') ? 1 : 0);
      const moveF = THREE.MathUtils.clamp(kbF + this.virtualMoveZ, -1, 1);
      const moveR = THREE.MathUtils.clamp(kbR + this.virtualMoveX, -1, 1);
      const wantsSprint =
        this.keys.has('ShiftLeft') || this.keys.has('ShiftRight') || this.virtualSprint;

      this.forward.set(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
      this.right.set(Math.cos(this.yaw), 0, -Math.sin(this.yaw));

      this.wishDir
        .set(0, 0, 0)
        .addScaledVector(this.forward, moveF)
        .addScaledVector(this.right, moveR);

      const wishLen = this.wishDir.length();
      const hasInput = wishLen > 1e-4;
      if (wishLen > 1) {
        this.wishDir.multiplyScalar(1 / wishLen);
      }

      const targetSpeed = hasInput
        ? (wantsSprint ? this.sprintSpeed : this.walkSpeed) * Math.min(1, wishLen)
        : 0;

      const accel = this._isGrounded ? (hasInput ? 18 : 14) : 5.5;
      const blend = 1 - Math.exp(-accel * safeDt);
      const targetVx = this.wishDir.x * targetSpeed;
      const targetVz = this.wishDir.z * targetSpeed;
      this.velocity.x += (targetVx - this.velocity.x) * blend;
      this.velocity.z += (targetVz - this.velocity.z) * blend;

      if (this.jumpQueued && this._isGrounded) {
        this.velocity.y = this.jumpVelocity;
        this._isGrounded = false;
      }
      this.jumpQueued = false;

      // Gravity
      this.velocity.y += this.gravity * safeDt;

      // Horizontal movement with step-up support
      this.moveHorizontal(this.velocity.x * safeDt, this.velocity.z * safeDt, grid);

      // Vertical movement
      this.moveVertical(this.velocity.y * safeDt, grid);

      // Clamp to quarry perimeter
      const bound = this.perimeterBound;
      if (this.position.x < -bound) {
        this.position.x = -bound;
        if (this.velocity.x < 0) this.velocity.x = 0;
      } else if (this.position.x > bound) {
        this.position.x = bound;
        if (this.velocity.x > 0) this.velocity.x = 0;
      }
      if (this.position.z < -bound) {
        this.position.z = -bound;
        if (this.velocity.z < 0) this.velocity.z = 0;
      } else if (this.position.z > bound) {
        this.position.z = bound;
        if (this.velocity.z > 0) this.velocity.z = 0;
      }

      const horizSpeed = Math.hypot(this.velocity.x, this.velocity.z);
      this._isMoving = horizSpeed > 0.2 && hasInput;
      this._isSprinting = this._isMoving && wantsSprint;
      this._moveSpeedRatio = THREE.MathUtils.clamp(
        horizSpeed / this.sprintSpeed,
        0,
        1
      );
    } else {
      this.jumpQueued = false;
      this._isMoving = false;
      this._isSprinting = false;
      this._moveSpeedRatio = 0;
    }

    let shakeX = externalShake?.offsetX ?? 0;
    let shakeY = externalShake?.offsetY ?? 0;
    let shakeRoll = externalShake?.roll ?? 0;
    if (!externalShake && this.shake) {
      const s = this.shake.update(safeDt);
      shakeX = s.offsetX;
      shakeY = s.offsetY;
      shakeRoll = s.roll;
    }

    this.applyCameraTransform(shakeX, shakeY, shakeRoll);
  }

  private moveHorizontal(
    dx: number,
    dz: number,
    grid: VoxelGrid | null
  ): void {
    const startX = this.position.x;
    const startZ = this.position.z;

    // X axis
    if (Math.abs(dx) > 1e-6) {
      const nextX = this.position.x + dx;
      if (!this.collidesAt(nextX, this.position.y, this.position.z, grid)) {
        this.position.x = nextX;
      } else if (this._isGrounded && this.tryStepUp(nextX, this.position.z, grid)) {
        // Stepped up cleanly
      } else {
        this.velocity.x = 0;
      }
    }

    // Z axis
    if (Math.abs(dz) > 1e-6) {
      const nextZ = this.position.z + dz;
      if (!this.collidesAt(this.position.x, this.position.y, nextZ, grid)) {
        this.position.z = nextZ;
      } else if (this._isGrounded && this.tryStepUp(this.position.x, nextZ, grid)) {
        // Stepped up cleanly
      } else {
        this.velocity.z = 0;
      }
    }

    // If diagonal movement was completely stalled while sliding, leave cleanly
    if (
      !this._isGrounded &&
      Math.abs(this.position.x - startX) < 1e-7 &&
      Math.abs(dx) > 1e-6
    ) {
      this.velocity.x = 0;
    }
    if (
      !this._isGrounded &&
      Math.abs(this.position.z - startZ) < 1e-7 &&
      Math.abs(dz) > 1e-6
    ) {
      this.velocity.z = 0;
    }
  }

  private tryStepUp(
    targetX: number,
    targetZ: number,
    grid: VoxelGrid | null
  ): boolean {
    if (!grid) return false;
    const stepIncrements = 4;
    for (let i = 1; i <= stepIncrements; i++) {
      const testY = this.position.y + (this.stepUpHeight * i) / stepIncrements;
      if (!this.collidesAt(targetX, testY, targetZ, grid)) {
        this.position.x = targetX;
        this.position.y = testY;
        this.position.z = targetZ;
        return true;
      }
    }
    return false;
  }

  private moveVertical(dy: number, grid: VoxelGrid | null): void {
    const nextY = this.position.y + dy;

    if (dy <= 0) {
      if (nextY <= 0) {
        this.position.y = 0;
        this.velocity.y = 0;
        this._isGrounded = true;
        return;
      }

      if (this.collidesAt(this.position.x, nextY, this.position.z, grid)) {
        // Binary search to rest flush on top of voxel surface
        let lo = nextY;
        let hi = this.position.y;
        for (let i = 0; i < 6; i++) {
          const mid = (lo + hi) * 0.5;
          if (this.collidesAt(this.position.x, mid, this.position.z, grid)) {
            lo = mid;
          } else {
            hi = mid;
          }
        }
        this.position.y = Math.max(0, hi);
        this.velocity.y = 0;
        this._isGrounded = true;
        return;
      }

      this.position.y = nextY;
      // Ground probe so tiny drops don't jitter grounded state
      this._isGrounded =
        nextY <= 0.015 ||
        this.collidesAt(this.position.x, nextY - 0.03, this.position.z, grid);
    } else {
      if (this.collidesAt(this.position.x, nextY, this.position.z, grid)) {
        this.velocity.y = 0;
        return;
      }
      this.position.y = nextY;
      this._isGrounded = false;
    }
  }

  private collidesAt(
    wx: number,
    wy: number,
    wz: number,
    grid: VoxelGrid | null
  ): boolean {
    if (wy < -0.001) return true;
    if (!grid) return false;

    const r = this.radius;
    const minWX = wx - r;
    const maxWX = wx + r;
    const minWY = wy + 0.005;
    const maxWY = wy + this.playerHeight;
    const minWZ = wz - r;
    const maxWZ = wz + r;

    const vx0 = Math.max(0, Math.floor((minWX - grid.originX) / VOXEL_SIZE));
    const vx1 = Math.min(
      grid.width - 1,
      Math.floor((maxWX - grid.originX) / VOXEL_SIZE)
    );
    const vy0 = Math.max(0, Math.floor((minWY - grid.originY) / VOXEL_SIZE));
    const vy1 = Math.min(
      grid.height - 1,
      Math.floor((maxWY - grid.originY) / VOXEL_SIZE)
    );
    const vz0 = Math.max(0, Math.floor((minWZ - grid.originZ) / VOXEL_SIZE));
    const vz1 = Math.min(
      grid.depth - 1,
      Math.floor((maxWZ - grid.originZ) / VOXEL_SIZE)
    );

    if (vx0 > vx1 || vy0 > vy1 || vz0 > vz1) return false;

    for (let y = vy0; y <= vy1; y++) {
      for (let z = vz0; z <= vz1; z++) {
        for (let x = vx0; x <= vx1; x++) {
          if (grid.get(x, y, z) !== VoxelMaterial.Air) {
            return true;
          }
        }
      }
    }

    return false;
  }

  private applyCameraTransform(
    shakeX: number,
    shakeY: number,
    shakeRoll: number
  ): void {
    this.camera.position.set(
      this.position.x + shakeX,
      this.position.y + this.eyeHeight + shakeY,
      this.position.z
    );
    this.euler.set(this.pitch, this.yaw, shakeRoll, 'YXZ');
    this.camera.quaternion.setFromEuler(this.euler);
  }

  private onMouseMove(e: MouseEvent): void {
    if (!this._isLocked) return;
    this.pendingLookX += e.movementX;
    this.pendingLookY += e.movementY;
  }

  private onKeyDown(e: KeyboardEvent): void {
    if (e.code === 'Space' && !e.repeat) {
      this.jumpQueued = true;
    }
    this.keys.add(e.code);
  }

  private onKeyUp(e: KeyboardEvent): void {
    this.keys.delete(e.code);
  }

  private onPointerLockChange(): void {
    const lockEl = document.pointerLockElement;
    this._isLocked =
      lockEl !== null && (this.domElement === null || lockEl === this.domElement);
    if (!this._isLocked) {
      this.keys.clear();
      this.jumpQueued = false;
      this.pendingLookX = 0;
      this.pendingLookY = 0;
    }
  }

  private onBlur(): void {
    this.keys.clear();
    this.jumpQueued = false;
    this.pendingLookX = 0;
    this.pendingLookY = 0;
  }

  dispose(): void {
    window.removeEventListener('mousemove', this.handleMouseMoveBound);
    window.removeEventListener('keydown', this.handleKeyDownBound);
    window.removeEventListener('keyup', this.handleKeyUpBound);
    document.removeEventListener(
      'pointerlockchange',
      this.handlePointerLockChangeBound
    );
    window.removeEventListener('blur', this.handleBlurBound);
    this.keys.clear();
  }
}
