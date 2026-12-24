import { useEffect, useRef } from 'react';

export type PageRefreshHandler = () => Promise<void> | void;

const handlers = new Set<PageRefreshHandler>();

export function registerPageRefresh(handler: PageRefreshHandler): () => void {
  handlers.add(handler);
  return () => {
    handlers.delete(handler);
  };
}

/**
 * Registers a soft-refresh callback for the currently mounted page.
 * Uses a ref internally so callers don't need to memoize the callback.
 */
export function usePageRefresh(handler: PageRefreshHandler): void {
  const handlerRef = useRef<PageRefreshHandler>(handler);
  handlerRef.current = handler;

  useEffect(() => {
    const wrapped: PageRefreshHandler = () => handlerRef.current();
    return registerPageRefresh(wrapped);
  }, []);
}

/**
 * Invokes all currently registered page refresh handlers in parallel.
 * Never rejects; individual handler errors are swallowed after logging.
 */
export async function runRegisteredPageRefreshes(timeoutMs = 8000): Promise<void> {
  window.dispatchEvent(new CustomEvent('jellyfy:soft_refresh'));

  const list = Array.from(handlers);
  if (list.length === 0) return;

  const all = Promise.allSettled(
    list.map((fn) =>
      Promise.resolve()
        .then(() => fn())
        .catch((err) => {
          console.warn('[PullRefresh] Page handler error:', err);
        })
    )
  ).then(() => undefined);

  await Promise.race([
    all,
    new Promise<void>((resolve) => window.setTimeout(resolve, timeoutMs)),
  ]);
}
