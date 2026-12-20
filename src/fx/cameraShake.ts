export interface CameraShakeOutput {
  offsetX: number;
  offsetY: number;
  roll: number;
  hitstopActive: boolean;
}

export class CameraShake {
  private trauma = 0;
  private continuousShake = 0;
  private hitstopTimer = 0;
  private time = 0;

  private readonly maxOffsetX = 0.065;
  private readonly maxOffsetY = 0.065;
  private readonly maxRoll = 0.045;
  private readonly traumaDecay = 1.65;

  addTrauma(amount: number): void {
    if (!Number.isFinite(amount) || amount <= 0) return;
    this.trauma = Math.min(1, this.trauma + amount);
  }

  setContinuousShake(amount: number): void {
    if (!Number.isFinite(amount)) return;
    this.continuousShake = Math.max(0, Math.min(1, amount));
  }

  triggerHitstop(durationSec: number): void {
    if (!Number.isFinite(durationSec) || durationSec <= 0) return;
    this.hitstopTimer = Math.max(this.hitstopTimer, durationSec);
  }

  update(dt: number): CameraShakeOutput {
    const safeDt = Math.max(0, Math.min(dt, 0.1));
    this.time += safeDt;

    let hitstopActive = false;
    if (this.hitstopTimer > 0) {
      this.hitstopTimer = Math.max(0, this.hitstopTimer - safeDt);
      hitstopActive = true;
    }

    const total = Math.min(1, this.trauma + this.continuousShake * 0.55);
    const shake = total * total;

    // Multi-frequency pseudo-noise for organic damped rumble
    const t = this.time * 42;
    const nX =
      Math.sin(t * 1.13 + 0.7) * 0.55 +
      Math.sin(t * 2.71 + 1.9) * 0.3 +
      Math.sin(t * 5.03 + 3.1) * 0.15;
    const nY =
      Math.cos(t * 1.37 + 2.3) * 0.55 +
      Math.sin(t * 3.17 + 0.4) * 0.3 +
      Math.cos(t * 4.61 + 1.2) * 0.15;
    const nR =
      Math.sin(t * 0.91 + 4.1) * 0.6 +
      Math.cos(t * 2.39 + 2.7) * 0.4;

    if (!hitstopActive && this.trauma > 0) {
      this.trauma = Math.max(0, this.trauma - this.traumaDecay * safeDt);
    }

    return {
      offsetX: nX * this.maxOffsetX * shake,
      offsetY: nY * this.maxOffsetY * shake,
      roll: nR * this.maxRoll * shake,
      hitstopActive,
    };
  }

  reset(): void {
    this.trauma = 0;
    this.continuousShake = 0;
    this.hitstopTimer = 0;
    this.time = 0;
  }
}
