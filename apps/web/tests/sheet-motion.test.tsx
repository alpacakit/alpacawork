import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import { sheetHand, sheetLanding, sheetMotion } from '../src/lib/sheet-motion';
import { DockedViewerSheet } from '../src/features/reader/viewer/Viewer';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('a held sheet', () => {
  // Its one-pixel top edge is drawn on one row of screen pixels only while the sheet stands on whole pixels.
  it('moves by whole screen pixels, so its top edge stays one pixel row while a finger drags it', () => {
    vi.stubGlobal('devicePixelRatio', 2.625);
    const el = document.createElement('div');
    vi.spyOn(el, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 0, 390, 860));
    const motion = sheetMotion(el, { most: () => 860 });
    for (const height of [400, 412.37, 433.9, 501.05]) {
      motion.hold(height);
      const y = Number(/translateY\((-?[\d.]+)px\)/.exec(el.style.transform)?.[1]);
      expect(Math.abs(y * 2.625 - Math.round(y * 2.625))).toBeLessThan(1e-6);
      expect(Math.abs(y - (860 - height))).toBeLessThanOrEqual(0.5 / 2.625 + 1e-9);
    }
  });

  it('keeps the dragged edge under the finger when the frame is capped below full screen', () => {
    vi.stubGlobal('devicePixelRatio', 1);
    const screen = 915, cap = 869;
    const el = document.createElement('div');
    el.style.height = '778px';
    vi.spyOn(el, 'getBoundingClientRect').mockImplementation(() => {
      // The fixed frame's CSS max-height leaves room for the bar above it.
      const height = Math.min(parseFloat(el.style.height), cap);
      const shift = Number(/translateY\((-?[\d.]+)px\)/.exec(el.style.transform)?.[1] ?? 0);
      return new DOMRect(0, screen - height + shift, 412, height);
    });
    const animate = vi.fn(() => ({ finished: new Promise<void>(() => {}), cancel: vi.fn() }) as unknown as Animation);
    el.animate = animate;
    const motion = sheetMotion(el, { most: () => screen, foot: () => screen });

    motion.hold(motion.shown());
    expect(motion.shown()).toBe(778);
    motion.follow(623);
    expect(motion.shown()).toBe(623);
    motion.follow(750);
    expect(motion.shown()).toBe(750);

    motion.settle(screen);
    expect(motion.shown()).toBe(750);
    expect(animate.mock.calls).toEqual([[[
      { transform: 'translateY(119px)' },
      { transform: 'translateY(0px)' },
    ], expect.anything()]]);
    motion.stop();
  });

  it('tracks height and landing against a docked frame whose foot sits above the viewport bottom', () => {
    const el = document.createElement('div');
    // Dock frame: top=48, bottom=748, height=700 inside an 844px viewport.
    vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 48, 390, 700));
    const motion = sheetMotion(el, { most: () => 700, foot: () => 748, stand: () => null });
    expect(motion.shown()).toBe(700);

    const landings: ReturnType<typeof sheetLanding>[] = [];
    const press = sheetHand(motion, {
      pull: true,
      stand: () => null,
      rests: null,
      land: (landing) => landings.push(landing),
    });

    // Small pull (30px < 10% of 700px) returns whole; pushing back past the top clamps at 0 (no negative overshoot).
    const hand1 = press.take();
    hand1.follow(-30, 10);
    expect(el.style.transform).toBe('translateY(30px)');
    hand1.follow(40, 15);
    expect(el.style.transform).toBe('translateY(0px)');
    hand1.follow(-30, 20);
    hand1.release(0);
    expect(landings.at(-1)).toEqual({ to: 'whole' });

    // Deeper pull (120px > 10% of 700px) dismisses away.
    const hand2 = press.take();
    hand2.follow(-120, 20);
    expect(el.style.transform).toBe('translateY(120px)');
    hand2.release(0);
    expect(landings.at(-1)).toEqual({ to: 'away' });
  });
});

describe('a sheet let go', () => {
  const screen = 800, rests = [200, 680] as const;
  it('goes whole, rests or goes away by one rule; a surface with no rests goes away where a sheet would rest', () => {
    expect(sheetLanding({ height: 780, from: 800, speed: 0, screen, rests: null })).toEqual({ to: 'whole' });
    expect(sheetLanding({ height: 500, from: 800, speed: 0, screen, rests })).toEqual({ to: 'rest', height: 500 });
    expect(sheetLanding({ height: 500, from: 800, speed: 0, screen, rests: null })).toEqual({ to: 'away' });
    expect(sheetLanding({ height: 790, from: 800, speed: -1, screen, rests: null })).toEqual({ to: 'away' });
  });
});

function swipe(target: Element, { fromX = 160, fromY = 200, toX = 160, toY = 380, pointerType = 'touch' } = {}) {
  const mk = (type: string, clientX: number, clientY: number) =>
    new PointerEvent(type, { bubbles: true, cancelable: true, isPrimary: true, button: 0, pointerId: 1, pointerType, clientX, clientY });
  target.dispatchEvent(mk('pointerdown', fromX, fromY));
  window.dispatchEvent(mk('pointermove', fromX + (toX - fromX) * 0.25, fromY + (toY - fromY) * 0.25));
  window.dispatchEvent(mk('pointermove', toX, toY));
  window.dispatchEvent(mk('pointerup', toX, toY));
}

describe('DockedViewerSheet pull-to-dismiss', () => {
  function mountDocked(onDismiss: () => void, scrollTop = 0) {
    render(
      <DockedViewerSheet labelledBy="doc-title" onDismiss={onDismiss}>
        <header data-viewer-dock-grip="" data-task-sheet-grab="">
          <h2 id="doc-title">Spec</h2>
        </header>
        <div data-testid="scroller" style={{ overflowY: 'auto' }}>
          <p data-testid="body">Body</p>
        </div>
      </DockedViewerSheet>,
    );
    const frame = document.querySelector<HTMLElement>('[data-viewer-dock-frame]')!;
    const sheet = document.querySelector<HTMLElement>('[data-viewer-dock-sheet]')!;
    const scroller = document.querySelector<HTMLElement>('[data-testid="scroller"]')!;
    const body = document.querySelector<HTMLElement>('[data-testid="body"]')!;
    const grip = document.querySelector<HTMLElement>('[data-viewer-dock-grip]')!;
    Object.defineProperty(frame, 'clientHeight', { value: 700, configurable: true });
    vi.spyOn(frame, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 48, 390, 700));
    vi.spyOn(sheet, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 48, 390, 700));
    sheet.setPointerCapture = vi.fn();
    sheet.hasPointerCapture = vi.fn(() => false);
    sheet.releasePointerCapture = vi.fn();
    Object.defineProperty(scroller, 'scrollHeight', { value: 1200, configurable: true });
    Object.defineProperty(scroller, 'clientHeight', { value: 500, configurable: true });
    Object.defineProperty(scroller, 'scrollTop', { value: scrollTop, configurable: true });
    return { grip, body, sheet };
  }

  it('dismisses when pulled down from the content at scrollTop=0 or from the grip', () => {
    const onDismiss = vi.fn();
    const { body } = mountDocked(onDismiss, 0);
    swipe(body, { fromY: 220, toY: 380 });
    expect(onDismiss).toHaveBeenCalledTimes(1);

    cleanup();
    const onDismissGrip = vi.fn();
    const { grip } = mountDocked(onDismissGrip, 240);
    swipe(grip, { fromY: 70, toY: 230, pointerType: 'mouse' });
    expect(onDismissGrip).toHaveBeenCalledTimes(1);
  });

  it('ignores upward drags on the fixed-height grip without moving above the top edge', () => {
    const onDismiss = vi.fn();
    const { grip, sheet } = mountDocked(onDismiss, 0);
    const mk = (type: string, clientY: number) =>
      new PointerEvent(type, { bubbles: true, cancelable: true, isPrimary: true, button: 0, pointerId: 1, pointerType: 'touch', clientX: 160, clientY });
    grip.dispatchEvent(mk('pointerdown', 70));
    window.dispatchEvent(mk('pointermove', 54));
    window.dispatchEvent(mk('pointermove', 20));
    expect(sheet.style.transform).toBe('');
    window.dispatchEvent(mk('pointerup', 20));
    expect(onDismiss).not.toHaveBeenCalled();
  });

  it('does not dismiss when the content is scrolled down, swiped horizontally, or swiped upward', () => {
    const onDismiss = vi.fn();
    const { body } = mountDocked(onDismiss, 120);
    swipe(body, { fromY: 220, toY: 380 });
    expect(onDismiss).not.toHaveBeenCalled();

    cleanup();
    const { body: topBody } = mountDocked(onDismiss, 0);
    swipe(topBody, { fromX: 80, fromY: 220, toX: 260, toY: 235 });
    swipe(topBody, { fromY: 360, toY: 160 });
    expect(onDismiss).not.toHaveBeenCalled();
  });
});
