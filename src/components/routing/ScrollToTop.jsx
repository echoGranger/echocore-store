import { useEffect, useLayoutEffect, useRef } from 'react';
import { useLocation, useNavigationType } from 'react-router-dom';
import { pickScrollTarget, readScrollPosition, saveScrollPosition } from '../../lib/scrollMemory';

/** How long Back keeps trying while lazy pages and lists load in. */
const RESTORE_TIMEOUT_MS = 2500;

function scrollToY(y) {
  window.scrollTo({ top: y, left: 0, behavior: 'instant' in window ? 'instant' : 'auto' });
}

/**
 * New page → top. Back/Forward → the spot you left (waits for the page to grow tall enough,
 * and gives up as soon as you touch or scroll yourself).
 */
export default function ScrollToTop() {
  const location = useLocation();
  const navigationType = useNavigationType();
  const prevPathRef = useRef(location.pathname);

  useEffect(() => {
    if ('scrollRestoration' in window.history) window.history.scrollRestoration = 'manual';
  }, []);

  // Remember where the reader is on the current entry
  useEffect(() => {
    const key = location.key;
    let frame = 0;
    const onScroll = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        saveScrollPosition(key, window.scrollY);
      });
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [location.key]);

  useLayoutEffect(() => {
    const samePath = prevPathRef.current === location.pathname;
    prevPathRef.current = location.pathname;
    const target = pickScrollTarget(navigationType, readScrollPosition(location.key), { samePath });
    if (target == null) return undefined;
    if (target === 0) {
      scrollToY(0);
      return undefined;
    }

    // Content often arrives after the route (lazy chunks, fetched lists): keep nudging until it fits
    let cancelled = false;
    let frame = 0;
    const started = performance.now();
    const stop = () => { cancelled = true; };
    const tick = () => {
      if (cancelled) return;
      const maxY = document.documentElement.scrollHeight - window.innerHeight;
      scrollToY(Math.min(target, Math.max(0, maxY)));
      if (maxY >= target || performance.now() - started > RESTORE_TIMEOUT_MS) return;
      frame = window.requestAnimationFrame(tick);
    };
    tick();
    window.addEventListener('wheel', stop, { passive: true, once: true });
    window.addEventListener('touchstart', stop, { passive: true, once: true });
    window.addEventListener('keydown', stop, { once: true });
    return () => {
      cancelled = true;
      if (frame) window.cancelAnimationFrame(frame);
      window.removeEventListener('wheel', stop);
      window.removeEventListener('touchstart', stop);
      window.removeEventListener('keydown', stop);
    };
  }, [location.key, location.pathname, navigationType]);

  return null;
}
