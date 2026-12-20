import { GameEngine } from './game/gameEngine';

async function bootstrap(): Promise<void> {
  const canvasContainer = document.getElementById('canvas-container');
  const hudContainer = document.getElementById('hud');
  const overlayContainer = document.getElementById('overlay');
  const touchContainer = document.getElementById('touch-controls');

  if (!canvasContainer || !hudContainer || !overlayContainer) {
    throw new Error('UNDERMINE mount containers (#canvas-container, #hud, #overlay) not found.');
  }

  const engine = new GameEngine(canvasContainer, hudContainer, overlayContainer, touchContainer);
  await engine.init();
}

bootstrap().catch((err) => {
  console.error('UNDERMINE failed to initialize:', err);
  const overlay = document.getElementById('overlay');
  if (overlay) {
    overlay.innerHTML = `<div style="position:fixed;inset:0;display:flex;align-items:center;justify-content:center;background:#111;color:#f87171;font-family:monospace;padding:24px;text-align:center;">Failed to start UNDERMINE: ${String(err)}</div>`;
  }
});
