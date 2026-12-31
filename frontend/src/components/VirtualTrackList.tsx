import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';

interface VirtualTrackListProps<T> {
  items: T[];
  containerRef: React.RefObject<HTMLDivElement | null>;
  estimatedItemHeight?: number;
  rowGap?: number;
  overscan?: number;
  recomputeBuffer?: number;
  virtualizeThreshold?: number;
  listClassName?: string;
  getItemKey: (item: T, index: number) => string | number;
  renderItem: (item: T, index: number) => React.ReactNode;
}

/**
 * Zero-dependency fixed-slot virtual list tied to an existing parent scroll container.
 *
 * Key invariants that prevent scroll teleportation & fast-scroll jank:
 * 1. Uses a fixed-height relative container + `translate3d` absolute positioning per row
 *    instead of mutating `paddingTop`, so mounting/unmounting rows never shifts siblings
 *    and never changes `scrollHeight`.
 * 2. Disables CSS scroll anchoring (`overflow-anchor: none`) so Chromium/Android WebView
 *    never rewrites `scrollTop` during window shifts.
 * 3. Uses buffered hysteresis (`overscan` + `recomputeBuffer`) so scrolling ~800-900px
 *    requires zero React re-renders, and caches `listTop`/`clientHeight` to avoid calling
 *    `getBoundingClientRect()` on scroll frames.
 * 4. Wraps every row identically (never swapping wrapper element types on index 0) and
 *    measures true row height once in `useLayoutEffect` before paint (and on resize).
 */
export function VirtualTrackList<T>({
  items,
  containerRef,
  estimatedItemHeight = 62,
  rowGap = 2,
  overscan = 24,
  recomputeBuffer = 10,
  virtualizeThreshold = 80,
  listClassName = 'space-y-0.5',
  getItemKey,
  renderItem,
}: VirtualTrackListProps<T>) {
  const listRef = useRef<HTMLDivElement>(null);
  const measureRowRef = useRef<HTMLDivElement>(null);
  const listTopRef = useRef<number>(0);
  const clientHeightRef = useRef<number>(800);
  const rangeRef = useRef<{ start: number; end: number }>({
    start: 0,
    end: Math.min(items.length, Math.max(40, overscan * 2)),
  });

  const [itemHeight, setItemHeight] = useState<number>(estimatedItemHeight);
  const [range, setRange] = useState<{ start: number; end: number }>(() => rangeRef.current);

  const shouldVirtualize = items.length > virtualizeThreshold;
  const rowStep = itemHeight + rowGap;

  // Keep rangeRef always in sync with state
  rangeRef.current = range;

  // Measure true rendered row height synchronously before first paint (and on viewport resize)
  useLayoutEffect(() => {
    if (!shouldVirtualize) return;

    const measureRow = () => {
      const node = measureRowRef.current;
      if (!node) return;
      const h = node.getBoundingClientRect().height;
      if (h > 30 && h < 240) {
        const rounded = Math.ceil(h - 0.05);
        setItemHeight((prev) => {
          if (Math.abs(prev - rounded) < 1) return prev;
          // If row height changes while already scrolled into the list (e.g. orientation change),
          // keep the same top track anchored visually instead of jumping to a different track.
          const scroller = containerRef.current;
          if (scroller) {
            const oldStep = prev + rowGap;
            const newStep = rounded + rowGap;
            const offsetInList = scroller.scrollTop - listTopRef.current;
            if (offsetInList > 0 && oldStep > 0) {
              const anchorIndex = offsetInList / oldStep;
              scroller.scrollTop = Math.max(0, listTopRef.current + anchorIndex * newStep);
            }
          }
          return rounded;
        });
      }
    };

    measureRow();

    let resizeRaf: number | null = null;
    const onResize = () => {
      if (resizeRaf === null) {
        resizeRaf = window.requestAnimationFrame(() => {
          resizeRaf = null;
          measureRow();
        });
      }
    };

    window.addEventListener('resize', onResize, { passive: true });
    return () => {
      if (resizeRaf !== null) window.cancelAnimationFrame(resizeRaf);
      window.removeEventListener('resize', onResize);
    };
  }, [shouldVirtualize, rowGap, containerRef]);

  // Refresh cached listTop & clientHeight when parent layout changes (search bar, download banner, etc.)
  // Note: `renderItem` changes on parent re-renders, NOT on internal VirtualTrackList scroll updates.
  useLayoutEffect(() => {
    if (!shouldVirtualize) return;
    const scroller = containerRef.current;
    const listEl = listRef.current;
    if (!scroller || !listEl) return;

    const scrollerRect = scroller.getBoundingClientRect();
    const listRect = listEl.getBoundingClientRect();
    listTopRef.current = Math.max(0, listRect.top - scrollerRect.top + scroller.scrollTop);
    clientHeightRef.current = scroller.clientHeight || 800;
  }, [shouldVirtualize, containerRef, items.length, renderItem]);

  useEffect(() => {
    if (!shouldVirtualize) return;
    const scroller = containerRef.current;
    if (!scroller) return;

    const effectiveBuffer = Math.min(recomputeBuffer, Math.max(2, Math.floor(overscan / 2)));
    let rafId: number | null = null;

    const syncMetrics = () => {
      const listEl = listRef.current;
      if (!listEl) return;
      const scrollerRect = scroller.getBoundingClientRect();
      const listRect = listEl.getBoundingClientRect();
      listTopRef.current = Math.max(0, listRect.top - scrollerRect.top + scroller.scrollTop);
      clientHeightRef.current = scroller.clientHeight || 800;
    };

    const computeRange = (force: boolean) => {
      rafId = null;

      const scrollTop = scroller.scrollTop;
      const clientHeight = clientHeightRef.current || scroller.clientHeight || 800;
      const listTop = listTopRef.current;

      const viewportTop = Math.max(0, scrollTop - listTop);
      const viewportBottom = Math.max(0, scrollTop + clientHeight - listTop);

      const visibleStart = Math.max(0, Math.floor(viewportTop / rowStep));
      const visibleEnd = Math.min(items.length, Math.ceil(viewportBottom / rowStep));

      const prev = rangeRef.current;
      if (!force) {
        const topOk = prev.start === 0 || visibleStart - prev.start >= effectiveBuffer;
        const bottomOk = prev.end >= items.length || prev.end - visibleEnd >= effectiveBuffer;
        const coversViewport = prev.start <= visibleStart && prev.end >= visibleEnd;
        if (coversViewport && topOk && bottomOk) {
          return;
        }
      }

      const nextStart = Math.max(0, visibleStart - overscan);
      const nextEnd = Math.min(items.length, Math.max(visibleEnd + overscan, nextStart + 1));

      if (prev.start !== nextStart || prev.end !== nextEnd) {
        rangeRef.current = { start: nextStart, end: nextEnd };
        setRange({ start: nextStart, end: nextEnd });
      }
    };

    const onScroll = () => {
      if (rafId === null) {
        rafId = window.requestAnimationFrame(() => computeRange(false));
      }
    };

    const onLayoutChange = () => {
      syncMetrics();
      if (rafId === null) {
        rafId = window.requestAnimationFrame(() => computeRange(true));
      }
    };

    syncMetrics();
    computeRange(true);

    scroller.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onLayoutChange, { passive: true });

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(onLayoutChange);
      ro.observe(scroller);
    }

    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      scroller.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onLayoutChange);
      ro?.disconnect();
    };
  }, [shouldVirtualize, containerRef, items.length, rowStep, overscan, recomputeBuffer]);

  if (!shouldVirtualize) {
    return (
      <div className={listClassName} style={{ overflowAnchor: 'none' }}>
        {items.map((item, idx) => (
          <React.Fragment key={getItemKey(item, idx)}>{renderItem(item, idx)}</React.Fragment>
        ))}
      </div>
    );
  }

  const clampedStart = Math.min(range.start, Math.max(0, items.length - 1));
  const clampedEnd = Math.min(items.length, Math.max(clampedStart + 1, range.end));
  const totalHeight = Math.max(0, items.length * rowStep - rowGap);
  const visibleSlice = items.slice(clampedStart, clampedEnd);

  return (
    <div
      ref={listRef}
      style={{
        position: 'relative',
        height: totalHeight,
        overflowAnchor: 'none',
        contain: 'layout style',
      }}
    >
      {visibleSlice.map((item, offset) => {
        const realIndex = clampedStart + offset;
        return (
          <div
            key={getItemKey(item, realIndex)}
            ref={offset === 0 ? measureRowRef : undefined}
            style={{
              position: 'absolute',
              top: 0,
              left: 0,
              right: 0,
              transform: `translate3d(0, ${realIndex * rowStep}px, 0)`,
            }}
          >
            {renderItem(item, realIndex)}
          </div>
        );
      })}
    </div>
  );
}
