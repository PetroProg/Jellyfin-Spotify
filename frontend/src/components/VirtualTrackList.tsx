import React, { useEffect, useRef, useState } from 'react';

interface VirtualTrackListProps<T> {
  items: T[];
  containerRef: React.RefObject<HTMLDivElement | null>;
  estimatedItemHeight?: number;
  overscan?: number;
  virtualizeThreshold?: number;
  getItemKey: (item: T, index: number) => string | number;
  renderItem: (item: T, index: number) => React.ReactNode;
}

/**
 * Lightweight zero-dependency windowing list tied to an existing parent scroll container.
 * Renders directly when item count is small; virtualizes large playlists (100-5000+ tracks)
 * so DOM node count stays ~30-45 rows regardless of playlist size.
 */
export function VirtualTrackList<T>({
  items,
  containerRef,
  estimatedItemHeight = 62,
  overscan = 12,
  virtualizeThreshold = 80,
  getItemKey,
  renderItem,
}: VirtualTrackListProps<T>) {
  const listRef = useRef<HTMLDivElement>(null);
  const firstRowRef = useRef<HTMLDivElement>(null);
  const [itemHeight, setItemHeight] = useState(estimatedItemHeight);
  const [range, setRange] = useState<{ start: number; end: number }>({
    start: 0,
    end: Math.min(items.length, 40),
  });

  const shouldVirtualize = items.length > virtualizeThreshold;

  // Measure actual rendered row height once (and on resize) so spacer math stays exact
  useEffect(() => {
    if (!shouldVirtualize) return;
    const node = firstRowRef.current;
    if (!node) return;

    const measure = () => {
      const h = node.getBoundingClientRect().height;
      if (h > 30 && h < 200) {
        // Add 2px gap matching space-y-0.5
        const slot = Math.round(h + 2);
        setItemHeight((prev) => (Math.abs(prev - slot) >= 1 ? slot : prev));
      }
    };

    measure();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(measure);
      ro.observe(node);
      return () => ro.disconnect();
    }
  }, [shouldVirtualize, items.length]);

  useEffect(() => {
    if (!shouldVirtualize) return;
    const scroller = containerRef.current;
    if (!scroller) return;

    let rafId: number | null = null;

    const computeRange = () => {
      rafId = null;
      const listEl = listRef.current;
      if (!listEl) return;

      // Offset of the list top relative to the scroller's content top
      const scrollerRect = scroller.getBoundingClientRect();
      const listRect = listEl.getBoundingClientRect();
      const listTopInScroll = listRect.top - scrollerRect.top + scroller.scrollTop;

      const viewportTop = Math.max(0, scroller.scrollTop - listTopInScroll);
      const viewportBottom = Math.max(0, scroller.scrollTop + scroller.clientHeight - listTopInScroll);

      const start = Math.max(0, Math.floor(viewportTop / itemHeight) - overscan);
      const end = Math.min(items.length, Math.ceil(viewportBottom / itemHeight) + overscan);

      setRange((prev) => (prev.start === start && prev.end === end ? prev : { start, end }));
    };

    const scheduleCompute = () => {
      if (rafId === null) {
        rafId = window.requestAnimationFrame(computeRange);
      }
    };

    computeRange();
    scroller.addEventListener('scroll', scheduleCompute, { passive: true });
    window.addEventListener('resize', scheduleCompute, { passive: true });

    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      scroller.removeEventListener('scroll', scheduleCompute);
      window.removeEventListener('resize', scheduleCompute);
    };
  }, [shouldVirtualize, containerRef, items.length, itemHeight, overscan]);

  if (!shouldVirtualize) {
    return (
      <div className="space-y-0.5">
        {items.map((item, idx) => (
          <React.Fragment key={getItemKey(item, idx)}>{renderItem(item, idx)}</React.Fragment>
        ))}
      </div>
    );
  }

  const clampedStart = Math.min(range.start, Math.max(0, items.length - 1));
  const clampedEnd = Math.min(items.length, Math.max(clampedStart + 1, range.end));
  const topPad = clampedStart * itemHeight;
  const bottomPad = Math.max(0, (items.length - clampedEnd) * itemHeight);
  const visibleSlice = items.slice(clampedStart, clampedEnd);

  return (
    <div ref={listRef} style={{ paddingTop: topPad, paddingBottom: bottomPad }} className="space-y-0.5">
      {visibleSlice.map((item, offset) => {
        const realIndex = clampedStart + offset;
        const content = renderItem(item, realIndex);
        if (offset === 0) {
          return (
            <div key={getItemKey(item, realIndex)} ref={firstRowRef}>
              {content}
            </div>
          );
        }
        return <React.Fragment key={getItemKey(item, realIndex)}>{content}</React.Fragment>;
      })}
    </div>
  );
}
