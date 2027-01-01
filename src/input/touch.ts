import { clamp } from '../core/math';
import type { Action } from './input';

type Hold = 'gun' | 'burner' | 'brake' | 'cobra';

/** On-screen stick, throttle and buttons. */
export class TouchPad {
  x = 0;
  y = 0;
  throttle: number | null = null;
  readonly held = new Set<Hold>();

  constructor(root: HTMLElement, onAction: (a: Action) => void) {
    const stick = root.querySelector<HTMLElement>('#stick')!;
    const knob = stick.firstElementChild as HTMLElement;
    this.track(stick, (e, down) => {
      const r = stick.getBoundingClientRect();
      const reach = r.width * 0.38;
      let x = down ? (e.clientX - r.left - r.width / 2) / reach : 0;
      let y = down ? (e.clientY - r.top - r.height / 2) / reach : 0;
      const l = Math.hypot(x, y);
      if (l > 1) {
        x /= l;
        y /= l;
      }
      this.x = x;
      this.y = y;
      knob.style.transform = `translate(${x * reach}px, ${y * reach}px)`;
    });
    const lever = root.querySelector<HTMLElement>('#lever')!;
    this.track(lever, (e, down) => {
      if (!down) return;
      const r = lever.getBoundingClientRect();
      this.throttle = clamp(1 - (e.clientY - r.top) / r.height, 0, 1);
      lever.style.setProperty('--level', String(this.throttle));
    });
    for (const b of root.querySelectorAll<HTMLElement>('[data-hold]')) {
      const name = b.dataset.hold as Hold;
      this.track(b, (_, down) => {
        b.classList.toggle('on', down);
        if (down) this.held.add(name);
        else this.held.delete(name);
      });
    }
    for (const b of root.querySelectorAll<HTMLElement>('[data-tap]')) {
      b.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        onAction(b.dataset.tap as Action);
      });
    }
  }

  private track(el: HTMLElement, move: (e: PointerEvent, down: boolean) => void): void {
    let id: number | null = null;
    el.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      if (id !== null) return;
      id = e.pointerId;
      el.setPointerCapture(id);
      move(e, true);
    });
    el.addEventListener('pointermove', (e) => {
      if (e.pointerId === id) move(e, true);
    });
    const end = (e: PointerEvent): void => {
      if (e.pointerId !== id) return;
      id = null;
      move(e, false);
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
  }
}
