'use client';
import * as React from 'react';
import * as ReactDOM from 'react-dom';
import useEnhancedEffect from '@mui/utils/useEnhancedEffect';
import { whenLayoutShiftsSettled } from '@mui/internal-docs-infra/useCoordinated';

// Deferred rendering of demo previews.
//
// After a client-side navigation every demo on the new page mounts in the same commit, which blocks
// the navigation on demos far below the fold. `DeferredPreview` renders a placeholder instead and
// reveals the preview later:
//
// - Previews already in the viewport when they mount reveal synchronously (in a layout effect, before
//   paint), so a wrong placeholder height never shifts visible content.
// - Previews near the viewport (within one viewport height) reveal first.
// - All other previews reveal when the browser is idle, in document order.
// - Reveals go through a page-global queue that reveals one preview per task, inside
//   `startTransition`, so React renders and commits demo by demo instead of in one long task.
//
// Previews present during hydration render immediately, so server-rendered HTML hydrates as before.
// Only previews mounted after hydration (client-side navigation) are deferred.
//
// Candidate for promotion to `@mui/internal-docs-infra` once validated.

export interface DeferredPreviewOptions {
  /**
   * Wait for the page's coordinated lazy swaps (`whenLayoutShiftsSettled`) before revealing
   * previews that are not in the viewport, so their mount doesn't pay for layout invalidated by
   * those swaps. The wait is capped at `SETTLE_WAIT_TIMEOUT_MS`.
   *
   * Off by default: after a client-side navigation the page settle gate did not open within
   * seconds in testing, so this currently acts as a fixed delay.
   * @default false
   */
  waitForPageSettle?: boolean;
  /**
   * Placeholder height used until the preview is revealed.
   * @default 300
   */
  placeholderHeight?: number;
}

interface DeferredPreviewContextValue extends DeferredPreviewOptions {
  /** `false` while the provider's subtree is hydrating (or rendering on the server). */
  hydrated: boolean;
}

const DeferredPreviewContext = React.createContext<DeferredPreviewContextValue | null>(null);

const DEFAULT_PLACEHOLDER_HEIGHT = 300;
// Reveal previews once they come within one viewport height of the visible area.
const NEAR_VIEWPORT_ROOT_MARGIN = '100% 0px';
// Upper bound on how long an offscreen preview waits for an idle period.
const IDLE_TIMEOUT_MS = 2000;

// Upper bound on how long queued previews wait for the page's lazy swaps to settle.
const SETTLE_WAIT_TIMEOUT_MS = 1000;

interface QueueEntry {
  node: HTMLElement;
  reveal: () => void;
  urgent: boolean;
  waitForPageSettle: boolean;
}

const queue: QueueEntry[] = [];
let scheduled: 'task' | 'idle' | null = null;
let waitingForSettle = false;
// Wait for the settle gate at most once per batch of queued previews (reset when the queue drains).
let settleWaitDone = false;

function requestIdle(callback: () => void): void {
  if (typeof window.requestIdleCallback === 'function') {
    window.requestIdleCallback(callback, { timeout: IDLE_TIMEOUT_MS });
  } else {
    // Safari has no requestIdleCallback.
    setTimeout(callback, 50);
  }
}

function compareDocumentOrder(a: QueueEntry, b: QueueEntry): number {
  if (a.urgent !== b.urgent) {
    return a.urgent ? -1 : 1;
  }
  // eslint-disable-next-line no-bitwise
  return a.node.compareDocumentPosition(b.node) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1;
}

function runNext(kind: 'task' | 'idle') {
  if (scheduled !== kind) {
    // Superseded by a more urgent schedule.
    return;
  }
  scheduled = null;
  queue.sort(compareDocumentOrder);
  queue.shift()?.reveal();
  schedule();
}

function schedule() {
  if (queue.length === 0) {
    settleWaitDone = false;
    return;
  }
  if (scheduled === 'task' || waitingForSettle) {
    return;
  }
  if (!settleWaitDone && queue.some((entry) => entry.waitForPageSettle)) {
    settleWaitDone = true;
    const settled = whenLayoutShiftsSettled();
    if (settled) {
      waitingForSettle = true;
      let done = false;
      const resume = () => {
        if (done) {
          return;
        }
        done = true;
        waitingForSettle = false;
        schedule();
      };
      settled.then(resume, resume);
      setTimeout(resume, SETTLE_WAIT_TIMEOUT_MS);
      return;
    }
  }
  if (queue.some((entry) => entry.urgent)) {
    scheduled = 'task';
    setTimeout(() => runNext('task'), 0);
  } else if (scheduled === null) {
    scheduled = 'idle';
    requestIdle(() => runNext('idle'));
  }
}

const subscribeNoop = () => () => {};
const getTrue = () => true;
const getFalse = () => false;

function isInViewport(node: HTMLElement) {
  const rect = node.getBoundingClientRect();
  return rect.bottom > 0 && rect.top < window.innerHeight;
}

export interface DeferredPreviewProviderProps extends DeferredPreviewOptions {
  children: React.ReactNode;
}

/**
 * Enables deferred rendering of demo previews for the subtree. Mount it once, high in the app (for
 * example in `_app`), so it can tell hydration apart from later client-side navigations.
 * Deferral is disabled when no provider is present.
 */
export function DeferredPreviewProvider(props: DeferredPreviewProviderProps) {
  const { children, waitForPageSettle, placeholderHeight } = props;
  // `false` on the server and while hydrating, then `true` (React re-renders after hydration).
  const hydrated = React.useSyncExternalStore(subscribeNoop, getTrue, getFalse);
  const value = React.useMemo(
    () => ({ hydrated, waitForPageSettle, placeholderHeight }),
    [hydrated, waitForPageSettle, placeholderHeight],
  );
  return (
    <DeferredPreviewContext.Provider value={value}>{children}</DeferredPreviewContext.Provider>
  );
}

export interface DeferredPreviewProps {
  children: React.ReactNode;
}

export function DeferredPreview(props: DeferredPreviewProps) {
  const { children } = props;
  const options = React.useContext(DeferredPreviewContext);
  // Decided once at mount: only defer previews mounted after hydration.
  const [revealed, setRevealed] = React.useState(
    () => options === null || !options.hydrated || typeof IntersectionObserver === 'undefined',
  );
  const placeholderRef = React.useRef<HTMLDivElement>(null);

  useEnhancedEffect(() => {
    if (!revealed && placeholderRef.current && isInViewport(placeholderRef.current)) {
      setRevealed(true);
    }
    // Only checked on mount: later reveals go through the queue.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  React.useEffect(() => {
    const node = placeholderRef.current;
    if (revealed || !node) {
      return undefined;
    }
    const entry: QueueEntry = {
      node,
      urgent: false,
      waitForPageSettle: options?.waitForPageSettle ?? false,
      reveal: () => React.startTransition(() => setRevealed(true)),
    };
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((observed) => observed.isIntersecting)) {
          return;
        }
        entry.urgent = true;
        schedule();
      },
      { rootMargin: NEAR_VIEWPORT_ROOT_MARGIN },
    );
    observer.observe(node);
    queue.push(entry);
    schedule();

    // Printing must include every demo.
    const handleBeforePrint = () => ReactDOM.flushSync(() => setRevealed(true));
    window.addEventListener('beforeprint', handleBeforePrint);

    return () => {
      observer.disconnect();
      window.removeEventListener('beforeprint', handleBeforePrint);
      const index = queue.indexOf(entry);
      if (index !== -1) {
        queue.splice(index, 1);
      }
    };
  }, [revealed, options]);

  if (revealed) {
    return children;
  }

  return (
    <div
      ref={placeholderRef}
      data-deferred-preview=""
      aria-busy="true"
      style={{ height: options?.placeholderHeight ?? DEFAULT_PLACEHOLDER_HEIGHT, width: '100%' }}
    />
  );
}
