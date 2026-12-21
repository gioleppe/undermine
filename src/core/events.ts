import type { VoxelMaterial } from './materials';
import type {
  DetachmentEvent,
  GoalProgress,
  LevelConfig,
  StressTelegraphEvent,
} from './types';

/** What removed a voxel. `collapse` = structural fracture / debris crush (not the player). */
export type VoxelBreakCause = 'drill' | 'burst' | 'c4' | 'collapse';

export interface GameEventMap {
  'voxel:damaged': {
    x: number;
    y: number;
    z: number;
    material: VoxelMaterial;
    hp: number;
    maxHp: number;
    worldPos: [number, number, number];
  };
  'voxel:broken': {
    x: number;
    y: number;
    z: number;
    material: VoxelMaterial;
    worldPos: [number, number, number];
    byPlayer: boolean;
    cause: VoxelBreakCause;
  };
  'physics:stress': StressTelegraphEvent;
  'physics:detached': DetachmentEvent;
  'physics:shatter': {
    clusterId: number;
    worldPos: [number, number, number];
    material: VoxelMaterial;
    intensity: number;
    pieceCount: number;
  };
  'physics:impact': {
    clusterId: number;
    worldPos: [number, number, number];
    material: VoxelMaterial;
    intensity: number;
    massKg: number;
  };
  'physics:crumble': {
    worldPos: [number, number, number];
    material: VoxelMaterial;
    speed: number;
  };
  'goal:updated': {
    goals: GoalProgress[];
    collapsedRatio: number;
    drilledCount: number;
    largestDrop: number;
    coresRemaining: number;
    elapsedSeconds: number;
  };
  'level:cleared': {
    seedCode: string;
    /** Campaign mission id (undefined in free play). */
    missionId?: string;
    stars: number;
    elapsedSeconds: number;
    drilledCount: number;
    largestDrop: number;
    isNewBest: boolean;
  };
  'level:loaded': {
    config: LevelConfig;
  };
  'drill:burst': {
    worldPos: [number, number, number];
    direction: [number, number, number];
    brokenCount: number;
  };
  'c4:planted': {
    worldPos: [number, number, number];
    plantedCount: number;
    maxCharges: number;
  };
  'c4:detonated': {
    worldPos: [number, number, number];
    /** Breach radius (m): everything but Bedrock inside it is destroyed. */
    radius: number;
    /** Shock-shell radius (m): non-steel materials take falloff damage out to here. */
    shockRadius: number;
    brokenCount: number;
    /** 1-based position in the detonation sequence and its length. */
    sequenceIndex: number;
    sequenceLength: number;
  };
  'c4:refunded': {
    worldPos: [number, number, number];
    count: number;
  };
  'audio:mute': {
    muted: boolean;
  };
}

export type GameEventKey = keyof GameEventMap;
export type GameEventHandler<K extends GameEventKey> = (payload: GameEventMap[K]) => void;

export class EventBus {
  private listeners = new Map<GameEventKey, Set<GameEventHandler<never>>>();

  on<K extends GameEventKey>(event: K, handler: GameEventHandler<K>): () => void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(handler as GameEventHandler<never>);
    return () => {
      this.off(event, handler);
    };
  }

  once<K extends GameEventKey>(event: K, handler: GameEventHandler<K>): () => void {
    const unsubscribe = this.on(event, (payload) => {
      unsubscribe();
      handler(payload);
    });
    return unsubscribe;
  }

  off<K extends GameEventKey>(event: K, handler: GameEventHandler<K>): void {
    const set = this.listeners.get(event);
    if (!set) return;
    set.delete(handler as GameEventHandler<never>);
    if (set.size === 0) {
      this.listeners.delete(event);
    }
  }

  emit<K extends GameEventKey>(event: K, payload: GameEventMap[K]): void {
    const set = this.listeners.get(event);
    if (!set) return;
    for (const handler of [...set]) {
      (handler as GameEventHandler<K>)(payload);
    }
  }

  clear(event?: GameEventKey): void {
    if (event) {
      this.listeners.delete(event);
    } else {
      this.listeners.clear();
    }
  }
}

export const gameEvents = new EventBus();
