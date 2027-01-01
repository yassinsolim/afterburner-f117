import './ui/style.css';
import { Game } from './app/game';

function start(): void {
  const probe = document.createElement('canvas').getContext('webgl2');
  if (!probe) {
    document.querySelector('#loading p')!.textContent = 'This game needs WebGL 2. Turn on hardware acceleration or try another browser.';
    return;
  }
  probe.getExtension('WEBGL_lose_context')?.loseContext();
  new Game();
}

// After a paint, so that the loading text shows while the first scene is built.
requestAnimationFrame(() => setTimeout(start));
