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

export class PwaController {
  private deferredPrompt: BeforeInstallPromptEvent | null = null;
  private installed = false;
  private readonly listeners = new Set<PwaChangeListener>();
  private initialized = false;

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

    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
      window.addEventListener('load', () => {
        navigator.serviceWorker.register('./sw.js', { scope: './' }).catch(() => undefined);
      });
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
