import { useEffect, useState } from 'react';

/** The part of the screen the person can see while the on-screen keyboard is open. */
export interface KeyboardViewport {
  height: number;
  /** How far the browser scrolled the visible part down from the top of the page. */
  top: number;
}

/** Less than this covered is not a keyboard (a toolbar that hides, a rotation settling). */
const KEYBOARD_MIN_PX = 120;

/**
 * The visible area while the phone keyboard is open, or `null` when it is not (F35).
 *
 * The page is `100dvh` tall, and a keyboard does not change that: it covers the bottom and the
 * browser scrolls the whole page up to keep the caret in sight, a little more with every line
 * the message box gains, so the menu at the bottom climbs. Giving the app the height of what is
 * visible, and not letting the page scroll, keeps everything where it is.
 *
 * Pinching to zoom also shrinks the visual viewport; that is not a keyboard, and the app must
 * not be resized for it.
 */
export function useKeyboardViewport(): KeyboardViewport | null {
  const [state, setState] = useState<KeyboardViewport | null>(null);
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const update = () => {
      const open = viewport.scale <= 1.01 && window.innerHeight - viewport.height > KEYBOARD_MIN_PX;
      if (open && window.scrollY !== 0) window.scrollTo(0, 0);
      setState((previous) => {
        if (!open) return previous === null ? previous : null;
        const next = { height: Math.round(viewport.height), top: Math.round(viewport.offsetTop) };
        return previous?.height === next.height && previous.top === next.top ? previous : next;
      });
    };
    update();
    viewport.addEventListener('resize', update);
    viewport.addEventListener('scroll', update);
    return () => {
      viewport.removeEventListener('resize', update);
      viewport.removeEventListener('scroll', update);
    };
  }, []);
  return state;
}
