import React, { useEffect, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { useThemeStore } from '../store/themeStore';

interface PullToRefreshProps {
  onRefresh: () => Promise<void> | void;
  disabled?: boolean;
  children: React.ReactNode;
}

const DEADZONE_PX = 8;
const THRESHOLD_PX = 68;
const MAX_PULL_PX = 114;
const RESTING_PULL_PX = 58;
const CONTENT_SHIFT_RATIO = 0.28;
const MIN_SPIN_MS = 450;
const MAX_REFRESH_MS = 10000;
const SETTLE_MS = 230;

type PtrPhase = 'idle' | 'pulling' | 'ready' | 'refreshing' | 'settling';

function isInteractiveDragTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return Boolean(
    target.closest(
      'input[type="range"], textarea, select, [contenteditable="true"], [data-no-ptr="true"]'
    )
  );
}

function isInsideFixedOverlay(target: EventTarget | null, boundary: HTMLElement): boolean {
  if (!(target instanceof Element)) return false;
  const fixedEl = target.closest('[role="dialog"], [aria-modal="true"], .fixed');
  return Boolean(fixedEl && boundary.contains(fixedEl));
}

function hasScrolledAncestor(target: EventTarget | null, boundary: HTMLElement): boolean {
  let node = target instanceof Element ? target : null;
  while (node && node !== boundary) {
    if (node.scrollTop > 1) {
      return true;
    }
    node = node.parentElement;
  }

  // Also check primary scrollable child directly inside content container
  const contentRoot = boundary.querySelector('[data-ptr-content]');
  const firstChild = contentRoot?.firstElementChild;
  if (firstChild && firstChild.scrollTop > 1) {
    return true;
  }
  return false;
}

export const PullToRefresh: React.FC<PullToRefreshProps> = ({
  onRefresh,
  disabled = false,
  children,
}) => {
  const isGlass = useThemeStore((s) => s.theme === 'liquid-glass');
  const [phase, setPhase] = useState<PtrPhase>('idle');

  const rootRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const indicatorRef = useRef<HTMLDivElement>(null);
  const iconWrapRef = useRef<HTMLDivElement>(null);

  const onRefreshRef = useRef(onRefresh);
  onRefreshRef.current = onRefresh;

  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;

  const phaseRef = useRef<PtrPhase>('idle');
  const settleTimerRef = useRef<number | null>(null);

  const setPhaseSync = (next: PtrPhase) => {
    if (phaseRef.current !== next) {
      phaseRef.current = next;
      setPhase(next);
    }
  };

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;

    let tracking = false;
    let pulling = false;
    let startX = 0;
    let startY = 0;
    let currentPull = 0;
    let hapticFired = false;

    const clearSettleTimer = () => {
      if (settleTimerRef.current !== null) {
        window.clearTimeout(settleTimerRef.current);
        settleTimerRef.current = null;
      }
    };

    const applyVisuals = (pullPx: number, animate: boolean) => {
      const indicator = indicatorRef.current;
      const content = contentRef.current;
      const iconWrap = iconWrapRef.current;

      const progress = Math.min(1, Math.max(0, pullPx / THRESHOLD_PX));
      const transition = animate ? 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1), opacity 180ms ease' : 'none';

      if (indicator) {
        indicator.style.transition = transition;
        if (pullPx <= 0.5) {
          indicator.style.transform = 'translate3d(-50%, 0px, 0) scale(0.75)';
          indicator.style.opacity = '0';
        } else {
          const travelY = pullPx + 14;
          const scale = 0.8 + progress * 0.22;
          indicator.style.transform = `translate3d(-50%, ${travelY.toFixed(1)}px, 0) scale(${scale.toFixed(3)})`;
          indicator.style.opacity = String(Math.min(1, 0.25 + progress * 0.85));
        }
      }

      if (iconWrap && phaseRef.current !== 'refreshing') {
        iconWrap.style.transition = animate ? 'transform 180ms ease' : 'none';
        const deg = progress * 270;
        iconWrap.style.transform = `rotate(${deg.toFixed(1)}deg)`;
      }

      if (content) {
        if (pullPx <= 0.5 && !animate) {
          content.style.transition = '';
          content.style.transform = '';
        } else {
          const shift = Math.min(32, pullPx * CONTENT_SHIFT_RATIO);
          content.style.transition = animate ? 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1)' : 'none';
          content.style.transform = `translate3d(0, ${shift.toFixed(1)}px, 0)`;
        }
      }
    };

    const resetToIdle = (animate: boolean) => {
      clearSettleTimer();
      currentPull = 0;
      if (!animate) {
        applyVisuals(0, false);
        setPhaseSync('idle');
        return;
      }

      setPhaseSync('settling');
      applyVisuals(0, true);
      settleTimerRef.current = window.setTimeout(() => {
        settleTimerRef.current = null;
        if (contentRef.current) {
          contentRef.current.style.transition = '';
          contentRef.current.style.transform = '';
        }
        if (indicatorRef.current) {
          indicatorRef.current.style.transition = '';
        }
        if (iconWrapRef.current) {
          iconWrapRef.current.style.transition = '';
          iconWrapRef.current.style.transform = '';
        }
        setPhaseSync('idle');
      }, SETTLE_MS);
    };

    let moveListenerAttached = false;

    const detachMoveListener = () => {
      if (moveListenerAttached) {
        moveListenerAttached = false;
        root.removeEventListener('touchmove', handleTouchMove);
      }
    };

    const handleTouchStart = (e: TouchEvent) => {
      if (disabledRef.current) return;
      if (phaseRef.current === 'refreshing') return;
      if (e.touches.length !== 1) {
        if (pulling) resetToIdle(true);
        tracking = false;
        pulling = false;
        detachMoveListener();
        return;
      }

      if (isInteractiveDragTarget(e.target)) return;
      if (isInsideFixedOverlay(e.target, root)) return;
      if (hasScrolledAncestor(e.target, root)) return;

      clearSettleTimer();
      tracking = true;
      pulling = false;
      hapticFired = false;
      currentPull = 0;
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;

      // Only attach a non-passive touchmove listener while starting from scrollTop === 0.
      // Everywhere else in a scrolled page, browser compositor-thread async scrolling stays 100% unblocked!
      if (!moveListenerAttached) {
        moveListenerAttached = true;
        root.addEventListener('touchmove', handleTouchMove, { passive: false });
      }
    };

    const handleTouchMove = (e: TouchEvent) => {
      if (!tracking) {
        detachMoveListener();
        return;
      }
      if (disabledRef.current || phaseRef.current === 'refreshing') {
        tracking = false;
        pulling = false;
        detachMoveListener();
        return;
      }

      if (e.touches.length !== 1) {
        tracking = false;
        detachMoveListener();
        if (pulling) {
          pulling = false;
          resetToIdle(true);
        }
        return;
      }

      const touch = e.touches[0];
      const dx = touch.clientX - startX;
      const dy = touch.clientY - startY;

      if (!pulling) {
        const dist = Math.hypot(dx, dy);
        if (dist < DEADZONE_PX) return;

        // Abort immediately if user is scrolling down the page (dy <= 0) or swiping sideways
        if (dy <= 0 || Math.abs(dx) > dy * 0.85 || hasScrolledAncestor(e.target, root)) {
          tracking = false;
          detachMoveListener();
          return;
        }

        pulling = true;
        setPhaseSync('pulling');
      }

      if (dy <= DEADZONE_PX) {
        currentPull = 0;
        applyVisuals(0, false);
        setPhaseSync('pulling');
        return;
      }

      // Prevent native browser overscroll bounce / accidental native reload while pulling
      if (e.cancelable) {
        e.preventDefault();
      }

      const raw = dy - DEADZONE_PX;
      // Smooth rubber-band damping curve: ~115px drag reaches 68px threshold
      currentPull = MAX_PULL_PX * (1 - Math.exp(-raw / 130));
      applyVisuals(currentPull, false);

      if (currentPull >= THRESHOLD_PX) {
        if (!hapticFired) {
          hapticFired = true;
          try {
            navigator.vibrate?.(10);
          } catch (_) {}
        }
        setPhaseSync('ready');
      } else {
        setPhaseSync('pulling');
      }
    };

    const finishTouch = (cancelled: boolean) => {
      detachMoveListener();
      if (!tracking) return;
      tracking = false;

      if (!pulling) {
        return;
      }
      pulling = false;

      if (cancelled || currentPull < THRESHOLD_PX) {
        resetToIdle(true);
        return;
      }

      // Trigger soft refresh!
      setPhaseSync('refreshing');
      currentPull = RESTING_PULL_PX;
      if (iconWrapRef.current) {
        iconWrapRef.current.style.transition = '';
        iconWrapRef.current.style.transform = '';
      }
      applyVisuals(RESTING_PULL_PX, true);

      const startedAt = Date.now();
      const refreshPromise = Promise.resolve()
        .then(() => onRefreshRef.current())
        .catch((err) => {
          console.warn('[PullToRefresh] Refresh failed:', err);
        });

      const boundedRefresh = Promise.race([
        refreshPromise,
        new Promise<void>((resolve) => window.setTimeout(resolve, MAX_REFRESH_MS)),
      ]);

      boundedRefresh.finally(() => {
        const elapsed = Date.now() - startedAt;
        const remain = Math.max(0, MIN_SPIN_MS - elapsed);
        window.setTimeout(() => {
          resetToIdle(true);
        }, remain);
      });
    };

    const handleTouchEnd = () => finishTouch(false);
    const handleTouchCancel = () => finishTouch(true);

    root.addEventListener('touchstart', handleTouchStart, { passive: true });
    root.addEventListener('touchend', handleTouchEnd, { passive: true });
    root.addEventListener('touchcancel', handleTouchCancel, { passive: true });

    return () => {
      clearSettleTimer();
      detachMoveListener();
      root.removeEventListener('touchstart', handleTouchStart);
      root.removeEventListener('touchend', handleTouchEnd);
      root.removeEventListener('touchcancel', handleTouchCancel);
    };
  }, []);

  const isReady = phase === 'ready';
  const isRefreshing = phase === 'refreshing';

  return (
    <div ref={rootRef} className="relative flex-1 flex flex-col min-h-0 min-w-0 overflow-hidden">
      {/* Floating Pull-to-Refresh Circular Indicator (Chrome / Material / Liquid Glass style) */}
      <div
        ref={indicatorRef}
        aria-hidden="true"
        style={{
          top: 'calc(-48px + env(safe-area-inset-top, 0px))',
          left: '50%',
          opacity: 0,
          transform: 'translate3d(-50%, 0px, 0) scale(0.75)',
        }}
        className={`pointer-events-none absolute z-40 w-11 h-11 rounded-full flex items-center justify-center will-change-transform ${
          isGlass
            ? `lg-dock ${isReady || isRefreshing ? 'ring-2 ring-cat-mauve/50 shadow-[0_8px_28px_rgba(229,221,255,0.28)]' : ''}`
            : `bg-cat-mantle border shadow-xl shadow-black/40 ${
                isReady || isRefreshing ? 'border-cat-mauve/70 ring-2 ring-cat-mauve/25' : 'border-cat-surface1/80'
              }`
        }`}
      >
        <div ref={iconWrapRef} className="flex items-center justify-center">
          <RefreshCw
            className={`w-5 h-5 transition-colors duration-150 ${
              isRefreshing
                ? 'animate-spin text-cat-mauve'
                : isReady
                  ? 'text-cat-mauve scale-105'
                  : 'text-cat-subtext1'
            }`}
            strokeWidth={2.25}
          />
        </div>
      </div>

      {/* Page Content Container */}
      <div
        ref={contentRef}
        data-ptr-content="true"
        className="flex-1 flex flex-col min-h-0 min-w-0 overflow-hidden"
      >
        {children}
      </div>
    </div>
  );
};
