// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useKeyboardViewport } from './hooks/useKeyboardViewport.js';

/** A visual viewport like the browser's: a size, a scale, and events. */
class FakeViewport extends EventTarget {
  height = 800;
  offsetTop = 0;
  scale = 1;
  change(next: Partial<Pick<FakeViewport, 'height' | 'offsetTop' | 'scale'>>, event = 'resize') {
    Object.assign(this, next);
    this.dispatchEvent(new Event(event));
  }
}

let viewport: FakeViewport;
let scrollTo: ReturnType<typeof vi.fn>;

beforeEach(() => {
  viewport = new FakeViewport();
  vi.stubGlobal('visualViewport', viewport);
  vi.stubGlobal('innerHeight', 800);
  scrollTo = vi.fn();
  vi.stubGlobal('scrollTo', scrollTo);
  vi.stubGlobal('scrollY', 0);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('the visible area while the phone keyboard is open (F35)', () => {
  it('is nothing when the browser has no visual viewport, or no keyboard is open', () => {
    vi.stubGlobal('visualViewport', undefined);
    expect(renderHook(() => useKeyboardViewport()).result.current).toBeNull();
    vi.stubGlobal('visualViewport', viewport);
    expect(renderHook(() => useKeyboardViewport()).result.current).toBeNull();
  });

  it('is the height of what can be seen once the keyboard covers the bottom', () => {
    const { result } = renderHook(() => useKeyboardViewport());
    act(() => viewport.change({ height: 450 }));
    expect(result.current).toEqual({ height: 450, top: 0 });
    // It follows the keyboard, and the scroll of the visible part.
    act(() => viewport.change({ height: 430.4, offsetTop: 36.2 }, 'scroll'));
    expect(result.current).toEqual({ height: 430, top: 36 });
  });

  it('goes back to nothing when the keyboard closes', () => {
    const { result } = renderHook(() => useKeyboardViewport());
    act(() => viewport.change({ height: 450 }));
    expect(result.current).not.toBeNull();
    act(() => viewport.change({ height: 800 }));
    expect(result.current).toBeNull();
  });

  it('a toolbar that hides is not a keyboard', () => {
    const { result } = renderHook(() => useKeyboardViewport());
    act(() => viewport.change({ height: 740 }));
    expect(result.current).toBeNull();
  });

  it('zooming with two fingers is not a keyboard either', () => {
    const { result } = renderHook(() => useKeyboardViewport());
    act(() => viewport.change({ height: 400, scale: 2 }));
    expect(result.current).toBeNull();
  });

  it('puts the page back at the top if the browser scrolled it up for the caret', () => {
    vi.stubGlobal('scrollY', 120);
    renderHook(() => useKeyboardViewport());
    act(() => viewport.change({ height: 450 }));
    expect(scrollTo).toHaveBeenCalledWith(0, 0);
  });

  it('does not touch the scroll of the page when there is no keyboard', () => {
    vi.stubGlobal('scrollY', 120);
    renderHook(() => useKeyboardViewport());
    act(() => viewport.change({ height: 800 }));
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it('stops listening when it goes away', () => {
    const remove = vi.spyOn(viewport, 'removeEventListener');
    const { unmount } = renderHook(() => useKeyboardViewport());
    unmount();
    expect(remove).toHaveBeenCalledWith('resize', expect.any(Function));
    expect(remove).toHaveBeenCalledWith('scroll', expect.any(Function));
  });
});
