interface BeforeInstallPromptEvent extends Event {
  readonly platforms: string[];
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
  prompt(): Promise<void>;
}

interface FullscreenDocument extends Document {
  webkitFullscreenEnabled?: boolean;
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | void;
}

interface FullscreenElement extends HTMLElement {
  webkitRequestFullscreen?: () => Promise<void> | void;
}

type PwaChangeListener = () => void;

export const APP_VERSION: string =
  typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : 'dev';

const RELOADED_VERSION_KEY = 'undermine_reloaded_version';

export class PwaController {
  private deferredPrompt: BeforeInstallPromptEvent | null = null;
  private installed = false;
  private readonly listeners = new Set<PwaChangeListener>();
  private initialized = false;
  private swRegistration: ServiceWorkerRegistration | null = null;
  private checkingUpdate = false;
  private updatingToVersion: string | null = null;

  init(): void {
    if (this.initialized || typeof window === 'undefined') return;
    this.initialized = true;
    this.installed = this.isStandalone();

    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      this.deferredPrompt = e as BeforeInstallPromptEvent;
      this.notify();
    });

    window.addEventListener('appinstalled', () => {
      this.deferredPrompt = null;
      this.installed = true;
      this.notify();
    });

    document.addEventListener('fullscreenchange', () => this.notify());
    document.addEventListener('webkitfullscreenchange', () => this.notify());

    const canUseSw =
      'serviceWorker' in navigator &&
      (location.protocol === 'https:' ||
        location.hostname === 'localhost' ||
        location.hostname === '127.0.0.1');

    if (canUseSw) {
      const registerSw = (): void => {
        navigator.serviceWorker
          .register('./sw.js', { scope: './', updateViaCache: 'none' })
          .then((reg) => {
            this.swRegistration = reg;
            void reg.update().catch(() => undefined);
          })
          .catch(() => undefined);
      };
      if (document.readyState === 'complete') {
        registerSw();
      } else {
        window.addEventListener('load', registerSw, { once: true });
      }
    }

    // Check embedded DateVer against server version.json on startup and when returning to foreground.
    void this.checkForUpdate();
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        void this.swRegistration?.update().catch(() => undefined);
        void this.checkForUpdate();
      }
    });
  }

  getVersion(): string {
    return APP_VERSION;
  }

  getUpdatingToVersion(): string | null {
    return this.updatingToVersion;
  }

  async checkForUpdate(): Promise<boolean> {
    if (typeof window === 'undefined' || APP_VERSION === 'dev' || this.checkingUpdate) {
      return false;
    }
    if (location.protocol !== 'https:' && location.protocol !== 'http:') {
      return false;
    }
    this.checkingUpdate = true;
    try {
      const res = await fetch(`./version.json?t=${Date.now()}`, {
        cache: 'no-store',
        headers: { 'Cache-Control': 'no-cache' },
      });
      if (!res.ok) return false;
      const data = (await res.json()) as { version?: unknown };
      const remoteVersion = typeof data.version === 'string' ? data.version.trim() : '';
      if (!remoteVersion || remoteVersion === APP_VERSION) {
        return false;
      }

      // Guard against reload loops if a CDN edge still serves an older index.html briefly.
      try {
        if (sessionStorage.getItem(RELOADED_VERSION_KEY) === remoteVersion) {
          return false;
        }
        sessionStorage.setItem(RELOADED_VERSION_KEY, remoteVersion);
      } catch {
        // Ignore storage restrictions
      }

      this.updatingToVersion = remoteVersion;
      this.notify();

      if ('caches' in window) {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
      }
      if (this.swRegistration) {
        await this.swRegistration.update().catch(() => undefined);
      }
      window.location.reload();
      return true;
    } catch {
      // Offline or transient network error; continue with cached build.
      return false;
    } finally {
      this.checkingUpdate = false;
    }
  }

  subscribe(listener: PwaChangeListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notify(): void {
    for (const fn of this.listeners) {
      fn();
    }
  }

  isStandalone(): boolean {
    if (typeof window === 'undefined') return false;
    const nav = navigator as Navigator & { standalone?: boolean };
    return (
      window.matchMedia?.('(display-mode: standalone)').matches ||
      window.matchMedia?.('(display-mode: fullscreen)').matches ||
      nav.standalone === true
    );
  }

  isIosSafari(): boolean {
    if (typeof navigator === 'undefined') return false;
    const ua = navigator.userAgent;
    const isIos = /iPhone|iPad|iPod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const isOtherIosBrowser = /CriOS|FxiOS|EdgiOS|OPiOS/i.test(ua);
    return isIos && !isOtherIosBrowser;
  }

  canPromptInstall(): boolean {
    return !this.installed && !this.isStandalone() && this.deferredPrompt !== null;
  }

  canShowIosInstallHint(): boolean {
    return !this.installed && !this.isStandalone() && this.deferredPrompt === null && this.isIosSafari();
  }

  async promptInstall(): Promise<'accepted' | 'dismissed' | 'ios-hint' | 'unavailable'> {
    if (this.deferredPrompt) {
      const promptEvent = this.deferredPrompt;
      this.deferredPrompt = null;
      await promptEvent.prompt();
      const choice = await promptEvent.userChoice;
      if (choice.outcome === 'accepted') {
        this.installed = true;
      }
      this.notify();
      return choice.outcome;
    }
    if (this.canShowIosInstallHint()) {
      return 'ios-hint';
    }
    return 'unavailable';
  }

  isFullscreenSupported(): boolean {
    if (typeof document === 'undefined') return false;
    const doc = document as FullscreenDocument;
    const el = document.documentElement as FullscreenElement;
    const enabled = doc.fullscreenEnabled ?? doc.webkitFullscreenEnabled ?? true;
    return Boolean(enabled && (el.requestFullscreen || el.webkitRequestFullscreen));
  }

  isFullscreen(): boolean {
    if (typeof document === 'undefined') return false;
    const doc = document as FullscreenDocument;
    return Boolean(doc.fullscreenElement || doc.webkitFullscreenElement);
  }

  async enterFullscreen(lockLandscape = false): Promise<boolean> {
    if (!this.isFullscreenSupported()) return false;
    if (this.isFullscreen()) return true;
    const el = document.documentElement as FullscreenElement;
    try {
      if (el.requestFullscreen) {
        await el.requestFullscreen({ navigationUI: 'hide' } as FullscreenOptions);
      } else if (el.webkitRequestFullscreen) {
        await el.webkitRequestFullscreen();
      }
      if (lockLandscape) {
        const orientation = screen.orientation as ScreenOrientation & {
          lock?: (mode: string) => Promise<void>;
        };
        orientation?.lock?.('landscape').catch(() => undefined);
      }
      this.notify();
      return true;
    } catch {
      return false;
    }
  }

  async exitFullscreen(): Promise<void> {
    if (!this.isFullscreen()) return;
    const doc = document as FullscreenDocument;
    try {
      if (doc.exitFullscreen) {
        await doc.exitFullscreen();
      } else if (doc.webkitExitFullscreen) {
        await doc.webkitExitFullscreen();
      }
    } catch {
      // Ignore browser rejection.
    }
    this.notify();
  }

  async toggleFullscreen(lockLandscape = false): Promise<boolean> {
    if (this.isFullscreen()) {
      await this.exitFullscreen();
      return false;
    }
    return this.enterFullscreen(lockLandscape);
  }
}

export const pwaController = new PwaController();
